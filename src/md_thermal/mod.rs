// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! Thermal motion from MD: displacement parameters per guest site (method A, [`uiso`]) and
//! frame-averaged structure factors (method B, [`average_f`]).
//!
//! Both place an MD box on a reference crystal: the box is a whole multiple of the reference cell,
//! its water oxygens give the origin, and each guest is expressed in the frame of its cage.

pub mod apply;
pub mod average_f;
pub mod pose;
pub mod uiso;

use serde::{Deserialize, Serialize};

use crate::cell::Cell;
use crate::refine::cages::{is_h, is_o};
use crate::refine::model::{CageGroup, Phase};
use crate::symmetry::{expand_site, space_group, SymOp, SITE_TOL};
use crate::traj::topo::{Class, Periodic, Topology};
use crate::traj::Frame;

pub type Vec3 = [f64; 3];
pub type Mat3 = [[f64; 3]; 3];

/// Relative difference accepted between an MD cell edge and the reference, and in angles, degrees.
const CELL_TOL: f64 = 0.06;
const ANGLE_TOL: f64 = 1.5;
/// Largest rms distance (Å) of the MD water oxygens from the reference sites.
const ALIGN_RMS: f64 = 0.65;
/// Nearest oxygen that still leaves room for a guest, Å.
pub(crate) const CAGE_RADIUS: f64 = 3.0;
/// Largest rms difference (Å) between the bond lengths of a molecule and of its reference.
const MATCH_RMS: f64 = 0.3;

pub(crate) fn add(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

pub(crate) fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub(crate) fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub(crate) fn norm(a: Vec3) -> f64 {
    dot(a, a).sqrt()
}

pub(crate) fn mul(m: &Mat3, v: Vec3) -> Vec3 {
    m.map(|r| dot(r, v))
}

pub(crate) fn matmul(a: &Mat3, b: &Mat3) -> Mat3 {
    a.map(|r| [0, 1, 2].map(|j| r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]))
}

pub(crate) fn transpose(m: &Mat3) -> Mat3 {
    [0, 1, 2].map(|i| [0, 1, 2].map(|j| m[j][i]))
}

pub(crate) fn mean(v: &[Vec3]) -> Vec3 {
    let s = v.iter().fold([0.0; 3], |a, b| add(a, *b));
    s.map(|x| x / v.len() as f64)
}

fn rotation(op: &SymOp) -> Mat3 {
    op.rot.map(|r| r.map(f64::from))
}

fn det(r: &[[i32; 3]; 3]) -> i32 {
    r[0][0] * (r[1][1] * r[2][2] - r[1][2] * r[2][1]) - r[0][1] * (r[1][0] * r[2][2] - r[1][2] * r[2][0])
        + r[0][2] * (r[1][0] * r[2][1] - r[1][1] * r[2][0])
}

/// Inverse of an integer rotation of determinant ±1.
fn inverse(op: &SymOp) -> Mat3 {
    let (r, d) = (op.rot, det(&op.rot));
    [0, 1, 2].map(|i| {
        [0, 1, 2].map(|j| {
            let (a, b, c, e) = ((j + 1) % 3, (j + 2) % 3, (i + 1) % 3, (i + 2) % 3);
            f64::from(d * (r[a][c] * r[b][e] - r[a][e] * r[b][c]))
        })
    })
}

/// Components in [-n/2, n/2].
fn wrapped(d: Vec3, n: Vec3) -> Vec3 {
    [0, 1, 2].map(|k| d[k] - n[k] * (d[k] / n[k]).round())
}

/// Cartesian vector of fractional `f` in a cell of row vectors `m`.
pub(crate) fn cartesian(m: &Mat3, f: Vec3) -> Vec3 {
    [0, 1, 2].map(|c| f[0] * m[0][c] + f[1] * m[1][c] + f[2] * m[2][c])
}

/// A kind of cage: a site of the space group with the number of water oxygens around it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CageKind {
    pub cage: String,
    pub centre: Vec3,
    pub shell: usize,
}

