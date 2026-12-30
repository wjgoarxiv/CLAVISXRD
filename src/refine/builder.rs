// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! A hydrate phase from a framework, guests and cage occupancies: the water framework of the
//! shipped reference, each guest as a rigid molecule in its cage, the cage groups and the hydrate
//! equations, ready for the `structure` routine.

use serde::{Deserialize, Serialize};

use crate::refine::cages::hydrate_constraints;
use crate::refine::guests::{clearance, hypothesis, library, place_guest, Molecule, Pose};
use crate::refine::model::{Atom, Broadening, Phase, Project};
use crate::refine::search::Rng;
use crate::symmetry::{expand_site, space_group};

/// Framework, its shipped reference and whether it is a semiclathrate.
const FRAMEWORKS: [(&str, &str, bool); 5] =
    [("sI", "sI-CH4", false), ("sII", "sII-THF", false), ("sH", "sH-Xe-NH", false), ("TBAB", "TBAB-P-4", true), ("TBPB", "TBPB-Pmma", true)];

/// Orientations tried at the cage centre before a molecule counts as too large for the cage.
pub const ORIENTATIONS: usize = 200;
const SEED: u64 = 1;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GuestRequest {
    /// A molecule of the project, one of those given to `build` or a built-in one, by name.
    pub molecule: String,
    pub cage: String,
    pub theta: f64,
    /// Without a pose the molecule sits on the cage centre, turned until it keeps the contact limits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pose: Option<Pose>,
    /// The guests of this cage fill it: their θ add up to one and stay so.
    #[serde(default)]
    pub full: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct BuildRequest {
    /// `sI`, `sII`, `sH`, `TBAB` or `TBPB`.
    pub framework: String,
    /// The phase name; the framework's when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// a, b, c (Å), α, β, γ (degrees); the reference's when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cell: Option<[f64; 6]>,
    #[serde(default)]
    pub guests: Vec<GuestRequest>,
    /// A named mixed-guest template (`guests::hypothesis`) in place of `guests`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hypothesis: Option<String>,
}

/// Water of the shipped clathrate references: `O` or `H` and a number.
fn is_water(label: &str) -> bool {
    let mut c = label.chars();
    matches!(c.next(), Some('O' | 'H')) && c.as_str().chars().all(|d| d.is_ascii_digit()) && label.len() > 1
}

/// The asked cell, when it is the reference's cell rescaled.
fn rescaled(reference: [f64; 6], asked: [f64; 6]) -> Result<[f64; 6], String> {
    const AXES: [&str; 3] = ["a", "b", "c"];
    for k in 0..3 {
        let ratio = asked[k] / reference[k];
        if !(ratio.is_finite() && (0.8..=1.25).contains(&ratio)) {
            return Err(format!("cell {} = {} Å is not between 0.8 and 1.25 times the framework's {} Å", AXES[k], asked[k], reference[k]));
        }
        if (asked[k + 3] - reference[k + 3]).abs() > 1e-6 {
            return Err(format!("cell angle {}° is {}° in this framework", asked[k + 3], reference[k + 3]));
        }
    }
    for (i, j) in [(0, 1), (1, 2)] {
        if reference[i] == reference[j] && (asked[i] - asked[j]).abs() > 1e-9 {
            return Err(format!("cell {} and {} are equal in this framework ({} and {} Å asked)", AXES[i], AXES[j], asked[i], asked[j]));
        }
    }
    Ok(asked)
}

/// The atom of rigid body `body` that is nearest to a host oxygen against its contact limit, when
/// it is nearer than the limit: label, distance and limit (Å).
fn touching(project: &Project, phase: &str, body: &str) -> Result<Option<(String, f64, f64)>, String> {
    let ph = project.phases.iter().find(|ph| ph.name == phase).ok_or_else(|| format!("no phase {phase:?}"))?;
    let Some(body) = ph.bodies.iter().find(|b| b.name == body) else { return Ok(None) };
    Ok(clearance(project, phase, &body.atoms)?.contact.map(|c| (c.atom, c.distance, c.limit)))
}

/// Place `m` on the centre of `cage` in the first of the identity and `ORIENTATIONS` seeded
/// orientations that keeps the contact limits. A molecule that keeps them in none is placed in
/// the orientation that comes nearest to keeping them: where a guest goes is the user's choice,
/// and [`crate::refine::guests::guest_contact`] words the warning.
fn fit_in(project: &mut Project, phase: &str, g: &GuestRequest, m: &Molecule) -> Result<(), String> {
    let mut rng = Rng::new(SEED);
    let body = format!("{}_{}", m.name, g.cage);
    let mut best: Option<(f64, Project)> = None;
    for n in 0..=ORIENTATIONS {
        let quaternion = if n == 0 { Pose::default().quaternion } else { rng.rotation() };
        let mut trial = project.clone();
        place_guest(&mut trial, phase, &g.cage, m, g.theta, &Pose { offset: [0.0; 3], quaternion }, false)?;
        match touching(&trial, phase, &body)? {
            None => {
                *project = trial;
                return Ok(());
            }
            // How far inside its limit the worst atom is: the least of these is the best orientation.
            Some((_, least, limit)) => {
                if best.as_ref().is_none_or(|b| limit - least < b.0) {
                    best = Some((limit - least, trial));
                }
            }
        }
    }
    *project = best.expect("the identity was tried").1;
    Ok(())
}

/// Add the phase `request` asks for to `project`: host, guests, cage groups and the hydrate
/// equations that are not there yet. By name the project's own molecules come first, then
/// `molecules`, then the built-in ones.
/// Returns the phase name; on an error the project is as it was.
pub fn build(project: &mut Project, request: &BuildRequest, molecules: &[Molecule]) -> Result<String, String> {
    let names = || FRAMEWORKS.iter().map(|f| f.0).collect::<Vec<_>>().join(", ");
    let &(framework, reference, semi) =
        FRAMEWORKS.iter().find(|f| f.0 == request.framework).ok_or_else(|| format!("no framework {:?}; there are {}", request.framework, names()))?;
    let name = request.name.clone().unwrap_or_else(|| framework.to_string());
    if name.is_empty() || project.phases.iter().any(|ph| ph.name == name) {
        return Err(format!("the project has a phase {name:?} already; give the new one another name"));
    }
    if semi {
        if let Some(g) = request.guests.first() {
            return Err(format!("{framework} is a semiclathrate: its cation is part of the framework, so {} cannot be put into a cage of it", g.molecule));
        }
        if let Some(h) = &request.hypothesis {
            return Err(format!("{framework} is a semiclathrate: its cation is part of the framework, so the guest template {h} does not apply"));
        }
    }
    if request.hypothesis.is_some() && !request.guests.is_empty() {
        return Err("give either a guest template or a list of guests, not both".into());
    }
    let s = crate::wasm::reference(reference)?;
    let symbol = s.space_group.clone().ok_or_else(|| format!("reference {reference}: no space group"))?;
    let ops = space_group(&symbol).ok_or_else(|| format!("reference {reference}: unknown space group {symbol}"))?.full_ops();
    let atoms = s
        .sites
        .iter()
        .filter(|x| semi || is_water(&x.label))
        .map(|x| Atom {
            label: x.label.clone(),
            element: x.element.clone(),
            xyz: x.frac,
            occ: x.occupancy,
            mult: expand_site(&ops, x.frac, 1e-4).len() as u32,
            adp: if x.u_aniso.is_some() { "A" } else { "I" }.into(),
            uiso: x.u_aniso.is_none().then_some(x.u_iso),
            uij: x.u_aniso,
        })
        .collect();
    let cell = match request.cell {
        Some(asked) => rescaled(s.parameters, asked)?,
        None => s.parameters,
    };
    let broadening = |value: f64, mix: f64| Broadening { model: "isotropic".into(), value, mix };
    let mut next = project.clone();
    next.phases.push(Phase {
        name: name.clone(),
        space_group: symbol,
        cell,
        framework: Some(framework.into()),
        scale: 1.0,
        size: broadening(1.0, 1.0),
        // Gaussian, as the routines start it: a Lorentzian share would drive the instrument's own
        // width below zero.
        mustrain: broadening(1000.0, 0.0),
        atoms,
        bodies: Vec::new(),
    });

    // By name the project's own molecule comes first, then a given one, then the built-in one.
    let all: Vec<Molecule> = project.molecules.iter().chain(molecules).cloned().chain(library()).collect();
    if let Some(h) = &request.hypothesis {
        hypothesis(&mut next, &name, h, &all)?;
    }
    for (k, g) in request.guests.iter().enumerate() {
        let shared: Vec<&GuestRequest> = request.guests.iter().filter(|o| o.cage == g.cage).collect();
        let sum = (shared.iter().map(|o| o.theta).sum::<f64>() * 1e9).round() / 1e9;
        let listed = || shared.iter().map(|o| format!("{} {}", o.molecule, o.theta)).collect::<Vec<_>>().join(" + ");
        if request.guests[..k].iter().all(|o| o.cage != g.cage) {
            if sum > 1.0 + 1e-9 {
                return Err(format!("cage {}: {} = {sum} is more than one molecule per cage", g.cage, listed()));
            }
            if shared.iter().any(|o| o.full) && (sum - 1.0).abs() > 1e-9 {
                return Err(format!("cage {} is marked full, but {} = {sum}, not 1", g.cage, listed()));
            }
        }
        let m = all.iter().find(|m| m.name == g.molecule).ok_or_else(|| {
            format!("no molecule {:?}; the built-in ones are {}", g.molecule, library().iter().map(|m| m.name.clone()).collect::<Vec<_>>().join(", "))
        })?;
        match &g.pose {
            Some(pose) => {
                place_guest(&mut next, &name, &g.cage, m, g.theta, pose, false)?;
                if let Some((label, least, limit)) = touching(&next, &name, &format!("{}_{}", m.name, g.cage))? {
                    return Err(format!("{} in cage {}: at the given pose atom {label} is {least:.2} Å from a host oxygen, nearer than {limit} Å", m.name, g.cage));
                }
            }
            None => fit_in(&mut next, &name, g, m)?,
        }
    }
    // Marked once every guest is in: until then the guests of a full cage do not add up to 1.
    for g in next.cages.iter_mut().filter(|g| g.phase == name) {
        g.full |= request.guests.iter().any(|o| o.cage == g.cage && o.full);
    }
    for row in hydrate_constraints(&next)? {
        if !next.constraints.iter().any(|c| c.kind == row.kind && c.vars == row.vars) {
            next.constraints.push(row);
        }
    }
    *project = next;
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::refine::guests::pose_of;
    use crate::refine::lsq::Observed;
    use crate::refine::routines::{run_routine, Options, Purpose};
    use serde_json::Value;
    use std::path::PathBuf;

    fn text(name: &str) -> String {
        std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/golden/guests").join(name)).unwrap()
    }

    /// A golden project without its phases, groups and equations.
    fn empty(name: &str) -> (Project, Project) {
        let truth = Project::from_json(&text(name)).unwrap();
        let mut p = truth.clone();
        (p.phases, p.cages, p.constraints) = (Vec::new(), Vec::new(), Vec::new());
        (p, truth)
    }

    /// The guests of a golden as requests with the golden's own molecules and poses.
    fn as_built(truth: &Project) -> (Vec<GuestRequest>, Vec<Molecule>) {
        let ph = &truth.phases[0];
        let mut molecules = Vec::new();
        let guests = truth
            .cages
            .iter()
            .map(|g| {
                let guest = g.guest.clone().unwrap();
                let first = ph.atoms.iter().find(|a| a.label == g.atoms[0]).unwrap();
                let pose = ph.bodies.iter().find(|b| b.atoms == g.atoms).map(|b| {
                    let elements = b.atoms.iter().map(|l| ph.atoms.iter().find(|a| a.label == *l).unwrap().element.clone()).collect();
                    molecules.push(Molecule::new(&guest, elements, b.xyz.clone()).unwrap());
                    pose_of(truth, &ph.name, &guest, &g.cage).unwrap()
                });
                GuestRequest { molecule: guest, cage: g.cage.clone(), theta: first.occ * first.mult as f64 / g.cages_per_cell, pose, full: g.full }
            })
            .collect();
        (guests, molecules)
    }

    fn request(framework: &str, guests: &[(&str, &str, f64)]) -> BuildRequest {
        let guests = guests.iter().map(|&(m, c, theta)| GuestRequest { molecule: m.into(), cage: c.into(), theta, pose: None, full: false }).collect();
        BuildRequest { framework: framework.into(), guests, ..BuildRequest::default() }
    }

    #[test]
    fn builder_gives_the_golden_phase_from_nothing() {
        let (mut p, truth) = empty("a_truth.json");
        let (guests, molecules) = as_built(&truth);
        println!("asked: {:?}", guests.iter().map(|g| (&g.molecule, &g.cage, g.theta)).collect::<Vec<_>>());
        assert_eq!(guests.iter().map(|g| (g.molecule.as_str(), g.cage.as_str())).collect::<Vec<_>>(), [("R22", "LC"), ("N2", "SC")]);
        assert!((guests[0].theta - 0.9).abs() < 1e-12 && (guests[1].theta - 0.6).abs() < 1e-12);
        let name = build(&mut p, &BuildRequest { framework: "sI".into(), guests, ..BuildRequest::default() }, &molecules).unwrap();
        assert_eq!(name, "sI");
        let (ours, theirs) = (&p.phases[0], &truth.phases[0]);
        assert_eq!((&ours.space_group, ours.cell, &ours.framework, ours.atoms.len()), (&theirs.space_group, theirs.cell, &theirs.framework, theirs.atoms.len()));
        let mut worst: f64 = 0.0;
        for (a, b) in ours.atoms.iter().zip(&theirs.atoms) {
            assert_eq!((&a.label, &a.element, a.mult, &a.adp, a.uiso), (&b.label, &b.element, b.mult, &b.adp, b.uiso));
            assert!((a.occ - b.occ).abs() < 1e-12, "{}: {} against {}", a.label, a.occ, b.occ);
            worst = a.xyz.iter().zip(b.xyz).map(|(x, y)| (x - y).abs()).fold(worst, f64::max);
        }
        println!("{} atoms, positions within {worst:.1e} of the golden", ours.atoms.len());
        assert!(worst < 1e-9);
        assert_eq!(ours.bodies.len(), theirs.bodies.len());
        for (a, b) in ours.bodies.iter().zip(&theirs.bodies) {
            assert_eq!((&a.name, &a.atoms, &a.xyz), (&b.name, &b.atoms, &b.xyz));
        }
        assert_eq!(p.cages, truth.cages);
        assert_eq!(p.constraints, hydrate_constraints(&truth).unwrap());
        assert!(!p.constraints.is_empty());
    }

    #[test]
    fn builder_phase_runs_through_structure() {
        let (mut p, start) = empty("d_start.json");
        let (mut guests, molecules) = as_built(&start);
        guests.iter_mut().filter(|g| g.cage == "LC").for_each(|g| g.full = true);
        build(&mut p, &BuildRequest { framework: "sH".into(), guests, ..BuildRequest::default() }, &molecules).unwrap();
        assert_eq!(p.cages.iter().map(|g| (g.cage.as_str(), g.full)).collect::<Vec<_>>(), [("SC", false), ("MC", false), ("LC", true)]);
        let d = crate::expdata::parse(&text("d_data.csv")).unwrap();
        let obs = Observed::from_sigma(d.two_theta, d.intensity, &d.sigma.unwrap());
        let (run, checked) = run_routine(&mut p, &obs, Purpose::Structure, &Options::default(), &mut |_| true).unwrap();
        let truth: Value = serde_json::from_str(&text("d_start.json")).unwrap();
        println!("structure on the built sH phase: Rwp {:.4}, {:?}, {} held", run.fit.rwp, checked.status, checked.held.len());
        for row in &run.occupancy.cages {
            let want = truth["truth_theta"][&row.cage].as_f64().unwrap();
            println!("| {} | {} | {:.4} | {:?} | {want} |", row.cage, row.guest.as_deref().unwrap(), row.theta, row.sigma);
            match row.cage.as_str() {
                "LC" => assert_eq!((row.theta, row.sigma), (1.0, None)),
                _ => assert!((row.theta - want).abs() <= 2.0 * row.sigma.unwrap(), "{}: {} against {want}", row.cage, row.theta),
            }
        }
    }

    #[test]
    fn builder_places_library_guests_clear_of_the_host() {
        let (mut p, _) = empty("a_truth.json");
        let mut r = request("sII", &[("THF", "LC", 1.0), ("CH4", "SC", 0.5)]);
        r.cell = Some([17.2, 17.2, 17.2, 90.0, 90.0, 90.0]);
        r.name = Some("THF hydrate".into());
        let name = build(&mut p, &r, &[]).unwrap();
        let ph = &p.phases[0];
        assert_eq!((name.as_str(), ph.cell[0], ph.bodies.len(), p.cages.len()), ("THF hydrate", 17.2, 2, 2));
        for b in &ph.bodies {
            assert_eq!(touching(&p, &name, &b.name).unwrap(), None);
        }
        // A second phase in the same project: its equations name the second phase.
        build(&mut p, &request("sI", &[("CO2", "LC", 0.9), ("CO2", "SC", 0.7)]), &[]).unwrap();
        assert_eq!(p.phases.len(), 2);
        assert!(p.constraints.iter().any(|c| c.vars[0].starts_with("1::")));
        crate::refine::cages::check_groups(&p).unwrap();
        // A mixed-guest template.
        let (mut q, _) = empty("a_truth.json");
        build(&mut q, &BuildRequest { framework: "sI".into(), hypothesis: Some("SC_LC".into()), ..BuildRequest::default() }, &[]).unwrap();
        assert_eq!(q.cages.iter().map(|g| (g.guest.as_deref().unwrap(), g.cage.as_str(), g.full)).collect::<Vec<_>>(), [("R22", "LC", true), ("N2", "SC", false), ("N2", "LC", true)]);
        // A semiclathrate is its reference as it is.
        let (mut t, _) = empty("a_truth.json");
        build(&mut t, &request("TBPB", &[]), &[]).unwrap();
        assert!(t.phases[0].atoms.iter().any(|a| a.element == "P") && t.cages.is_empty());
    }

    #[test]
    fn builder_refuses_by_name() {
        let (p, _) = empty("a_truth.json");
        let refused = |r: &BuildRequest| {
            let mut q = p.clone();
            let e = build(&mut q, r, &[]).unwrap_err();
            assert_eq!(q, p, "a refused request leaves the project as it was");
            println!("{e}");
            e
        };
        let e = refused(&request("sI", &[("Xe", "MC", 0.5)]));
        assert_eq!(e, "phase sI: framework sI has no cage \"MC\"");
        let e = refused(&request("sI", &[("R22", "LC", 0.8), ("N2", "LC", 0.4)]));
        assert_eq!(e, "cage LC: R22 0.8 + N2 0.4 = 1.2 is more than one molecule per cage");
        let e = refused(&request("TBPB", &[("CH4", "SC", 0.5)]));
        assert_eq!(e, "TBPB is a semiclathrate: its cation is part of the framework, so CH4 cannot be put into a cage of it");
        // A molecule too large for its cage is built all the same, with a warning to be had.
        let mut large = p.clone();
        build(&mut large, &request("sI", &[("NH", "SC", 1.0)]), &[]).unwrap();
        let said = crate::refine::guests::guest_contact(&large, "sI", "NH", "SC").unwrap().expect("a warning");
        assert!(said.contains("NH in cage SC") && said.contains("nearer than"), "{said}");
        let mut full = request("sI", &[("R22", "LC", 0.7), ("N2", "LC", 0.2)]);
        full.guests[0].full = true;
        assert_eq!(refused(&full), "cage LC is marked full, but R22 0.7 + N2 0.2 = 0.9, not 1");
        let mut cell = request("sI", &[]);
        cell.cell = Some([11.9, 11.9, 12.1, 90.0, 90.0, 90.0]);
        assert_eq!(refused(&cell), "cell b and c are equal in this framework (11.9 and 12.1 Å asked)");
        cell.cell = Some([5.0, 5.0, 5.0, 90.0, 90.0, 90.0]);
        assert_eq!(refused(&cell), "cell a = 5 Å is not between 0.8 and 1.25 times the framework's 11.8857 Å");
        assert_eq!(refused(&request("sIII", &[])), "no framework \"sIII\"; there are sI, sII, sH, TBAB, TBPB");
        assert!(refused(&request("sI", &[("C60", "LC", 1.0)])).starts_with("no molecule \"C60\"; the built-in ones are CH4, CO2, N2, THF, R22, EtOH, Xe, NH"));
        let mut posed = request("sI", &[("R22", "LC", 1.0)]);
        posed.guests[0].pose = Some(Pose { offset: [2.5, 0.0, 0.0], quaternion: [1.0, 0.0, 0.0, 0.0] });
        assert!(refused(&posed).starts_with("R22 in cage LC: at the given pose atom R22_LC_"));
        let mut q = p.clone();
        build(&mut q, &request("sI", &[]), &[]).unwrap();
        assert_eq!(build(&mut q, &request("sI", &[]), &[]).unwrap_err(), "the project has a phase \"sI\" already; give the new one another name");
    }

    /// Three guests that fill a cage together: none of the first two adds up to 1 with what is there.
    #[test]
    fn three_guests_fill_a_cage_marked_full() {
        let mut p = empty("a_truth.json").0;
        let guests = [("Xe", 0.5), ("CH4", 0.3), ("N2", 0.2)];
        let request = BuildRequest {
            framework: "sI".into(),
            guests: guests.map(|(m, theta)| GuestRequest { molecule: m.into(), cage: "LC".into(), theta, full: true, pose: None }).to_vec(),
            ..Default::default()
        };
        build(&mut p, &request, &[]).unwrap();
        assert!(p.cages.len() == 3 && p.cages.iter().all(|g| g.full));
        assert_eq!(p.constraints, hydrate_constraints(&p).unwrap());
        assert_eq!(p.constraints.iter().filter(|c| c.total == Some(1.0) || c.total == Some(6.0)).count(), 1);
    }
}
