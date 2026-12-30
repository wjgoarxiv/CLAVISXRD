// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! Guest molecules: a molecule from PDB text or the built-in list, placed in a cage as one
//! residue rigid body with a cage group, after the lab's GSAS-II driver script 0.2.0 `guests.py`.
//!
//! Every atom of a molecule gets the occupancy θ·cages/m, with θ the cage occupancy, `cages` the
//! number of that cage per cell and m the multiplicity of the atom's site, so that the space-group
//! copies describe the orientational disorder of one molecule per cage.

use serde::{Deserialize, Serialize};

use crate::cell::Cell;
use crate::md_thermal::CAGE_RADIUS;
use crate::refine::cages::{cages_per_cell, guest_name, host, hydrate_constraints, is_h};
use crate::refine::gates::contact_limits;
use crate::refine::model::{Atom, CageGroup, Constraint, Phase, Project};
use crate::refine::params::ParamId;
use crate::refine::rigid::RigidBody;
use crate::scatter::Species;
use crate::symmetry::{expand_site, space_group, SymOp};

/// Uiso (Å²) a placed guest atom starts with, as the lab script `place`.
pub const GUEST_H_UISO: f64 = 0.045;
pub const GUEST_UISO: f64 = 0.03;

const LIBRARY: &str = include_str!("../../fixtures/structures/guests.json");
const SITE_TOLERANCE: f64 = 1e-4;

type Centres = &'static [(&'static str, [f64; 3])];
/// Cage centres in fractional coordinates. sI and sII as the lab script `CENTERS`; sH from the reference
/// framework. `tests/guests_place.rs` derives all of them as the centroid of the cage's oxygens.
const CENTRES: [(&str, Centres); 3] = [
    ("sI", &[("SC", [0.5, 0.5, 0.5]), ("LC", [1.0, 0.25, 0.5])]),
    ("sII", &[("SC", [0.5, 0.75, 0.25]), ("LC", [0.375, 0.375, 0.375])]),
    ("sH", &[("SC", [0.5, 0.5, 0.0]), ("MC", [2.0 / 3.0, 1.0 / 3.0, 0.5]), ("LC", [0.0, 0.0, 0.5])]),
];

/// The cages of a clathrate `framework` with the fractional coordinates of one centre each.
pub fn centres(framework: &str) -> Option<&'static [(&'static str, [f64; 3])]> {
    CENTRES.iter().find(|(f, _)| *f == framework).map(|(_, cages)| *cages)
}

/// Fractional coordinates of the centre of one `cage` of a clathrate `framework`.
pub fn centre(framework: &str, cage: &str) -> Result<[f64; 3], String> {
    let (_, cages) = CENTRES
        .iter()
        .find(|(f, _)| *f == framework)
        .ok_or_else(|| format!("framework {framework:?} has no known cage centres (sI, sII and sH do)"))?;
    cages.iter().find(|(c, _)| *c == cage).map(|(_, x)| *x).ok_or_else(|| format!("framework {framework} has no cage {cage:?}"))
}

/// A rigid molecule: elements and Cartesian coordinates (Å) about its centre of mass.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Molecule {
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    pub elements: Vec<String>,
    pub xyz: Vec<[f64; 3]>,
}

fn element_case(raw: &str) -> String {
    let mut c = raw.chars();
    c.next().map(|f| f.to_ascii_uppercase().to_string() + &c.as_str().to_ascii_lowercase()).unwrap_or_default()
}

const MAX_PDB_ATOMS: usize = 200;

