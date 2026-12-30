// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! Cages: how many of each a unit cell holds, the constraints that tie a guest molecule and the
//! water framework together, and the occupancy and hydration-number report.

use serde::Serialize;

use crate::refine::lsq::Fit;
use crate::refine::model::{CageGroup, Constraint, Phase, Project};
use crate::refine::params::ParamId;
use crate::scatter::Species;

/// Uiso of a guest hydrogen relative to its heavy atom, and of a water hydrogen relative to O.
pub const H_GUEST_U: f64 = 1.5;
pub const H_HOST_U: f64 = 1.2;

const CLATHRATES: [(&str, &[(&str, f64)]); 3] = [
    ("sI", &[("SC", 2.0), ("LC", 6.0)]),
    ("sII", &[("SC", 16.0), ("LC", 8.0)]),
    ("sH", &[("SC", 3.0), ("MC", 2.0), ("LC", 1.0)]),
];
/// Semiclathrates and the cation's central atom, whose sites count the cages.
const SEMICLATHRATES: [(&str, &str); 2] = [("TBPB", "P"), ("TBAB", "N")];

/// Number of `cage` cages per unit cell of `phase`, from its framework. A semiclathrate's
/// `cation` cages are counted on the structure as it is now; call it before occupancies refine.
pub fn cages_per_cell(phase: &Phase, cage: &str) -> Result<f64, String> {
    let fw = phase.framework.as_deref().ok_or_else(|| format!("phase {}: no framework", phase.name))?;
    let no_cage = || format!("phase {}: framework {fw} has no cage {cage:?}", phase.name);
    if let Some((_, cages)) = CLATHRATES.iter().find(|(f, _)| *f == fw) {
        return cages.iter().find(|(c, _)| *c == cage).map(|(_, n)| *n).ok_or_else(no_cage);
    }
    let (_, centre) = SEMICLATHRATES
        .iter()
        .find(|(f, _)| *f == fw)
        .ok_or_else(|| format!("phase {}: unknown framework {fw:?}", phase.name))?;
    if cage != "cation" {
        return Err(no_cage());
    }
    let n: f64 = phase.atoms.iter().filter(|a| a.element == *centre).map(|a| a.mult as f64 * a.occ).sum();
    if n < 0.5 || (n - n.round()).abs() > 1e-3 {
        return Err(format!("phase {}: {n} {centre} atoms per cell is not a whole number of cation cages", phase.name));
    }
    Ok(n.round())
}

/// Index of the phase of a group and of its atoms, the reference atom first.
fn members(project: &Project, g: &CageGroup) -> Result<(usize, Vec<usize>), String> {
    let at = |m: &str| format!("cage {}/{}: {m}", g.phase, g.cage);
    let p = project.phases.iter().position(|ph| ph.name == g.phase).ok_or_else(|| at("no such phase"))?;
    if g.atoms.is_empty() {
        return Err(at("no guest atoms"));
    }
    let mut idx = Vec::new();
    for label in &g.atoms {
        let mut found = project.phases[p].atoms.iter().enumerate().filter(|(_, a)| a.label == *label);
        let i = found.next().ok_or_else(|| at(&format!("no atom {label}")))?.0;
        if found.next().is_some() {
            return Err(at(&format!("more than one atom {label}")));
        }
        idx.push(i);
    }
    Ok((p, idx))
}

/// Check every group's phase, atoms and framework. For sI, sII and sH the cage count must be the
/// registry's; a semiclathrate's only has to be positive, as its occupancies may have moved.
pub fn check_groups(project: &Project) -> Result<(), String> {
    for g in &project.cages {
        let (p, _) = members(project, g)?;
        let ph = &project.phases[p];
        let semi = SEMICLATHRATES.iter().any(|(f, _)| ph.framework.as_deref() == Some(f));
        if semi {
            if g.cage != "cation" || g.cages_per_cell <= 0.0 {
                return Err(format!("cage {}/{}: needs a positive cation cage count", g.phase, g.cage));
            }
            continue;
        }
        let n = cages_per_cell(ph, &g.cage)?;
        if n != g.cages_per_cell {
            return Err(format!("cage {}/{}: {} per cell, the framework has {n}", g.phase, g.cage, g.cages_per_cell));
        }
    }
    Ok(())
}