/// Cages of the standard settings: sI in Pm-3n, sII in Fd-3m (origin at the centre), sH in P6/mmm.
fn standard_cages(space_group: &str) -> Vec<CageKind> {
    let third = 1.0 / 3.0;
    let rows: &[(&str, Vec3, usize)] = match space_group {
        "P m -3 n" => &[("SC", [0.0, 0.0, 0.0], 20), ("LC", [0.0, 0.25, 0.5], 24)],
        "F d -3 m" => &[("SC", [0.0, 0.0, 0.0], 20), ("LC", [0.375, 0.375, 0.375], 28)],
        "P 6/m m m" => &[("SC", [0.5, 0.0, 0.0], 20), ("MC", [third, 2.0 * third, 0.5], 20), ("LC", [0.0, 0.0, 0.5], 36)],
        _ => &[],
    };
    rows.iter().map(|(c, x, n)| CageKind { cage: (*c).into(), centre: *x, shell: *n }).collect()
}

/// Heavy atoms of a guest molecule of the reference, around its cage centre.
#[derive(Debug, Clone)]
pub struct GuestModel {
    pub name: String,
    pub kind: usize,
    pub labels: Vec<String>,
    pub elements: Vec<String>,
    /// Centre of the cage the model sits in.
    pub centre: Vec3,
    /// Fractional, relative to `centre`.
    pub x: Vec<Vec3>,
    pub hydrogens: Vec<Hydrogen>,
    /// Operators that carry the model's cage onto the standard centre of its kind.
    pub(crate) onto: Vec<Mat3>,
    /// From the frame of the standard cage to the model's, by a proper rotation where there is one.
    pub(crate) back: Mat3,
}

#[derive(Debug, Clone)]
pub struct Hydrogen {
    pub label: String,
    /// Fractional, relative to the centre of the cage.
    pub x: Vec3,
}

/// The reference crystal.
#[derive(Debug, Clone)]
pub struct Reference {
    pub space_group: String,
    pub cell: Cell,
    pub(crate) ops: Vec<SymOp>,
    /// Water oxygens of one cell.
    pub oxygen: Vec<Vec3>,
    pub kinds: Vec<CageKind>,
    pub guests: Vec<GuestModel>,
}

impl Reference {
    /// From a refined phase. Guests are the `groups` named for it, then its rigid bodies; every other
    /// oxygen is water. `kinds` replaces the cages of the standard settings of sI, sII and sH.
    pub fn new(phase: &Phase, groups: &[CageGroup], kinds: Option<Vec<CageKind>>) -> Result<Self, String> {
        let at = |m: String| format!("reference phase {}: {m}", phase.name);
        let sg = space_group(&phase.space_group).ok_or_else(|| at(format!("unknown space group {:?}", phase.space_group)))?;
        let ops = sg.full_ops();
        let [a, b, c, al, be, ga] = phase.cell;
        let cell = Cell::from_parameters(a, b, c, al, be, ga).map_err(at)?;
        let kinds = kinds.unwrap_or_else(|| standard_cages(sg.symbol));
        if kinds.is_empty() {
            return Err(at(format!("no cages known for space group {}; name their centres", sg.symbol)));
        }
        let mut molecules: Vec<(String, Vec<usize>)> = Vec::new();
        let named = groups.iter().filter(|g| g.phase == phase.name).map(|g| (&g.cage, &g.atoms));
        for (name, labels) in named.chain(phase.bodies.iter().map(|b| (&b.name, &b.atoms))) {
            let idx = labels
                .iter()
                .map(|l| phase.atoms.iter().position(|a| a.label == *l).ok_or_else(|| at(format!("no atom {l}"))))
                .collect::<Result<Vec<_>, _>>()?;
            if !molecules.iter().any(|(_, m)| m.iter().any(|i| idx.contains(i))) {
                molecules.push((name.clone(), idx));
            }
        }
        let guest = |i: usize| molecules.iter().any(|(_, m)| m.contains(&i));
        let oxygen: Vec<Vec3> = phase
            .atoms
            .iter()
            .enumerate()
            .filter(|(i, a)| is_o(&a.element) && !guest(*i))
            .flat_map(|(_, a)| expand_site(&ops, a.xyz, SITE_TOL))
            .collect();
        if oxygen.is_empty() {
            return Err(at("no water oxygen".into()));
        }
        let mut r = Reference { space_group: sg.symbol.into(), cell, ops, oxygen, kinds, guests: Vec::new() };
        for k in &r.kinds {
            let nearest = r.oxygen.iter().map(|o| norm(r.nearest(sub(*o, k.centre)))).fold(f64::INFINITY, f64::min);
            if nearest < CAGE_RADIUS {
                return Err(at(format!("water oxygen {nearest:.2} Å from the centre of cage {}; not the standard setting", k.cage)));
            }
        }
        for (name, idx) in &molecules {
            if let Some(g) = r.guest_model(phase, name, idx) {
                r.guests.push(g);
            }
        }
        Ok(r)
    }