impl Molecule {
    /// A molecule with its coordinates as given. The name goes into atom labels, so it holds
    /// letters and digits only.
    pub fn new(name: &str, elements: Vec<String>, xyz: Vec<[f64; 3]>) -> Result<Self, String> {
        if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Err(format!("molecule name {name:?} must be letters and digits"));
        }
        if elements.is_empty() || elements.len() != xyz.len() {
            return Err(format!("molecule {name}: {} elements for {} positions", elements.len(), xyz.len()));
        }
        if !xyz.iter().flatten().all(|v| v.is_finite()) {
            return Err(format!("molecule {name}: coordinates must be finite"));
        }
        for e in &elements {
            Species::resolve(e).and_then(|(s, _)| s.mass()).map_err(|_| format!("molecule {name}: no mass for element {e:?}"))?;
        }
        Ok(Molecule { name: name.into(), title: String::new(), elements, xyz })
    }

    /// The ATOM and HETATM records of PDB text, moved to the centre of mass.
    pub fn from_pdb(name: &str, text: &str) -> Result<Self, String> {
        let (mut elements, mut xyz) = (Vec::new(), Vec::new());
        for line in text.trim_start_matches('\u{feff}').lines() {
            if line.starts_with("ENDMDL") {
                break;
            }
            let other_conformer = !matches!(line.get(16..17), None | Some(" " | "A"));
            if !matches!(line.get(..6).map(str::trim), Some("ATOM" | "HETATM")) || other_conformer {
                continue;
            }
            if elements.len() == MAX_PDB_ATOMS {
                return Err(format!("molecule {name}: a guest has at most {MAX_PDB_ATOMS} atoms"));
            }
            let number = |a: usize, b: usize| {
                line.get(a..b).and_then(|v| v.trim().parse::<f64>().ok()).ok_or_else(|| format!("PDB line without coordinates: {line:?}"))
            };
            let column = line.get(76..78).map(str::trim).unwrap_or("");
            // The element is right-justified in the first two columns of the name: " CA " is carbon.
            let from_name: String = line.get(12..14).unwrap_or("").chars().filter(|c| c.is_ascii_alphabetic()).collect();
            elements.push(element_case(if column.is_empty() { &from_name } else { column }));
            xyz.push([number(30, 38)?, number(38, 46)?, number(46, 54)?]);
        }
        if elements.len() < 2 {
            return Err(format!("molecule {name}: a PDB needs at least two atoms, found {}", elements.len()));
        }
        let mut m = Molecule::new(name, elements, xyz)?;
        m.centre_on_mass();
        Ok(m)
    }

    pub(crate) fn centre_on_mass(&mut self) {
        let mass: Vec<f64> = self.elements.iter().map(|e| Species::resolve(e).and_then(|(s, _)| s.mass()).expect("checked in new")).collect();
        let total: f64 = mass.iter().sum();
        let com: [f64; 3] = std::array::from_fn(|k| self.xyz.iter().zip(&mass).map(|(x, m)| x[k] * m).sum::<f64>() / total);
        for x in &mut self.xyz {
            *x = std::array::from_fn(|k| x[k] - com[k]);
        }
    }
}

/// A built-in molecule with its sum formula and where its geometry comes from. The list saves
/// building a common guest by hand and says nothing about where a guest belongs: any molecule can
/// go into any cage, and that choice is the user's.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LibraryEntry {
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    pub elements: Vec<String>,
    pub xyz: Vec<[f64; 3]>,
    /// Sum formula.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub formula: Option<String>,
    /// Where the geometry comes from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

impl LibraryEntry {
    /// The molecule alone, as a project or `place_guest` takes it.
    pub fn molecule(&self) -> Molecule {
        Molecule { name: self.name.clone(), title: self.title.clone(), elements: self.elements.clone(), xyz: self.xyz.clone() }
    }
}

/// The built-in molecules with formula and the source of their geometry (`tools/golden/make_guest_library.py`).
/// Keys of `guests.json` that are not fields of [`LibraryEntry`] are ignored.
pub fn library_info() -> Vec<LibraryEntry> {
    #[derive(Deserialize)]
    struct File {
        molecules: Vec<LibraryEntry>,
    }
    serde_json::from_str::<File>(LIBRARY).expect("guests.json is checked by the tests").molecules
}

/// The built-in molecules (`tools/golden/make_guest_library.py`), without the formula and
/// source that [`library_info`] carries: a [`Molecule`] has no field for them.
pub fn library() -> Vec<Molecule> {
    #[derive(Deserialize)]
    struct File {
        molecules: Vec<Molecule>,
    }
    serde_json::from_str::<File>(LIBRARY).expect("guests.json is checked by the tests").molecules
}

/// The molecule called `name`: the project's own first, then one of `given`, then the built-in
/// one. A project molecule under the name of a built-in one stands for it wherever the name is
/// looked up, so that a project keeps its own geometry when the built-in list grows.
pub fn find_molecule(project: &Project, given: &[Molecule], name: &str) -> Option<Molecule> {
    project.molecules.iter().chain(given).find(|m| m.name == name).cloned().or_else(|| library().into_iter().find(|m| m.name == name))
}

/// Where a molecule sits in its cage: the Cartesian offset (Å) of its centre of mass from the cage
/// centre and the GSAS-II orientation quaternion r, i, j, k of its rigid body.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Pose {
    pub offset: [f64; 3],
    pub quaternion: [f64; 4],
}

impl Default for Pose {
    fn default() -> Self {
        Pose { offset: [0.0; 3], quaternion: [1.0, 0.0, 0.0, 0.0] }
    }
}