/// Guests that share a cage must be different molecules: no atom in two groups, and no guest
/// named twice in one cage.
pub fn check_shared(project: &Project) -> Result<(), String> {
    let mut seen: Vec<(usize, usize)> = Vec::new();
    for (k, g) in project.cages.iter().enumerate() {
        let (p, idx) = members(project, g)?;
        if let Some(&i) = idx.iter().find(|&&i| seen.contains(&(p, i))) {
            return Err(format!("cage {}/{}: atom {} is in two cage groups", g.phase, g.cage, project.phases[p].atoms[i].label));
        }
        seen.extend(idx.into_iter().map(|i| (p, i)));
        if g.guest.is_some() && project.cages[..k].iter().any(|o| o.phase == g.phase && o.cage == g.cage && o.guest == g.guest) {
            return Err(format!("cage {}/{}: guest {} is there twice", g.phase, g.cage, guest_name(g)));
        }
    }
    Ok(())
}

/// Atomic number of the element name of an atom, whatever its spelling: `O`, `O2-`, `O-2`, `D`,
/// `2H`, `H1+`. A name the scattering tables do not know is read by its leading letters, as the
/// label of a site is (`OW`, `HW1`). None for a pseudo atom and for a name that is no element.
pub fn atomic_number(element: &str) -> Option<u8> {
    match element {
        "O" => return Some(8),
        "H" | "D" => return Some(1),
        _ => {}
    }
    let z = |name: &str| Species::resolve(name).ok().map(|(s, _)| s.atomic_number());
    if let Some(known) = z(element) {
        return known;
    }
    let letters: String = element.trim().chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    (1..=letters.len().min(2)).rev().find_map(|n| z(&letters[..n])).flatten()
}

/// Hydrogen of any spelling, charge or isotope: `H`, `D`, `T`, `2H`, `H1+`.
pub(crate) fn is_h(element: &str) -> bool {
    atomic_number(element) == Some(1)
}

/// Oxygen of any spelling or charge: `O`, `O2-`, `O-2`, `OW`.
pub(crate) fn is_o(element: &str) -> bool {
    atomic_number(element) == Some(8)
}

/// Atom indices of phase `p` that belong to a cage group.
pub fn guests(project: &Project, p: usize) -> Result<Vec<usize>, String> {
    let mut out = Vec::new();
    for g in &project.cages {
        let (q, idx) = members(project, g)?;
        if q == p {
            out.extend(idx);
        }
    }
    Ok(out)
}

/// The cage groups of phase `p`: (index into `project.cages`, atom indices with the reference first).
pub fn groups(project: &Project, p: usize) -> Result<Vec<(usize, Vec<usize>)>, String> {
    let mut out = Vec::new();
    for (k, g) in project.cages.iter().enumerate() {
        let (q, idx) = members(project, g)?;
        if q == p {
            out.push((k, idx));
        }
    }
    Ok(out)
}

/// Guest atoms of phase `p` whose Uiso is refined: the isotropic ones of a group with an isotropic
/// heavy atom. The H of an anisotropic molecule have nothing to ride on and stay fixed.
pub fn guest_uiso(project: &Project, p: usize) -> Result<Vec<usize>, String> {
    let atoms = &project.phases[p].atoms;
    let mut out = Vec::new();
    for g in &project.cages {
        let (q, idx) = members(project, g)?;
        let iso: Vec<usize> = if q == p { idx.into_iter().filter(|&i| atoms[i].adp == "I").collect() } else { Vec::new() };
        if iso.iter().any(|&i| !is_h(&atoms[i].element)) {
            out.extend(iso);
        }
    }
    Ok(out)
}

