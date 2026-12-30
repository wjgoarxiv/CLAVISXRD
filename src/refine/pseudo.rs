// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! Swap full-atom guests and water for ACELAB pseudo atoms and compare both models on one pattern.

use serde::Serialize;

use crate::refine::cages::{check_groups, guests, host, hydrate_constraints, is_h, is_o};
use crate::refine::lsq::Observed;
use crate::refine::model::{Constraint, Phase, Project};
use crate::refine::params::ParamId;
use crate::refine::recipe::{run, Progress, Recipe, Run};
use crate::scatter::PSEUDO_S_MAX;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Which {
    Guests,
    Water,
    Both,
}

/// Longest X–H bond, Å.
const BOND_H: f64 = 1.25;
/// Largest electron count a swap may add or lose per molecule.
const ELECTRONS: f64 = 0.1;

/// The pseudo atom of a heavy atom with `n` hydrogens; an atom without H stays as it is.
fn united(element: &str, n: usize) -> Result<Option<&'static str>, String> {
    Ok(Some(match (element, n) {
        (_, 0) => return Ok(None),
        ("C", 1) => "Xa",
        ("C", 2) => "Xb",
        ("C", 3) => "Xc",
        ("C", 4) => "Me",
        ("O", 1) => "Gb",
        ("O", 2) => "Wa",
        _ => return Err(format!("no pseudo atom for {element}H{n}")),
    }))
}

/// Distance in Å between two fractional positions, nearest lattice image.
fn distance(ph: &Phase, a: [f64; 3], b: [f64; 3]) -> Result<f64, String> {
    let v = ph.structure()?.cell.vectors();
    let d: Vec<f64> = (0..3).map(|k| a[k] - b[k] - (a[k] - b[k]).round()).collect();
    Ok((0..3).map(|c| (0..3).map(|k| d[k] * v[k][c]).sum::<f64>().powi(2)).sum::<f64>().sqrt())
}