struct Site<'a> {
    p: usize,
    phase: &'a Phase,
    cell: Cell,
    ops: Vec<SymOp>,
    centre: [f64; 3],
    cages: f64,
}

fn site<'a>(project: &'a Project, phase: &str, cage: &str) -> Result<Site<'a>, String> {
    let p = project.phases.iter().position(|ph| ph.name == phase).ok_or_else(|| format!("no phase {phase:?}"))?;
    let ph = &project.phases[p];
    let framework = ph.framework.as_deref().ok_or_else(|| format!("phase {phase}: no framework, so no cages"))?;
    let centre = centre(framework, cage).map_err(|e| format!("phase {phase}: {e}"))?;
    let [a, b, c, al, be, ga] = ph.cell;
    let cell = Cell::from_parameters(a, b, c, al, be, ga).map_err(|e| format!("phase {phase}: {e}"))?;
    let ops = space_group(&ph.space_group).ok_or_else(|| format!("phase {phase}: unknown space group {:?}", ph.space_group))?.full_ops();
    Ok(Site { p, phase: ph, cell, ops, centre, cages: cages_per_cell(ph, cage)? })
}

impl Site<'_> {
    /// Length (Å) of a difference of fractional positions, the nearest image taken.
    fn apart(&self, a: [f64; 3], b: [f64; 3]) -> f64 {
        let v = self.cell.vectors();
        let d: [f64; 3] = std::array::from_fn(|k| (a[k] - b[k]) - (a[k] - b[k]).round());
        (0..3).map(|k| (d[0] * v[0][k] + d[1] * v[1][k] + d[2] * v[2][k]).powi(2)).sum::<f64>().sqrt()
    }

    /// The host oxygens of the cell, each with its label.
    fn water<'p>(&self, project: &'p Project) -> Result<Vec<(&'p str, [f64; 3])>, String> {
        let atoms = &project.phases[self.p].atoms;
        Ok(host(project, self.p)?.0.into_iter().flat_map(|o| expand_site(&self.ops, atoms[o].xyz, SITE_TOLERANCE).into_iter().map(move |x| (atoms[o].label.as_str(), x))).collect())
    }

    /// The tabulated centre has to be a void of this host: a structure in another origin setting
    /// has a framework oxygen there. A framework oxygen is one with two or more oxygens at a
    /// hydrogen-bond distance (2.4 to 3.1 Å); an oxygen without them near the centre is that of a
    /// guest a CIF brought along in no cage group (the O of THF), which is no reason to refuse.
    /// A phase without host oxygens has nothing to tell.
    fn void(&self, project: &Project, cage: &str) -> Result<(), String> {
        let water = self.water(project)?;
        let networked = |x: [f64; 3]| water.iter().filter(|(_, y)| (2.4..3.1).contains(&self.apart(x, *y))).count() >= 2;
        let nearest = water.iter().map(|(label, x)| (self.apart(self.centre, *x), *label, *x)).filter(|(d, _, x)| *d < CAGE_RADIUS && networked(*x)).min_by(|a, b| a.0.total_cmp(&b.0));
        match nearest {
            Some((d, label, _)) => {
                let framework = self.phase.framework.as_deref().unwrap_or_default();
                let [x, y, z] = self.centre;
                Err(format!(
                    "phase {}: the centre of cage {cage} of {framework} ({x:.3}, {y:.3}, {z:.3}) is {d:.2} Å from the framework oxygen {label}, so it is no cage of this structure (a void has no framework oxygen within {CAGE_RADIUS} Å): the phase is not in the standard setting of {framework}, as a CIF with the other origin choice",
                    self.phase.name
                ))
            }
            None => Ok(()),
        }
    }

    fn origin(&self, pose: &Pose) -> Result<[f64; 3], String> {
        let length = pose.quaternion.iter().map(|q| q * q).sum::<f64>().sqrt();
        if !(pose.offset.iter().all(|v| v.is_finite()) && length.is_finite() && length > 1e-12) {
            return Err("a pose needs a finite offset and a quaternion that is not zero".into());
        }
        let f = self.cell.fractional(pose.offset);
        Ok(std::array::from_fn(|k| self.centre[k] + f[k]))
    }

    fn multiplicity(&self, x: [f64; 3]) -> u32 {
        expand_site(&self.ops, x, SITE_TOLERANCE).len() as u32
    }
}