/// Oxygen (or water pseudo atoms `Wa`) and hydrogen atoms of phase `p` outside the cage groups: the
/// water framework. The element decides, not how it is written: `O2-` is an oxygen and `2H` a hydrogen.
pub fn host(project: &Project, p: usize) -> Result<(Vec<usize>, Vec<usize>), String> {
    let guests = guests(project, p)?;
    let pick = |want: &dyn Fn(&str) -> bool| -> Vec<usize> {
        let atoms = &project.phases[p].atoms;
        (0..atoms.len()).filter(|i| want(&atoms[*i].element) && !guests.contains(i)).collect()
    };
    Ok((pick(&|e| e == "Wa" || is_o(e)), pick(&is_h)))
}

/// The cages of phase `p` that several groups share: the cage name and, per group, its index in
/// `project.cages` and its reference atom.
pub fn shared_cages(project: &Project, p: usize) -> Result<Vec<(String, Vec<(usize, usize)>)>, String> {
    let mut out: Vec<(String, Vec<(usize, usize)>)> = Vec::new();
    for (k, idx) in groups(project, p)? {
        let cage = &project.cages[k].cage;
        match out.iter_mut().find(|(c, _)| c == cage) {
            Some((_, members)) => members.push((k, idx[0])),
            None => out.push((cage.clone(), vec![(k, idx[0])])),
        }
    }
    out.retain(|(_, members)| members.len() > 1);
    Ok(out)
}

/// What a group is called in messages and blocks: its guest, or its reference atom without one.
pub fn guest_name(g: &CageGroup) -> &str {
    g.guest.as_deref().or(g.atoms.first().map(String::as_str)).unwrap_or("")
}

/// The equations of a hydrate model. Atoms of one guest molecule keep one population mult·frac;
/// isotropic heavy guest atoms share one Uiso per cage and their H ride at 1.5×; host O share one
/// Uiso per phase and host H ride at 1.2×. Guests that share a cage marked full add up to one
/// molecule per cage.
pub fn hydrate_constraints(project: &Project) -> Result<Vec<Constraint>, String> {
    check_groups(project)?;
    let (mut rows, mut sums) = (Vec::new(), Vec::new());
    let mut tie = |r: ParamId, o: ParamId, a: f64, b: f64| {
        rows.push(Constraint { kind: "equation".into(), vars: vec![r.name(), o.name()], mults: vec![a, -b], total: Some(0.0) })
    };
    for (p, ph) in project.phases.iter().enumerate() {
        let atoms = &ph.atoms;
        for g in &project.cages {
            let (q, idx) = members(project, g)?;
            if q != p {
                continue;
            }
            for &j in &idx[1..] {
                tie(ParamId::Frac(p, idx[0]), ParamId::Frac(p, j), atoms[idx[0]].mult as f64, atoms[j].mult as f64);
            }
            let iso: Vec<usize> = idx.into_iter().filter(|&i| atoms[i].adp == "I").collect();
            if let Some(&heavy) = iso.iter().find(|&&i| !is_h(&atoms[i].element)) {
                for j in iso.into_iter().filter(|&j| j != heavy) {
                    let ratio = if is_h(&atoms[j].element) { H_GUEST_U } else { 1.0 };
                    tie(ParamId::Uiso(p, heavy), ParamId::Uiso(p, j), ratio, 1.0);
                }
            }
        }
        for (_, members) in shared_cages(project, p)? {
            if members.iter().any(|&(k, _)| project.cages[k].full) {
                sums.push(Constraint {
                    kind: "equation".into(),
                    vars: members.iter().map(|&(_, i)| ParamId::Frac(p, i).name()).collect(),
                    mults: members.iter().map(|&(_, i)| atoms[i].mult as f64).collect(),
                    total: Some(project.cages[members[0].0].cages_per_cell),
                });
            }
        }
        let (o, h) = host(project, p)?;
        let iso = |v: Vec<usize>| v.into_iter().filter(|&i| atoms[i].adp == "I").collect::<Vec<_>>();
        let (o, h) = (iso(o), iso(h));
        if let Some(&first) = o.first() {
            for &j in &o[1..] {
                tie(ParamId::Uiso(p, first), ParamId::Uiso(p, j), 1.0, 1.0);
            }
            for j in h {
                tie(ParamId::Uiso(p, first), ParamId::Uiso(p, j), H_HOST_U, 1.0);
            }
        }
    }
    rows.extend(sums);
    Ok(rows)
}