    /// Cartesian (Å) shortest image of a fractional difference.
    fn nearest(&self, d: Vec3) -> Vec3 {
        let p = Periodic::new(self.cell.vectors()).expect("a valid cell");
        p.min_image(cartesian(&self.cell.vectors(), d))
    }

    fn guest_model(&self, phase: &Phase, name: &str, idx: &[usize]) -> Option<GuestModel> {
        let heavy: Vec<usize> = idx.iter().copied().filter(|&i| !is_h(&phase.atoms[i].element)).collect();
        let first = phase.atoms[*heavy.first()?].xyz;
        // Whole molecule around its first atom.
        let place = |i: usize| add(first, self.cell.fractional(self.nearest(sub(phase.atoms[i].xyz, first))));
        let x: Vec<Vec3> = heavy.iter().map(|&i| place(i)).collect();
        let centroid = mean(&x);
        let mut best: Option<(f64, usize, Vec3)> = None;
        for (k, kind) in self.kinds.iter().enumerate() {
            for c in expand_site(&self.ops, kind.centre, SITE_TOL) {
                let d = self.nearest(sub(centroid, c));
                if best.is_none_or(|b| norm(d) < b.0) {
                    best = Some((norm(d), k, sub(centroid, self.cell.fractional(d))));
                }
            }
        }
        let (_, kind, centre) = best?;
        let ops: Vec<&SymOp> = self.ops.iter().filter(|op| self.same_site(op.apply(centre), self.kinds[kind].centre)).collect();
        let back = inverse(ops.iter().find(|op| det(&op.rot) > 0).or(ops.first())?);
        let onto = ops.into_iter().map(rotation).collect();
        let hydrogens = idx
            .iter()
            .copied()
            .filter(|i| !heavy.contains(i))
            .map(|i| {
                Hydrogen { label: phase.atoms[i].label.clone(), x: sub(place(i), centre) }
            })
            .collect();
        Some(GuestModel {
            name: name.into(),
            kind,
            labels: heavy.iter().map(|&i| phase.atoms[i].label.clone()).collect(),
            elements: heavy.iter().map(|&i| phase.atoms[i].element.clone()).collect(),
            centre,
            x: x.iter().map(|p| sub(*p, centre)).collect(),
            hydrogens,
            onto,
            back,
        })
    }

    fn same_site(&self, a: Vec3, b: Vec3) -> bool {
        sub(a, b).iter().all(|d| (d - d.round()).abs() < SITE_TOL)
    }

    /// The images of kind `k` in one cell, each with the rotation that carries the standard centre
    /// onto it (a proper one where the group has it) and its inverse.
    fn images(&self, k: usize) -> Vec<(Vec3, Mat3)> {
        let c0 = self.kinds[k].centre;
        expand_site(&self.ops, c0, SITE_TOL)
            .into_iter()
            .map(|c| {
                let mut onto = self.ops.iter().filter(|op| self.same_site(op.apply(c0), c));
                let first = onto.clone().next().expect("an image of the site");
                let op = onto.find(|op| det(&op.rot) > 0).unwrap_or(first);
                (c, inverse(op))
            })
            .collect()
    }
}

/// One cage of the MD box, in units of the reference cell.
#[derive(Debug, Clone)]
pub struct Cage {
    pub kind: usize,
    pub centre: Vec3,
    /// From the cage's frame to that of the standard centre (fractional).
    pub(crate) to_standard: Mat3,
    /// Positions in [`Setup::water`] of its shell.
    pub(crate) shell: Vec<usize>,
}

/// A guest molecule of the MD box: its heavy atoms.
#[derive(Debug, Clone)]
pub struct Guest {
    pub residue: String,
    pub atoms: Vec<usize>,
    pub names: Vec<String>,
    pub elements: Vec<&'static str>,
}