fn group_of(project: &Project, phase: &str, guest: &str, cage: &str) -> Result<usize, String> {
    project
        .cages
        .iter()
        .position(|g| g.phase == phase && g.cage == cage && g.guest.as_deref() == Some(guest))
        .ok_or_else(|| format!("phase {phase}: no guest {guest} in cage {cage}"))
}

/// A guest atom that is nearer to a host oxygen than its kind may come.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Contact {
    pub atom: String,
    /// Å, to the nearest host oxygen, symmetry copies and neighbouring cells included.
    pub distance: f64,
    /// Å: [`crate::refine::gates::CONTACT_HEAVY`], or [`crate::refine::gates::CONTACT_H`] for a hydrogen on O or N.
    pub limit: f64,
}

/// How near a guest comes to the host water.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Clearance {
    /// The heavy (non-hydrogen) guest atom nearest to a host oxygen and that distance, Å. None
    /// when the phase has no host oxygen.
    pub heavy: Option<(String, f64)>,
    /// The atom furthest inside its contact limit, hydrogens included: the wall of the pose search
    /// and of the `guest_contact` gate. None when every atom keeps its limit.
    pub contact: Option<Contact>,
}

/// Distances of the atoms `labels` of `phase` (one guest molecule) to the host oxygens.
pub fn clearance(project: &Project, phase: &str, labels: &[String]) -> Result<Clearance, String> {
    let p = project.phases.iter().position(|ph| ph.name == phase).ok_or_else(|| format!("no phase {phase:?}"))?;
    let ph = &project.phases[p];
    let [a, b, c, al, be, ga] = ph.cell;
    let cell = Cell::from_parameters(a, b, c, al, be, ga).map_err(|e| format!("phase {phase}: {e}"))?;
    let ops = space_group(&ph.space_group).ok_or_else(|| format!("phase {phase}: unknown space group {:?}", ph.space_group))?.full_ops();
    let s = Site { p, phase: ph, cell, ops, centre: [0.0; 3], cages: 0.0 };
    let water = s.water(project)?;
    let atoms: Vec<&Atom> = labels.iter().filter_map(|l| ph.atoms.iter().find(|a| a.label == *l)).collect();
    let elements: Vec<&str> = atoms.iter().map(|a| a.element.as_str()).collect();
    // The molecule as its rigid body has it; atoms written one by one are taken where they are.
    let v = s.cell.vectors();
    let shape: Vec<[f64; 3]> = match ph.bodies.iter().find(|b| b.atoms == labels) {
        Some(body) => body.xyz.clone(),
        None => atoms.iter().map(|a| std::array::from_fn(|k| (0..3).map(|i| a.xyz[i] * v[i][k]).sum())).collect(),
    };
    let mut out = Clearance { heavy: None, contact: None };
    for (a, limit) in atoms.iter().zip(contact_limits(&elements, &shape)) {
        let least = water.iter().map(|(_, w)| s.apart(a.xyz, *w)).fold(f64::INFINITY, f64::min);
        if !least.is_finite() {
            continue;
        }
        if !is_h(&a.element) && out.heavy.as_ref().is_none_or(|h| least < h.1) {
            out.heavy = Some((a.label.clone(), least));
        }
        if least < limit && out.contact.as_ref().is_none_or(|w| least - limit < w.distance - w.limit) {
            out.contact = Some(Contact { atom: a.label.clone(), distance: least, limit });
        }
    }
    Ok(out)
}

/// [`clearance`] of `guest` in `cage`.
pub fn guest_clearance(project: &Project, phase: &str, guest: &str, cage: &str) -> Result<Clearance, String> {
    clearance(project, phase, &project.cages[group_of(project, phase, guest, cage)?].atoms)
}

/// The warning for a guest with an atom nearer to a host oxygen than its contact limit
/// ([`Clearance::contact`], the wall of the pose search and of the builder's orientations); None
/// when it keeps clear. A warning and no refusal: where a guest goes is the user's choice, and a
/// start that touches the host can still be turned, moved or searched.
pub fn contact_message(project: &Project, phase: &str, guest: &str, cage: &str, labels: &[String]) -> Result<Option<String>, String> {
    Ok(clearance(project, phase, labels)?.contact.map(|c| {
        format!(
            "phase {phase}: {guest} in cage {cage}: atom {} is {:.2} Å from a host oxygen, nearer than {} Å, closer than a molecule sits; turn or move it, or run the pose search",
            c.atom, c.distance, c.limit
        )
    }))
}