#[derive(Debug, Clone, Serialize)]
pub struct CageRow {
    pub phase: String,
    pub cage: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guest: Option<String>,
    /// Guest molecules per cage.
    pub theta: f64,
    /// None when the occupancy was not refined.
    pub sigma: Option<f64>,
    /// Guest molecules per unit cell.
    pub population: f64,
    pub cages_per_cell: f64,
    /// θ is above 1 by more than its σ. The value stays as refined.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub above_one: bool,
}

/// Whether θ is above 1 by more than its σ; without a σ by more than 0.002, as the three-digit
/// occupancies of a published structure can stand for 1.001.
fn above_one(theta: f64, sigma: Option<f64>) -> bool {
    theta - 1.0 > sigma.filter(|s| s.is_finite() && *s > 1e-9).unwrap_or(0.002)
}

#[derive(Debug, Clone, Serialize)]
pub struct HydrationRow {
    pub phase: String,
    /// Water molecules per guest molecule.
    pub number: f64,
    pub sigma: Option<f64>,
    pub waters_per_cell: f64,
    pub guests_per_cell: f64,
}

/// The guests of a cage that several share, added up.
#[derive(Debug, Clone, Serialize)]
pub struct CageSum {
    pub phase: String,
    pub cage: String,
    pub guests: Vec<String>,
    /// Guest molecules per cage, all guests together.
    pub theta: f64,
    pub sigma: Option<f64>,
    /// As in [`CageRow`].
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub above_one: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Occupancy {
    pub cages: Vec<CageRow>,
    /// One row per cage with more than one guest.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sums: Vec<CageSum>,
    pub hydration: Vec<HydrationRow>,
    pub warnings: Vec<String>,
}

impl Occupancy {
    /// Whether a cage or the sum of a cage is marked as above 1.
    pub fn any_above_one(&self) -> bool {
        self.cages.iter().any(|c| c.above_one) || self.sums.iter().any(|c| c.above_one)
    }