/// An MD box placed on a reference crystal.
#[derive(Debug, Clone)]
pub struct Setup {
    pub reference: Reference,
    /// Reference cells along each box vector.
    pub repeat: Vec3,
    pub water: Vec<usize>,
    pub cages: Vec<Cage>,
    pub guests: Vec<Guest>,
    /// rms distance (Å) of the water oxygens from their sites, after alignment.
    pub align_rms: f64,
    pub atoms: usize,
    pub warnings: Vec<String>,
    /// Fractional water positions of the alignment frame.
    start: Vec<Vec3>,
    /// Added to `repeat`·fractional, in units of the reference cell.
    shift: Vec3,
}

/// One frame in units of the reference cell, drift removed; not wrapped.
pub(crate) struct Placed {
    pub water: Vec<Vec3>,
    /// Heavy atoms of every guest, whole.
    pub guests: Vec<Vec<Vec3>>,
    /// Reference-cell vectors of this frame, Å.
    pub cell: Mat3,
}

impl Setup {
    pub fn new(reference: Reference, topology: &Topology, align: &Frame) -> Result<Self, String> {
        if topology.atoms.len() != align.x.len() {
            return Err(format!("the topology has {} atoms, the alignment frame {}", topology.atoms.len(), align.x.len()));
        }
        let boxed = Cell::from_vectors(align.cell.map(|r| r.map(|v| 10.0 * v)))?;
        let (md, cell) = (boxed.parameters(), reference.cell.parameters());
        let repeat = [0, 1, 2].map(|k| (md[k] / cell[k]).round().max(1.0));
        for k in 0..3 {
            let edge = md[k] / repeat[k];
            if (edge / cell[k] - 1.0).abs() > CELL_TOL || (md[k + 3] - cell[k + 3]).abs() > ANGLE_TOL {
                return Err(format!(
                    "the MD box {:.3?} is not a whole multiple of the reference cell {:.3?} (different framework?)",
                    md, cell
                ));
            }
        }
        let cells = (repeat[0] * repeat[1] * repeat[2]) as usize;
        let water = topology.water_oxygen();
        if water.len() != cells * reference.oxygen.len() {
            return Err(format!(
                "{} water oxygens in the MD box; {cells} reference cells hold {} (different framework?)",
                water.len(),
                cells * reference.oxygen.len()
            ));
        }
        let start: Vec<Vec3> = water.iter().map(|&i| boxed.fractional(align.x[i].map(|v| 10.0 * f64::from(v)))).collect();
        let scaled: Vec<Vec3> = start.iter().map(|f| [0, 1, 2].map(|k| f[k] * repeat[k])).collect();
        let (shift, align_rms) = align_origin(&reference, &scaled)?;
        let placed: Vec<Vec3> = scaled.iter().map(|u| add(*u, shift)).collect();
        let mut cages = Vec::new();
        for k in 0..reference.kinds.len() {
            for (c, to_standard) in reference.images(k) {
                for i in 0..repeat[0] as usize {
                    for j in 0..repeat[1] as usize {
                        for l in 0..repeat[2] as usize {
                            let centre = add(c, [i as f64, j as f64, l as f64]);
                            let d: Vec<f64> =
                                placed.iter().map(|o| norm(cartesian(&reference.cell.vectors(), wrapped(sub(*o, centre), repeat)))).collect();
                            let mut order: Vec<usize> = (0..d.len()).collect();
                            order.sort_by(|a, b| d[*a].total_cmp(&d[*b]));
                            order.truncate(reference.kinds[k].shell);
                            cages.push(Cage { kind: k, centre, to_standard, shell: order });
                        }
                    }
                }
            }
        }
        let guests: Vec<Guest> = topology
            .guests()
            .map(|(_, m)| {
                let atoms: Vec<usize> =
                    (m.first..m.first + m.count).filter(|&i| !matches!(topology.atoms[i].element, None | Some("H"))).collect();
                Guest {
                    residue: m.residue.clone(),
                    names: atoms.iter().map(|&i| topology.atoms[i].name.clone()).collect(),
                    elements: atoms.iter().filter_map(|&i| topology.atoms[i].element).collect(),
                    atoms,
                }
            })
            .filter(|g| !g.atoms.is_empty())
            .collect();
        let mut warnings = topology.warnings.clone();
        for (name, r) in topology.residues.iter().filter(|r| !matches!(r.1.class, Class::Water | Class::Guest)) {
            warnings.push(format!("residue {name} ({} molecules) is not a guest and is left out", r.molecules));
        }
        if guests.is_empty() {
            return Err("no guest molecules in the topology".into());
        }
        Ok(Setup { reference, repeat, water, cages, guests, align_rms, atoms: topology.atoms.len(), warnings, start, shift })
    }