/// [`contact_message`] of `guest` in `cage` as it stands in the project.
pub fn guest_contact(project: &Project, phase: &str, guest: &str, cage: &str) -> Result<Option<String>, String> {
    let labels = project.cages[group_of(project, phase, guest, cage)?].atoms.clone();
    contact_message(project, phase, guest, cage, &labels)
}

/// Add `molecule` to every `cage` of `phase` at occupancy `theta`: its atoms (labels
/// `<guest>_<cage>_<element><n>`), one rigid body with its origin at the cage centre plus the
/// pose's offset, a cage group, and the hydrate equations that keep it one molecule. With
/// `replace`, atoms sitting on that cage's centre and the guest a built-in reference put in that
/// cage go first. The guests of a cage may not add up to more than one molecule; one that joins a
/// cage marked full has to fill it. The cage centre has to be a void of the host. Contacts of the
/// molecule with the host are not judged here: [`contact_message`] words the warning, and the builder tries
/// orientations with this one.
/// Returns the new labels; on an error the project is as it was.
pub fn place_guest(
    project: &mut Project,
    phase: &str,
    cage: &str,
    molecule: &Molecule,
    theta: f64,
    pose: &Pose,
    replace: bool,
) -> Result<Vec<String>, String> {
    let name = format!("{}_{cage}", molecule.name);
    let mut next = project.clone();
    if replace {
        remove_placeholders(&mut next, phase, cage)?;
    }
    let s = site(&next, phase, cage)?;
    s.void(&next, cage)?;
    if !(0.0..=1.0).contains(&theta) {
        return Err(format!("{phase}/{name}: cage occupancy θ = {theta} must be between 0 and 1"));
    }
    if group_of(&next, phase, &molecule.name, cage).is_ok() {
        return Err(format!("phase {phase}: guest {} is already in cage {cage}", molecule.name));
    }
    let there: Vec<&CageGroup> = next.cages.iter().filter(|g| g.phase == phase && g.cage == cage).collect();
    let full = there.iter().any(|g| g.full);
    let mut held: Vec<(&str, f64)> = Vec::new();
    for g in &there {
        let first = s.phase.atoms.iter().find(|a| Some(&a.label) == g.atoms.first());
        held.extend(first.map(|a| (guest_name(g), a.mult as f64 * a.occ / g.cages_per_cell)));
    }
    held.push((&molecule.name, theta));
    let sum = (held.iter().map(|(_, t)| t).sum::<f64>() * 1e9).round() / 1e9;
    let listed = held.iter().map(|(n, t)| format!("{n} {}", (t * 1e4).round() / 1e4)).collect::<Vec<_>>().join(" + ");
    if held.len() > 1 && theta > 0.0 && sum > 1.0 {
        return Err(format!(
            "phase {phase}: cage {cage}: {listed} = {} is more than one molecule per cage; replace the guest that is there, remove it first, or give a smaller θ",
            (sum * 1e4).round() / 1e4
        ));
    }
    if full && (sum - 1.0).abs() > 1e-9 {
        return Err(format!("phase {phase}: cage {cage} is marked full, but {listed} = {}, not 1", (sum * 1e4).round() / 1e4));
    }
    let single = molecule.elements.len() == 1;
    let labels: Vec<String> = if single {
        vec![name.clone()]
    } else {
        molecule.elements.iter().enumerate().map(|(i, e)| format!("{name}_{e}{}", i + 1)).collect()
    };
    if let Some(taken) = labels.iter().find(|l| s.phase.atoms.iter().any(|a| a.label == **l)) {
        return Err(format!("phase {phase}: atom {taken} exists already"));
    }
    let mut body = RigidBody {
        name: name.clone(),
        xyz: molecule.xyz.clone(),
        atoms: labels.clone(),
        sym_axis: [0.0, 0.0, 1.0],
        origin: s.origin(pose).map_err(|e| format!("{phase}/{name}: {e}"))?,
        orient: pose.quaternion,
        rotation: [0.0; 3],
    };
    body.prepare()?;
    let mut atoms = Vec::with_capacity(labels.len());
    for ((label, element), xyz) in labels.iter().zip(&molecule.elements).zip(body.positions(&s.cell)) {
        let mult = s.multiplicity(xyz);
        let occ = theta * s.cages / mult as f64;
        if !(0.0..=1.0).contains(&occ) {
            return Err(format!("{phase}/{label}: occupancy {occ:.4} cannot stand for θ = {theta} on a site of multiplicity {mult}"));
        }
        let uiso = if is_h(element) { GUEST_H_UISO } else { GUEST_UISO };
        atoms.push(Atom { label: label.clone(), element: element.clone(), xyz, occ, mult, adp: "I".into(), uiso: Some(uiso), uij: None });
    }
    let (p, cages) = (s.p, s.cages);
    let before = hydrate_constraints(&next)?;
    let first = next.phases[p].atoms.len();
    next.phases[p].atoms.extend(atoms);
    if !single {
        next.phases[p].bodies.push(body);
    }
    next.cages.push(CageGroup { phase: phase.into(), cage: cage.into(), guest: Some(molecule.name.clone()), atoms: labels.clone(), cages_per_cell: cages, full });
    add_rows_of(&mut next, p, first, &before)?;
    *project = next;
    Ok(labels)
}