/// New element of kept atoms and the atoms that go, for the guest molecules of phase `p`.
fn swap_guests(project: &Project, p: usize, change: &mut Vec<(usize, &'static str)>, gone: &mut Vec<usize>) -> Result<(), String> {
    let ph = &project.phases[p];
    for g in project.cages.iter().filter(|g| g.phase == ph.name) {
        let at = |m: String| format!("cage {}/{}: {m}", g.phase, g.cage);
        let idx: Vec<usize> = guests(project, p)?.into_iter().filter(|&i| g.atoms.contains(&ph.atoms[i].label)).collect();
        let (h, heavy): (Vec<usize>, Vec<usize>) = idx.into_iter().partition(|&i| is_h(&ph.atoms[i].element));
        let mut bonded = vec![0; heavy.len()];
        for &i in &h {
            let a = &ph.atoms[i];
            let mut best = (f64::INFINITY, 0);
            for (k, &j) in heavy.iter().enumerate() {
                let d = distance(ph, a.xyz, ph.atoms[j].xyz)?;
                if d < best.0 {
                    best = (d, k);
                }
            }
            if best.0 > BOND_H {
                return Err(at(format!("{} is bonded to no heavy atom (nearest {:.2} Å)", a.label, best.0)));
            }
            let (n, m) = (a.mult as f64 * a.occ, ph.atoms[heavy[best.1]].mult as f64 * ph.atoms[heavy[best.1]].occ);
            if (n - m).abs() > 1e-6 * m.abs().max(1e-2) {
                return Err(at(format!("{} has {n} atoms per cell, {} has {m}; the molecule is not whole", a.label, ph.atoms[heavy[best.1]].label)));
            }
            bonded[best.1] += 1;
        }
        if h.is_empty() {
            let formula: Vec<&str> = heavy.iter().map(|&i| ph.atoms[i].element.as_str()).collect();
            return Err(at(format!("no pseudo atom for a guest without hydrogen ({})", formula.join(" "))));
        }
        for (&j, &n) in heavy.iter().zip(&bonded) {
            if let Some(el) = united(&ph.atoms[j].element, n).map_err(at)? {
                change.push((j, el));
            }
        }
        gone.extend(h);
    }
    Ok(())
}

/// Every water O of phase `p` becomes `Wa` and the host H go, when the cell holds two H per O.
fn swap_water(project: &Project, p: usize, change: &mut Vec<(usize, &'static str)>, gone: &mut Vec<usize>) -> Result<(), String> {
    let ph = &project.phases[p];
    let (o, h) = host(project, p)?;
    let o: Vec<usize> = o.into_iter().filter(|&i| is_o(&ph.atoms[i].element)).collect();
    if o.is_empty() {
        return Ok(());
    }
    let sum = |v: &[usize]| v.iter().map(|&i| ph.atoms[i].mult as f64 * ph.atoms[i].occ).sum::<f64>();
    let per_o = sum(&h) / sum(&o);
    if per_o.is_nan() || (per_o - 2.0).abs() > ELECTRONS {
        return Err(format!("phase {}: {per_o:.3} H per water O, not 2", ph.name));
    }
    change.extend(o.into_iter().map(|i| (i, "Wa")));
    gone.extend(h);
    Ok(())
}

/// `id` after the atoms `gone` of phase `p` were removed; None when its atom went.
fn renumber(id: ParamId, p: usize, gone: &[usize]) -> Option<ParamId> {
    let new = |a: usize| (!gone.contains(&a)).then(|| a - gone.iter().filter(|&&g| g < a).count());
    Some(match id {
        ParamId::Pos(q, a, k) if q == p => ParamId::Pos(q, new(a)?, k),
        ParamId::Frac(q, a) if q == p => ParamId::Frac(q, new(a)?),
        ParamId::Uiso(q, a) if q == p => ParamId::Uiso(q, new(a)?),
        ParamId::Uij(q, a, k) if q == p => ParamId::Uij(q, new(a)?, k),
        other => other,
    })
}

/// The project with guests and/or water as pseudo atoms: each heavy atom and its H become one
/// scatterer at the heavy atom's site, with its occupancy and displacement. The hydrate equations
/// are made anew; other constraints keep, and one that names a removed atom is an error.
pub fn to_pseudo(project: &Project, which: Which) -> Result<Project, String> {
    check_groups(project)?;
    let h = &project.histogram;
    let s_max = 1.0 / (2.0 * h.d_min());
    let mut out = project.clone();
    if s_max > PSEUDO_S_MAX {
        out.warnings.push(format!("pseudo atoms are valid up to sin θ/λ = {PSEUDO_S_MAX:.2} Å⁻¹; this pattern reaches {s_max:.2}"));
    }
    let hydrate = hydrate_constraints(project)?;
    let (made, mut own): (Vec<Constraint>, Vec<Constraint>) = project.constraints.iter().cloned().partition(|c| hydrate.contains(c));
    let mut swapped = false;
    for (p, ph) in project.phases.iter().enumerate() {
        let (mut change, mut gone) = (Vec::new(), Vec::new());
        if which != Which::Water {
            swap_guests(project, p, &mut change, &mut gone)?;
        }
        if which != Which::Guests {
            swap_water(project, p, &mut change, &mut gone)?;
        }
        if change.is_empty() {
            continue;
        }
        if !ph.bodies.is_empty() {
            return Err(format!("phase {}: pseudo atoms cannot replace atoms of rigid bodies", ph.name));
        }
        swapped = true;
        for c in &mut own {
            for v in &mut c.vars {
                let id = ParamId::parse(v)?;
                *v = renumber(id, p, &gone).ok_or_else(|| format!("constraint on {v}: its atom becomes part of a pseudo atom"))?.name();
            }
        }
        let lost: Vec<&str> = gone.iter().map(|&i| ph.atoms[i].label.as_str()).collect();
        for g in out.cages.iter_mut().filter(|g| g.phase == ph.name) {
            g.atoms.retain(|l| !lost.contains(&l.as_str()));
        }
        for &(i, el) in &change {
            out.phases[p].atoms[i].element = el.into();
        }
        let mut i = 0;
        out.phases[p].atoms.retain(|_| {
            i += 1;
            !gone.contains(&(i - 1))
        });
    }
    if !swapped {
        return Err("nothing to swap for pseudo atoms".into());
    }
    out.constraints = own;
    if !made.is_empty() {
        out.constraints.extend(hydrate_constraints(&out)?);
    }
    Ok(out)
}

#[derive(Debug, Clone, Serialize)]
pub struct ThetaRow {
    pub phase: String,
    pub cage: String,
    pub full: f64,
    pub full_sigma: Option<f64>,
    pub pseudo: f64,
    pub pseudo_sigma: Option<f64>,
}

pub struct Comparison {
    pub full: Run,
    pub pseudo: Run,
    /// Rwp of the pseudo-atom model minus the full model, percentage points.
    pub delta_rwp: f64,
    pub theta: Vec<ThetaRow>,
}

/// Run `recipe` on the project and on its pseudo-atom form, both from the given start.
pub fn compare(
    project: &Project,
    obs: &Observed,
    recipe: &Recipe,
    which: Which,
    progress: &mut dyn FnMut(&Progress) -> bool,
) -> Result<Comparison, String> {
    let (mut a, mut b) = (project.clone(), to_pseudo(project, which)?);
    let full = run(&mut a, obs, recipe, progress)?;
    let pseudo = run(&mut b, obs, recipe, progress)?;
    let theta = full
        .occupancy
        .cages
        .iter()
        .zip(&pseudo.occupancy.cages)
        .map(|(f, s)| ThetaRow {
            phase: f.phase.clone(),
            cage: f.cage.clone(),
            full: f.theta,
            full_sigma: f.sigma,
            pseudo: s.theta,
            pseudo_sigma: s.sigma,
        })
        .collect();
    Ok(Comparison { delta_rwp: pseudo.fit.rwp - full.fit.rwp, full, pseudo, theta })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::refine::recipe::hydrate_default;
    use crate::scatter::Species;

    fn path(case: &str, name: &str) -> std::path::PathBuf {
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/golden/refine").join(case).join(name)
    }

    fn start(case: &str) -> Project {
        Project::from_json(&std::fs::read_to_string(path(case, "start.json")).unwrap()).unwrap()
    }

    /// The fitted points of a case, weighted as its golden; None when its file is absent.
    fn observed(case: &str) -> Option<Observed> {
        let p = start(case).histogram;
        let d: serde_json::Value = serde_json::to_value(&p.data).unwrap();
        let rel = d["path"].as_str().unwrap().to_string();
        let Ok(text) = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(&rel)) else {
            println!("skipped: {rel} not present");
            return None;
        };
        let (mut x, mut y, mut s) = (Vec::new(), Vec::new(), Vec::new());
        for line in text.lines() {
            let v: Vec<f64> = line.split([',', ' ', '\t']).filter_map(|t| t.parse().ok()).collect();
            if v.len() < 2 || v[0] < d["two_theta"][0].as_f64().unwrap() || v[0] > d["two_theta"][1].as_f64().unwrap() {
                continue;
            }
            x.push(v[0]);
            y.push(v[1]);
            s.push(if d["weight_mode"] == "poisson" { v[1].max(1.0).sqrt() } else { v[2] });
        }
        Some(Observed::from_sigma(x, y, &s))
    }

    /// Electrons of the phase's cell at s = 0.
    fn electrons(ph: &Phase) -> f64 {
        ph.atoms.iter().map(|a| Species::resolve(&a.element).unwrap().0.f0(0.0) * a.mult as f64 * a.occ).sum()
    }

    #[test]
    fn swap_keeps_the_electrons_and_the_occupancies() {
        for case in ["syn_si_ch4", "syn_two_phase", "ra01_ch4", "ra02_thf", "tbpb_v1"] {
            let full = start(case);
            for which in [Which::Guests, Which::Water, Which::Both] {
                if case == "tbpb_v1" && which != Which::Guests {
                    let e = to_pseudo(&full, which).unwrap_err();
                    assert!(e.contains("1.750 H per water O"), "its start model misses water H: {e}");
                    continue;
                }
                let p = to_pseudo(&full, which).unwrap_or_else(|e| panic!("{case} {which:?}: {e}"));
                let (a, b) = (crate::refine::cages::occupancy(&full, None).unwrap(), crate::refine::cages::occupancy(&p, None).unwrap());
                for (x, y) in a.cages.iter().zip(&b.cages) {
                    assert!((x.theta - y.theta).abs() < 1e-12, "{case} {}: {} vs {}", x.cage, x.theta, y.theta);
                }
                for (x, y) in a.hydration.iter().zip(&b.hydration) {
                    assert!((x.number - y.number).abs() < 1e-12);
                }
                for (i, (f, s)) in full.phases.iter().zip(&p.phases).enumerate() {
                    let (o, _) = host(&full, i).unwrap();
                    let water: f64 = o.iter().map(|&k| f.atoms[k].mult as f64 * f.atoms[k].occ).sum();
                    let molecules = match which {
                        Which::Water => water,
                        Which::Guests => a.cages.iter().filter(|c| c.phase == f.name).map(|c| c.population).sum(),
                        Which::Both => water + a.cages.iter().filter(|c| c.phase == f.name).map(|c| c.population).sum::<f64>(),
                    };
                    let per = (electrons(s) - electrons(f)) / f64::max(molecules, 1e-12);
                    println!("{case} {which:?} {}: {} -> {} atoms, {per:+.4} e per molecule", f.name, f.atoms.len(), s.atoms.len());
                    assert!(per.abs() < 0.1 || molecules == 0.0, "{case} {which:?} {}: {per}", f.name);
                }
                assert_eq!(p.constraints, {
                    let mut q = p.clone();
                    q.constraints.clear();
                    hydrate_constraints(&q).unwrap()
                });
            }
        }
    }

    #[test]
    fn swap_rules() {
        let p = start("syn_si_ch4");
        let q = to_pseudo(&p, Which::Both).unwrap();
        let els: Vec<(&str, &str)> = q.phases[0].atoms.iter().map(|a| (a.label.as_str(), a.element.as_str())).collect();
        assert_eq!(els, [("O1", "Wa"), ("O4", "Wa"), ("O8", "Wa"), ("SMC", "Me"), ("LMC", "Me")]);
        assert_eq!(q.phases[0].atoms[3].uiso, p.phases[0].atoms[9].uiso);
        let thf = to_pseudo(&start("ra02_thf"), Which::Guests).unwrap();
        let n = |el: &str| thf.phases[0].atoms.iter().filter(|a| a.element == el).count();
        assert_eq!((n("Xb"), n("C")), (4, 0), "four CH2; the ether O stays");
        assert!(thf.phases[0].atoms.iter().any(|a| a.label == "RbO11" && a.element == "O"));
    }

    #[test]
    fn swap_errors() {
        let e = to_pseudo(&start("ra05_xe_nh_sh"), Which::Guests).unwrap_err();
        assert!(e.contains("SC") && e.contains("Xe"), "{e}");
        let mut p = start("syn_si_ch4");
        for a in p.phases[0].atoms.iter_mut().filter(|a| a.label == "SMC") {
            a.element = "N".into();
        }
        let e = to_pseudo(&p, Which::Guests).unwrap_err();
        assert!(e.contains("NH4"), "{e}");
        let mut p = start("syn_si_ch4");
        p.phases[0].atoms.iter_mut().find(|a| a.label == "H81").unwrap().occ = 0.0;
        assert!(to_pseudo(&p, Which::Water).unwrap_err().contains("H per water O"));
        let mut p = start("syn_si_ch4");
        p.constraints.push(Constraint { kind: "hold".into(), vars: vec!["0::AUiso:10".into()], mults: vec![1.0], total: None });
        assert!(to_pseudo(&p, Which::Guests).unwrap_err().contains("0::AUiso:10"));
    }

    #[test]
    fn own_constraints_follow_their_atoms() {
        let mut p = start("syn_si_ch4");
        let lmc = p.phases[0].atoms.iter().position(|a| a.label == "LMC").unwrap();
        p.constraints.push(Constraint { kind: "hold".into(), vars: vec![format!("0::AUiso:{lmc}")], mults: vec![1.0], total: None });
        let q = to_pseudo(&p, Which::Both).unwrap();
        assert_eq!(q.phases[0].atoms[4].label, "LMC");
        assert_eq!(q.constraints[0].vars, ["0::AUiso:4"]);
    }

    fn show(case: &str) -> Option<Comparison> {
        let obs = observed(case)?;
        let c = compare(&start(case), &obs, &hydrate_default(), Which::Both, &mut |_| true).unwrap();
        println!("{case}: Rwp full {:.4} pseudo {:.4} Δ {:+.4} pp, converged {} {}", c.full.fit.rwp, c.pseudo.fit.rwp, c.delta_rwp, c.full.converged, c.pseudo.converged);
        for r in &c.theta {
            println!("  θ {} full {:.4} ± {:.4}  pseudo {:.4} ± {:.4}  Δ {:+.4}", r.cage, r.full, r.full_sigma.unwrap(), r.pseudo, r.pseudo_sigma.unwrap(), r.pseudo - r.full);
        }
        assert!(c.full.converged && c.pseudo.converged);
        Some(c)
    }

    #[test]
    fn synthetic_models_agree_on_theta() {
        for r in show("syn_si_ch4").unwrap().theta {
            assert!((r.pseudo - r.full).abs() < 0.05, "{}: {} vs {}", r.cage, r.pseudo, r.full);
        }
    }

    #[test]
    fn real_data_comparison() {
        show("ra01_ch4");
    }
}