    /// Put a frame on the reference; without `remove_drift` the box stays where the run left it.
    pub(crate) fn place(&self, frame: &Frame, remove_drift: bool) -> Result<Placed, String> {
        if frame.x.len() != self.atoms {
            return Err(format!("frame at step {} has {} atoms, the topology {}", frame.step, frame.x.len(), self.atoms));
        }
        let p = Periodic::new(frame.cell).map_err(|e| format!("frame at step {}: {e}", frame.step))?;
        let water: Vec<Vec3> = self.water.iter().map(|&i| p.fractional(frame.x[i].map(f64::from))).collect();
        let drift = if remove_drift { drift(&water, &self.start) } else { [0.0; 3] };
        let unit = |f: Vec3| [0, 1, 2].map(|k| self.repeat[k] * (f[k] - drift[k]) + self.shift[k]);
        let guests = self
            .guests
            .iter()
            .map(|g| {
                let x: Vec<[f32; 3]> = g.atoms.iter().map(|&i| frame.x[i]).collect();
                p.whole(&x).into_iter().map(|c| unit(p.fractional(c))).collect()
            })
            .collect();
        let cell = [0, 1, 2].map(|k| frame.cell[k].map(|v| 10.0 * v / self.repeat[k]));
        Ok(Placed { water: water.into_iter().map(unit).collect(), guests, cell })
    }

    /// Nearest cage of a position, and the position relative to its lattice point.
    pub(crate) fn cage_of(&self, u: Vec3) -> (usize, Vec3) {
        let m = self.reference.cell.vectors();
        let mut best = (0, [0.0; 3], f64::INFINITY);
        for (i, c) in self.cages.iter().enumerate() {
            let d = wrapped(sub(u, c.centre), self.repeat);
            let r = cartesian(&m, d);
            let r2 = dot(r, r);
            if r2 < best.2 {
                best = (i, d, r2);
            }
        }
        (best.0, best.1)
    }

    /// The reference model of a guest in a cage of `kind`, with the guest's atoms in its order; `x`
    /// are Cartesian positions of one frame.
    pub(crate) fn model_of(&self, guest: usize, kind: usize, x: &[Vec3]) -> Option<(usize, Vec<usize>)> {
        let m = self.reference.cell.vectors();
        let mut best: Option<(usize, Vec<usize>, f64)> = None;
        for (i, model) in self.reference.guests.iter().enumerate().filter(|g| g.1.kind == kind) {
            let at: Vec<Vec3> = model.x.iter().map(|f| cartesian(&m, *f)).collect();
            if let Some((order, rms)) = match_atoms(&self.guests[guest].elements, x, &model.elements, &at) {
                if rms <= MATCH_RMS && best.as_ref().is_none_or(|b| rms < b.2) {
                    best = Some((i, order, rms));
                }
            }
        }
        best.map(|(i, order, _)| (i, order))
    }

    /// Where the shell of a cage has moved its centre to, relative to the lattice point.
    pub(crate) fn cage_offset(&self, cage: usize, water: &[Vec3]) -> Vec3 {
        let c = &self.cages[cage];
        let d: Vec<Vec3> = c.shell.iter().map(|&i| wrapped(sub(water[i], c.centre), self.repeat)).collect();
        mean(&d)
    }
}

/// Translation of the water framework from `start` (fractional): the mean displacement, unwrapped
/// about its circular mean.
fn drift(now: &[Vec3], start: &[Vec3]) -> Vec3 {
    [0, 1, 2].map(|k| {
        let tau = std::f64::consts::TAU;
        let (mut s, mut c) = (0.0, 0.0);
        for (a, b) in now.iter().zip(start) {
            let (si, co) = (tau * (a[k] - b[k])).sin_cos();
            s += si;
            c += co;
        }
        let guess = s.atan2(c) / tau;
        let sum: f64 = now
            .iter()
            .zip(start)
            .map(|(a, b)| {
                let d = a[k] - b[k] - guess;
                d - d.round()
            })
            .sum();
        guess + sum / now.len() as f64
    })
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(f64::total_cmp);
    let n = v.len();
    if n % 2 == 1 {
        v[n / 2]
    } else {
        (v[n / 2 - 1] + v[n / 2]) / 2.0
    }
}