/// Add the hydrate equations that name an atom of phase `p` from index `first` on and are not there
/// yet. Rows for the host or for other guests are left out: a project read from a `.gpx` carries
/// its own. `before` holds the equations without the new atoms: the sum of a full cage is one of
/// them, and the sum with the new guest takes its place.
fn add_rows_of(project: &mut Project, p: usize, first: usize, before: &[Constraint]) -> Result<(), String> {
    let now = hydrate_constraints(project)?;
    project.constraints.retain(|c| now.contains(c) || !before.contains(c));
    let own: Vec<String> = (first..project.phases[p].atoms.len()).flat_map(|i| [ParamId::Frac(p, i).name(), ParamId::Uiso(p, i).name()]).collect();
    for row in now {
        let there = project.constraints.iter().any(|c| c.kind == row.kind && c.vars == row.vars);
        if !there && row.vars.iter().any(|v| own.contains(v)) {
            project.constraints.push(row);
        }
    }
    Ok(())
}

type Template = &'static [(&'static str, &'static str, f64)];
/// Guest, cage and starting θ of the mixed-guest models the lab script builds for R22 with N2
/// (`HYPOTHESES`). In `SC_LC` the two guests of the large cage fill it.
const HYPOTHESES: [(&str, Template); 3] = [
    ("SC_only", &[("R22", "LC", 1.0), ("N2", "SC", 0.5)]),
    ("SC_LC", &[("R22", "LC", 0.8), ("N2", "SC", 0.5), ("N2", "LC", 0.2)]),
    ("pure", &[("R22", "LC", 1.0)]),
];

/// Build the guests of `phase` after a named template: each molecule at its cage centre in place
/// of whatever sits there, the cage groups, and the hydrate equations that are not there yet. A
/// cage two guests share is marked full, which adds Σθ = 1 for it. `molecules` must hold the
/// template's guests by name; a molecule of the project's own under that name comes first. On an
/// error the project is as it was.
pub fn hypothesis(project: &mut Project, phase: &str, name: &str, molecules: &[Molecule]) -> Result<(), String> {
    let names = || HYPOTHESES.iter().map(|(n, _)| *n).collect::<Vec<_>>().join(", ");
    let (_, template) = HYPOTHESES.iter().find(|(n, _)| *n == name).ok_or_else(|| format!("no hypothesis {name:?}; there are {}", names()))?;
    let mut next = project.clone();
    for &(guest, cage, theta) in template.iter() {
        let molecule = project.molecules.iter().chain(molecules).find(|m| m.name == guest).ok_or_else(|| format!("hypothesis {name}: no molecule {guest} given"))?;
        place_guest(&mut next, phase, cage, molecule, theta, &Pose::default(), true)?;
    }
    for &(guest, cage, _) in template.iter() {
        if template.iter().filter(|(_, c, _)| *c == cage).count() > 1 {
            let g = group_of(&next, phase, guest, cage)?;
            next.cages[g].full = true;
        }
    }
    for row in hydrate_constraints(&next)? {
        if !next.constraints.iter().any(|c| c.kind == row.kind && c.vars == row.vars) {
            next.constraints.push(row);
        }
    }
    *project = next;
    Ok(())
}

/// Take `guest` out of `cage`: its atoms, rigid body and cage group. Constraints and limits that
/// name one of its atoms go with it; names of later atoms follow their new index.
pub fn remove_guest(project: &mut Project, phase: &str, guest: &str, cage: &str) -> Result<(), String> {
    let g = group_of(project, phase, guest, cage)?;
    let p = project.phases.iter().position(|ph| ph.name == phase).expect("the group names it");
    let labels = project.cages[g].atoms.clone();
    drop_atoms(project, p, &labels)?;
    // A guest left alone is no longer bound by the sum of the cage it shared.
    let mut left: Vec<&mut CageGroup> = project.cages.iter_mut().filter(|g| g.phase == phase && g.cage == cage).collect();
    if let [one] = left.as_mut_slice() {
        one.full = false;
    }
    Ok(())
}