    /// Take the σ of `phases` out: their occupancies kept the values they started with.
    pub fn not_refined(&mut self, phases: &[String]) {
        for c in self.cages.iter_mut().filter(|c| phases.contains(&c.phase)) {
            (c.sigma, c.above_one) = (None, above_one(c.theta, None));
        }
        for c in self.sums.iter_mut().filter(|c| phases.contains(&c.phase)) {
            (c.sigma, c.above_one) = (None, above_one(c.theta, None));
        }
        self.hydration.iter_mut().filter(|h| phases.contains(&h.phase)).for_each(|h| h.sigma = None);
    }
}

/// Occupancy of every cage group, θ = mult·frac of its reference atom / cages per cell, and the
/// hydration number waters / Σ guests of every phase with guests. σ come from the covariance of
/// `fit`, correlations included.
pub fn occupancy(project: &Project, fit: Option<&Fit>) -> Result<Occupancy, String> {
    check_groups(project)?;
    let mut out = Occupancy::default();
    // (mult, gradient) of every population term, to propagate sums.
    let gradient = |p: usize, i: usize, factor: f64| -> Option<Vec<(usize, f64)>> {
        let g = fit?.gradient(&ParamId::Frac(p, i).name())?;
        Some(g.into_iter().map(|(k, d)| (k, d * factor)).collect())
    };
    for (p, ph) in project.phases.iter().enumerate() {
        let atoms = &ph.atoms;
        let mut guests = 0.0;
        let mut d_guests: Vec<(usize, f64)> = Vec::new();
        let mut any = false;
        for g in &project.cages {
            let (q, idx) = members(project, g)?;
            if q != p {
                continue;
            }
            any = true;
            let population = |i: usize| atoms[i].mult as f64 * atoms[i].occ;
            let n = population(idx[0]);
            if let Some(&j) = idx.iter().find(|&&j| (population(j) - n).abs() > 1e-6 * n.abs().max(1e-2)) {
                out.warnings.push(format!(
                    "cage {}/{}: {} has {} atoms per cell, {} has {n}; the molecule is not whole",
                    g.phase,
                    g.cage,
                    atoms[j].label,
                    population(j),
                    atoms[idx[0]].label
                ));
            }
            let d = gradient(p, idx[0], atoms[idx[0]].mult as f64);
            let theta = n / g.cages_per_cell;
            let sigma = d.as_ref().zip(fit).map(|(d, f)| f.propagate(d) / g.cages_per_cell);
            out.cages.push(CageRow {
                phase: ph.name.clone(),
                cage: g.cage.clone(),
                guest: g.guest.clone(),
                theta,
                sigma,
                population: n,
                cages_per_cell: g.cages_per_cell,
                above_one: above_one(theta, sigma),
            });
            guests += n;
            d_guests.extend(d.unwrap_or_default());
        }
        if !any {
            continue;
        }
        for (cage, members) in shared_cages(project, p)? {
            let cages = project.cages[members[0].0].cages_per_cell;
            let d: Vec<(usize, f64)> = members.iter().filter_map(|&(_, i)| gradient(p, i, atoms[i].mult as f64 / cages)).flatten().collect();
            let theta = members.iter().map(|&(_, i)| atoms[i].mult as f64 * atoms[i].occ).sum::<f64>() / cages;
            let sigma = fit.filter(|_| !d.is_empty()).map(|f| f.propagate(&d));
            out.sums.push(CageSum {
                phase: ph.name.clone(),
                cage,
                guests: members.iter().map(|&(k, _)| guest_name(&project.cages[k]).to_string()).collect(),
                theta,
                sigma,
                above_one: above_one(theta, sigma),
            });
        }
        if guests <= 0.0 {
            out.warnings.push(format!("phase {}: no guests, so no hydration number", ph.name));
            continue;
        }
        let (o, _) = host(project, p)?;
        let waters: f64 = o.iter().map(|&i| atoms[i].mult as f64 * atoms[i].occ).sum();
        if waters <= 0.0 || waters.is_nan() {
            out.warnings.push(format!("phase {}: no host water found (no oxygen or Wa atom outside its cage groups), so no hydration number", ph.name));
            continue;
        }
        let mut d: Vec<(usize, f64)> = d_guests.iter().map(|&(k, v)| (k, -waters / (guests * guests) * v)).collect();
        for &i in &o {
            d.extend(gradient(p, i, atoms[i].mult as f64 / guests).unwrap_or_default());
        }
        out.hydration.push(HydrationRow {
            phase: ph.name.clone(),
            number: waters / guests,
            sigma: fit.filter(|_| !d.is_empty()).map(|f| f.propagate(&d)),
            waters_per_cell: waters,
            guests_per_cell: guests,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::symmetry::expand_site;

    fn start(case: &str) -> Project {
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/golden/refine").join(case).join("start.json");
        Project::from_json(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    const CASES: [&str; 8] = [
        "syn_si_ch4",
        "syn_two_phase",
        "ra01_ch4",
        "ra02_thf",
        "ra03_r22n2_si",
        "ra04_r22n2_sii",
        "ra05_xe_nh_sh",
        "tbpb_v1",
    ];

    /// sI with 46 water O, a 2a guest at frac 0.8 and a 6d guest at frac 0.95.
    fn hand_made() -> Project {
        let mut p = start("syn_si_ch4");
        p.constraints.clear();
        let atom = |label: &str, el: &str, xyz: [f64; 3], occ: f64, mult: u32| crate::refine::model::Atom {
            label: label.into(),
            element: el.into(),
            xyz,
            occ,
            mult,
            adp: "I".into(),
            uiso: Some(0.02),
            uij: None,
        };
        p.phases[0].atoms = vec![
            atom("O1", "O", [0.0, 0.5, 0.25], 1.0, 6),
            atom("O2", "O", [0.183, 0.183, 0.183], 1.0, 16),
            atom("O3", "O", [0.0, 0.309, 0.117], 1.0, 24),
            atom("GS", "Xe", [0.0, 0.0, 0.0], 0.8, 2),
            atom("GL", "Xe", [0.25, 0.5, 0.0], 0.95, 6),
        ];
        let group = |cage: &str, label: &str, n: f64| CageGroup {
            phase: p.phases[0].name.clone(),
            cage: cage.into(),
            guest: None,
            atoms: vec![label.into()],
            cages_per_cell: n,
            full: false,
        };
        p.cages = vec![group("SC", "GS", 2.0), group("LC", "GL", 6.0)];
        p
    }

    #[test]
    fn hand_made_si_matches_the_formula() {
        let r = occupancy(&hand_made(), None).unwrap();
        assert!(r.warnings.is_empty(), "{:?}", r.warnings);
        let t: Vec<f64> = r.cages.iter().map(|c| c.theta).collect();
        assert!((t[0] - 0.8).abs() < 1e-15 && (t[1] - 0.95).abs() < 1e-15, "{t:?}");
        // 46 / (2·0.8 + 6·0.95) = 46 / 7.3
        assert!((r.hydration[0].number - 46.0 / 7.3).abs() < 1e-12, "{:?}", r.hydration);
        assert!(r.cages.iter().all(|c| c.sigma.is_none()) && r.hydration[0].sigma.is_none());
    }

    /// Two refined fractions with covariance C: σ_θ and σ_N against the written-out formulas.
    #[test]
    fn sigma_follows_the_covariance() {
        let p = hand_made();
        let c = vec![vec![4e-4, -1e-4], vec![-1e-4, 9e-4]];
        let f = Fit {
            names: vec!["0::Afrac:3".into(), "0::Afrac:4".into()],
            values: vec![0.8, 0.95],
            sigma: vec![0.02, 0.03],
            covariance: c.clone(),
            dependent: vec![],
            warnings: vec![],
            no_effect: vec![],
            singular: vec![],
            cycles: vec![],
            chisq: 1.0,
            rwp: 1.0,
            rp: 1.0,
            gof: 1.0,
            converged: true,
            aborted: false,
            cancelled: false,
            nobs: 10,
            ycalc: vec![],
            max_shift_esd: 0.0,
        };
        let r = occupancy(&p, Some(&f)).unwrap();
        assert!((r.cages[0].sigma.unwrap() - 0.02).abs() < 1e-15 && (r.cages[1].sigma.unwrap() - 0.03).abs() < 1e-15);
        let var_g = 4.0 * c[0][0] + 36.0 * c[1][1] + 2.0 * 12.0 * c[0][1];
        let want = 46.0 / (7.3 * 7.3) * var_g.sqrt();
        assert!((r.hydration[0].sigma.unwrap() - want).abs() < 1e-12, "{:?} vs {want}", r.hydration[0].sigma);
    }

    #[test]
    fn a_cage_above_one_by_more_than_its_sigma_is_marked() {
        assert!(above_one(1.012, Some(0.003)) && !above_one(1.007, Some(0.008)));
        assert!(above_one(1.05, None) && !above_one(1.0008, None));
        assert!(!above_one(1.0 + 1e-12, Some(0.0)), "a sum held at 1 has no σ of its own");

        let r = occupancy(&hand_made(), None).unwrap();
        assert!(!r.any_above_one() && !serde_json::to_string(&r).unwrap().contains("above_one"), "written only when it is so");
        let mut p = hand_made();
        p.phases[0].atoms[4].occ = 1.03;
        // A second guest in the large cage: each below 1, together above.
        let mut second = p.phases[0].atoms[4].clone();
        (second.label, second.occ) = ("GM".into(), 0.02);
        p.phases[0].atoms.push(second);
        let mut group = p.cages[1].clone();
        group.atoms = vec!["GM".into()];
        p.cages.push(group);
        let r = occupancy(&p, None).unwrap();
        assert_eq!(r.cages.iter().map(|c| c.above_one).collect::<Vec<_>>(), [false, true, false]);
        assert!(r.sums.len() == 1 && r.sums[0].above_one && r.any_above_one());
        assert!(serde_json::to_string(&r).unwrap().contains("\"above_one\":true"));
    }

    /// Failure QA.
    #[test]
    fn unknown_framework_and_bad_groups_are_errors() {
        let check = |edit: &dyn Fn(&mut Project), want: &str| {
            let mut p = hand_made();
            edit(&mut p);
            let e = occupancy(&p, None).expect_err(want);
            assert!(e.contains(want), "{e}");
            println!("{e}");
        };
        check(&|p| p.phases[0].framework = Some("sX".into()), "unknown framework \"sX\"");
        check(&|p| p.phases[0].framework = None, "no framework");
        check(&|p| p.cages[0].cage = "MC".into(), "no cage \"MC\"");
        check(&|p| p.cages[1].cages_per_cell = 8.0, "the framework has 6");
        check(&|p| p.cages[0].atoms = vec!["nope".into()], "no atom nope");
        check(&|p| p.cages[0].phase = "nope".into(), "no such phase");
        check(&|p| p.phases[0].atoms[4].label = "GS".into(), "more than one atom GS");
    }

    #[test]
    fn broken_molecule_is_a_warning() {
        let mut p = hand_made();
        p.cages[0].atoms.push("GL".into());
        let r = occupancy(&p, None).unwrap();
        assert!(r.warnings.iter().any(|w| w.contains("not whole")), "{:?}", r.warnings);
    }

    /// The cation cages are the P (N) sites: 2 in Pmma TBPB, read from the structure.
    #[test]
    fn semiclathrate_cages_are_read_from_the_structure() {
        let mut p = start("tbpb_v1");
        assert_eq!(cages_per_cell(&p.phases[0], "cation").unwrap(), 2.0);
        assert!(cages_per_cell(&p.phases[0], "SC").unwrap_err().contains("no cage"));
        for a in &mut p.phases[0].atoms {
            a.occ *= 0.8;
        }
        assert!(cages_per_cell(&p.phases[0], "cation").unwrap_err().contains("not a whole number"));
    }

    /// The rows the golden generator gave GSAS-II, rebuilt from the cage groups.
    #[test]
    fn constraints_equal_the_golden_rows() {
        for case in CASES {
            let p = start(case);
            let rows = hydrate_constraints(&p).unwrap();
            assert_eq!(rows.len(), p.constraints.len(), "{case}");
            for (r, g) in rows.iter().zip(&p.constraints) {
                assert_eq!(r, g, "{case}");
            }
        }
    }

    /// θ uses the stored multiplicities: they must be the sites' orbit sizes.
    #[test]
    fn stored_multiplicities_are_the_orbit_sizes() {
        for case in CASES {
            for ph in &start(case).phases {
                let ops = crate::symmetry::space_group(&ph.space_group).unwrap().full_ops();
                for a in &ph.atoms {
                    assert_eq!(expand_site(&ops, a.xyz, 1e-3).len() as u32, a.mult, "{case} {} {}", ph.name, a.label);
                }
            }
        }
    }
}