/// Shift that puts the water oxygens `u` (units of the reference cell) on the reference sites, with
/// the rms distance left: every reference site in turn under the first oxygen, improved by the
/// median of the differences to the nearest sites; every site must be reached.
fn align_origin(r: &Reference, u: &[Vec3]) -> Result<(Vec3, f64), String> {
    let m = r.cell.vectors();
    let nearest = |p: Vec3| -> (usize, Vec3, f64) {
        let mut best = (0, [0.0; 3], f64::INFINITY);
        for (i, o) in r.oxygen.iter().enumerate() {
            let d = wrapped(sub(*o, p), [1.0; 3]);
            let c = cartesian(&m, d);
            let d2 = dot(c, c);
            if d2 < best.2 {
                best = (i, d, d2);
            }
        }
        best
    };
    let mut best: Option<(Vec3, f64)> = None;
    for site in &r.oxygen {
        let mut shift = sub(*site, u[0]);
        for _ in 0..9 {
            let d: Vec<Vec3> = u.iter().map(|p| nearest(add(*p, shift)).1).collect();
            let step = [0, 1, 2].map(|k| median(d.iter().map(|v| v[k]).collect()));
            shift = add(shift, step);
            if norm(step) < 1e-9 {
                break;
            }
        }
        let mut hit = vec![false; r.oxygen.len()];
        let mut sum = 0.0;
        for p in u {
            let (i, _, d2) = nearest(add(*p, shift));
            hit[i] = true;
            sum += d2;
        }
        let rms = (sum / u.len() as f64).sqrt();
        if hit.iter().all(|h| *h) && best.is_none_or(|b| rms < b.1) {
            best = Some((shift, rms));
        }
    }
    match best {
        Some(b) if b.1 <= ALIGN_RMS => Ok(b),
        Some((_, rms)) => Err(format!("the water oxygens are {rms:.2} Å (rms) from the reference sites; different framework?")),
        None => Err("the water oxygens do not fill the reference sites; different framework?".into()),
    }
}