/// Take out the atoms of `phase` that sit on the centre of a `cage` and belong to no rigid body:
/// the one-atom-per-cage stand-ins of an input model of the lab script. Atoms of a cage group of
/// that cage without a guest name go too, wherever they sit: the guest a built-in reference
/// brought, such as the disordered THF ring of sII THF. Returns their labels.
pub fn remove_placeholders(project: &mut Project, phase: &str, cage: &str) -> Result<Vec<String>, String> {
    let s = site(project, phase, cage)?;
    let images = expand_site(&s.ops, s.centre, SITE_TOLERANCE);
    let near = |x: [f64; 3]| {
        images.iter().any(|c| (0..3).all(|k| ((x[k] - c[k]) - (x[k] - c[k]).round()).abs() < 1e-3))
    };
    let reference: Vec<&String> = project.cages.iter().filter(|g| g.phase == phase && g.cage == cage && g.guest.is_none()).flat_map(|g| &g.atoms).collect();
    let labels: Vec<String> = s
        .phase
        .atoms
        .iter()
        .enumerate()
        .filter(|(i, a)| (near(a.xyz) || reference.contains(&&a.label)) && s.phase.body_of(*i).is_none())
        .map(|(_, a)| a.label.clone())
        .collect();
    let p = s.p;
    drop_atoms(project, p, &labels)?;
    Ok(labels)
}

fn drop_atoms(project: &mut Project, p: usize, labels: &[String]) -> Result<(), String> {
    if labels.is_empty() {
        return Ok(());
    }
    let ph = &project.phases[p];
    let gone: Vec<usize> = (0..ph.atoms.len()).filter(|&i| labels.contains(&ph.atoms[i].label)).collect();
    let bodies_gone: Vec<usize> = (0..ph.bodies.len()).filter(|&b| ph.bodies[b].atoms.iter().any(|a| labels.contains(a))).collect();
    if let Some(&b) = bodies_gone.iter().find(|&&b| !ph.bodies[b].atoms.iter().all(|a| labels.contains(a))) {
        return Err(format!("phase {}: rigid body {} would lose only some of its atoms", ph.name, ph.bodies[b].name));
    }
    let shifted = |i: usize, gone: &[usize]| (!gone.contains(&i)).then(|| i - gone.iter().filter(|&&g| g < i).count());
    let rename = |name: &str| -> Option<String> {
        let Ok(id) = ParamId::parse(name) else { return Some(name.to_string()) };
        Some(
            match id {
                ParamId::Pos(q, a, k) if q == p => ParamId::Pos(q, shifted(a, &gone)?, k),
                ParamId::Frac(q, a) if q == p => ParamId::Frac(q, shifted(a, &gone)?),
                ParamId::Uiso(q, a) if q == p => ParamId::Uiso(q, shifted(a, &gone)?),
                ParamId::Uij(q, a, k) if q == p => ParamId::Uij(q, shifted(a, &gone)?, k),
                ParamId::RbOrigin(q, b, k) if q == p => ParamId::RbOrigin(q, shifted(b, &bodies_gone)?, k),
                ParamId::RbRot(q, b, k) if q == p => ParamId::RbRot(q, shifted(b, &bodies_gone)?, k),
                other => other,
            }
            .name(),
        )
    };
    let refine = project.refine.iter().filter_map(|n| rename(n)).collect();
    let constraints = std::mem::take(&mut project.constraints)
        .into_iter()
        .filter_map(|mut c| {
            c.vars = c.vars.iter().map(|v| rename(v)).collect::<Option<Vec<_>>>()?;
            Some(c)
        })
        .collect();
    let limits = std::mem::take(&mut project.limits.params).into_iter().filter_map(|(n, l)| Some((rename(&n)?, l))).collect();
    project.refine = refine;
    project.constraints = constraints;
    project.limits.params = limits;
    project.last_fit = None;
    let name = project.phases[p].name.clone();
    for g in project.cages.iter_mut().filter(|g| g.phase == name) {
        g.atoms.retain(|a| !labels.contains(a));
    }
    project.cages.retain(|g| !g.atoms.is_empty());
    let ph = &mut project.phases[p];
    ph.atoms.retain(|a| !labels.contains(&a.label));
    ph.bodies.retain(|b| !b.atoms.iter().any(|a| labels.contains(a)));
    Ok(())
}

/// The pose of `guest` in `cage` as its rigid body has it now (a turn refined on top of the
/// quaternion is not part of it). A single atom has its offset only.
pub fn pose_of(project: &Project, phase: &str, guest: &str, cage: &str) -> Result<Pose, String> {
    let g = &project.cages[group_of(project, phase, guest, cage)?];
    let s = site(project, phase, cage)?;
    let body = s.phase.bodies.iter().find(|b| b.atoms == g.atoms);
    let at = match body {
        Some(b) => b.origin,
        None => s.phase.atoms.iter().find(|a| g.atoms.first() == Some(&a.label)).ok_or_else(|| format!("{phase}/{guest}: no atoms"))?.xyz,
    };
    let v = s.cell.vectors();
    let d: [f64; 3] = std::array::from_fn(|k| at[k] - s.centre[k]);
    Ok(Pose { offset: std::array::from_fn(|k| (0..3).map(|i| d[i] * v[i][k]).sum()), quaternion: body.map_or([1.0, 0.0, 0.0, 0.0], |b| b.orient) })
}

/// Move `guest` in `cage` to `pose`: the body's origin and orientation are rewritten and a turn
/// refined earlier is dropped. Each atom keeps its number per cell, so θ stays. The cage centre has
/// to be a void of the host; contacts with the host give the warning of [`guest_contact`].
pub fn apply_pose(project: &mut Project, phase: &str, guest: &str, cage: &str, pose: &Pose) -> Result<(), String> {
    let labels = project.cages[group_of(project, phase, guest, cage)?].atoms.clone();
    hydrate_constraints(project)?;
    let s = site(project, phase, cage)?;
    s.void(project, cage)?;
    let origin = s.origin(pose).map_err(|e| format!("{phase}/{guest}_{cage}: {e}"))?;
    let p = s.p;
    let ph = &mut project.phases[p];
    match ph.bodies.iter_mut().find(|b| b.atoms == labels) {
        Some(body) => {
            let before = body.clone();
            (body.origin, body.orient, body.rotation) = (origin, pose.quaternion, [0.0; 3]);
            if let Err(e) = body.prepare() {
                *body = before;
                return Err(e);
            }
            ph.place_bodies()?;
        }
        None if labels.len() == 1 => {
            ph.atoms.iter_mut().find(|a| a.label == labels[0]).expect("group atoms exist").xyz = origin;
        }
        None => return Err(format!("phase {phase}: guest {guest} in {cage} has no rigid body to move")),
    }
    recount_where(project, &|p, label| p == phase && labels.iter().any(|l| l == label))?;
    Ok(())
}

/// Count the sites of every guest atom that belongs to a rigid body where it is now. An atom that
/// a fit took onto or off a special position gets its new count and an occupancy scaled so that
/// its number per cell, and with it θ, stays; the tie rows written by `hydrate_constraints` follow
/// the new counts, rows of the user stay. Returns the labels that changed, as `phase/label`.
pub fn recount(project: &mut Project) -> Result<Vec<String>, String> {
    let moving: Vec<(String, String)> = project
        .phases
        .iter()
        .flat_map(|ph| ph.bodies.iter().flat_map(|b| b.atoms.iter().map(|a| (ph.name.clone(), a.clone()))))
        .filter(|(p, a)| project.cages.iter().any(|g| g.phase == *p && g.atoms.contains(a)))
        .collect();
    recount_where(project, &|p, label| moving.iter().any(|(q, l)| q == p && l == label))
}

fn recount_where(project: &mut Project, pick: &dyn Fn(&str, &str) -> bool) -> Result<Vec<String>, String> {
    let tied = hydrate_constraints(project)?;
    let mut changed = Vec::new();
    for ph in project.phases.iter_mut() {
        let Some(sg) = space_group(&ph.space_group) else { continue };
        let ops = sg.full_ops();
        let name = ph.name.clone();
        for a in ph.atoms.iter_mut().filter(|a| pick(&name, &a.label)) {
            let mult = expand_site(&ops, a.xyz, SITE_TOLERANCE).len() as u32;
            if mult != a.mult {
                a.occ *= a.mult as f64 / mult as f64;
                a.mult = mult;
                changed.push(format!("{}/{}", ph.name, a.label));
            }
        }
    }
    if !changed.is_empty() {
        let now = hydrate_constraints(project)?;
        if now.len() == tied.len() {
            for c in project.constraints.iter_mut() {
                if let Some(i) = tied.iter().position(|t| t == c) {
                    *c = now[i].clone();
                }
            }
        }
    }
    Ok(changed)
}