/// Order of the molecule's atoms that fits the model's distances best, with the rms difference (Å);
/// `None` when the elements differ.
pub(crate) fn match_atoms(elements: &[&str], x: &[Vec3], model_elements: &[String], model: &[Vec3]) -> Option<(Vec<usize>, f64)> {
    let n = x.len();
    if n != model.len() || n > 8 {
        return None;
    }
    let mut best: Option<(Vec<usize>, f64)> = None;
    let mut order = Vec::with_capacity(n);
    let mut used = vec![false; n];
    fn search(
        order: &mut Vec<usize>,
        used: &mut [bool],
        fits: &dyn Fn(usize, usize) -> bool,
        score: &dyn Fn(&[usize]) -> f64,
        best: &mut Option<(Vec<usize>, f64)>,
    ) {
        if order.len() == used.len() {
            let s = score(order);
            if best.as_ref().is_none_or(|b| s < b.1 - 1e-6) {
                *best = Some((order.clone(), s));
            }
            return;
        }
        for i in 0..used.len() {
            if !used[i] && fits(order.len(), i) {
                used[i] = true;
                order.push(i);
                search(order, used, fits, score, best);
                order.pop();
                used[i] = false;
            }
        }
    }
    let fits = |slot: usize, i: usize| elements[i] == model_elements[slot];
    let score = |o: &[usize]| {
        let (mut sum, mut pairs) = (0.0, 0.0);
        for a in 0..n {
            for b in 0..a {
                let d = norm(sub(x[o[a]], x[o[b]])) - norm(sub(model[a], model[b]));
                sum += d * d;
                pairs += 1.0;
            }
        }
        if pairs == 0.0 { 0.0 } else { f64::sqrt(sum / pairs) }
    };
    search(&mut order, &mut used, &fits, &score, &mut best);
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn phase(file: &str) -> Phase {
        let text = std::fs::read_to_string(format!("{}/fixtures/structures/{file}.cif", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let s = crate::cif::parse_cif(&text).unwrap();
        let sites = s.sites.iter().map(|a| {
            serde_json::json!({"label": a.label, "type": a.element, "xyz": a.frac, "occ": a.occupancy, "mult": 1, "adp": "I", "uiso": 0.02})
        });
        let b = serde_json::json!({"value": 1.0, "mix": 1.0});
        serde_json::from_value(serde_json::json!({"name": file, "space_group": s.space_group.unwrap(), "cell": s.parameters, "scale": 1.0,
            "size": b, "mustrain": b, "atoms": sites.collect::<Vec<_>>()}))
        .unwrap()
    }

    /// Every standard cage is as large and has as many oxygens around it as its faces say: a gap
    /// separates the shell from the next oxygen.
    #[test]
    fn standard_cages_fit_the_reference_structures() {
        for (file, want) in [("sI-CH4", 2), ("sII-THF", 2), ("sH-Xe-NH", 3)] {
            let ph = phase(file);
            let thf: Vec<String> = ph.atoms.iter().filter(|a| a.element != "H" && a.element != "O" || a.occ < 0.2).map(|a| a.label.clone()).collect();
            let group = CageGroup { phase: file.into(), cage: "g".into(), guest: None, atoms: thf, cages_per_cell: 1.0, full: false };
            let r = Reference::new(&ph, &[group], None).unwrap();
            assert_eq!(r.kinds.len(), want, "{file}");
            for k in &r.kinds {
                let mut d = Vec::new();
                for o in &r.oxygen {
                    for a in -1..=1 {
                        for b in -1..=1 {
                            for c in -1..=1 {
                                let f = add(sub(*o, k.centre), [f64::from(a), f64::from(b), f64::from(c)]);
                                d.push(norm(cartesian(&r.cell.vectors(), f)));
                            }
                        }
                    }
                }
                d.sort_by(f64::total_cmp);
                println!("{file} {}: shell {:.2}–{:.2} Å, next {:.2} Å", k.cage, d[0], d[k.shell - 1], d[k.shell]);
                assert!(d[0] > 3.4 && d[k.shell] > d[k.shell - 1] + 0.3, "{file} {}", k.cage);
            }
        }
    }

    #[test]
    fn other_settings_and_groups_are_errors() {
        let mut p = phase("sI-CH4");
        for a in &mut p.atoms {
            a.xyz = add(a.xyz, [0.17, 0.0, 0.0]);
        }
        assert!(Reference::new(&p, &[], None).unwrap_err().contains("standard setting"));
        assert!(Reference::new(&phase("Ih"), &[], None).unwrap_err().contains("no cages known"));
    }

    #[test]
    fn atoms_are_matched_by_element_and_distance() {
        let model = [[0.0, 0.0, 0.0], [1.5, 0.0, 0.0], [2.0, 1.3, 0.0]];
        let el = |s: &[&str]| s.iter().map(|e| e.to_string()).collect::<Vec<_>>();
        let x = [[2.0, 1.3, 0.1], [1.5, 0.0, 0.0], [0.0, 0.0, 0.0]];
        let (o, rms) = match_atoms(&["O", "C", "C"], &x, &el(&["C", "C", "O"]), &model).unwrap();
        assert_eq!(o, [2, 1, 0]);
        assert!(rms < 0.1);
        assert!(match_atoms(&["N", "C", "C"], &x, &el(&["C", "C", "O"]), &model).is_none());
    }

    #[test]
    fn drift_survives_the_box_border() {
        let start: Vec<Vec3> = (0..50).map(|i| [0.02 * i as f64, 0.5, 0.013 * i as f64 % 1.0]).collect();
        let now: Vec<Vec3> = start.iter().enumerate().map(|(i, s)| [(s[0] + 0.7).fract(), s[1] + 0.01 * ((i % 3) as f64 - 1.0), s[2]]).collect();
        let d = drift(&now, &start);
        assert!((d[0] - d[0].round() - (0.7 - 1.0)).abs() < 1e-12 && d[1].abs() < 1e-3 && d[2].abs() < 1e-12, "{d:?}");
    }
}
