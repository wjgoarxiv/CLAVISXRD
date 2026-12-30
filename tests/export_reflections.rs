// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! Reflection tables, Bragg R factors and the powder CIF (`io::export`), on the synthetic sI
//! methane and two-phase cases of the golden data.

use std::path::PathBuf;

use clavisxrd::expdata;
use clavisxrd::io::export::{powder_cif, reflections, reflections_csv};
use clavisxrd::refine::forward::Forward;
use clavisxrd::refine::model::{Points, Project};

fn file(case: &str, name: &str) -> String {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/golden/refine").join(case);
    std::fs::read_to_string(dir.join(name)).unwrap()
}

/// The refined model of a case with its pattern inside the limits.
fn refined(case: &str) -> Project {
    let mut g: serde_json::Value = serde_json::from_str(&file(case, "final.json")).unwrap();
    g["name"] = g["case"].clone();
    let mut p = Project::from_json(&g.to_string()).unwrap();
    let d = expdata::parse(&file(case, "data.csv")).unwrap();
    p.histogram.data.points = Some(Points { two_theta: d.two_theta, intensity: d.intensity, sigma: d.sigma });
    p
}

/// The same project with its own calculated pattern as the observed one.
fn exact(p: &Project) -> Project {
    let pts = p.histogram.data.points.clone().unwrap();
    let [lo, hi] = p.histogram.limits;
    let x: Vec<f64> = pts.two_theta.iter().copied().filter(|v| (lo..=hi).contains(v)).collect();
    let y = Forward::new(p, x.clone()).unwrap().calc(p).unwrap().ycalc;
    let mut q = p.clone();
    q.histogram.data.points = Some(Points { sigma: Some(y.iter().map(|v| v.max(1.0).sqrt()).collect()), two_theta: x, intensity: y });
    q
}

#[test]
fn a_pattern_that_is_the_model_has_bragg_r_of_zero_and_a_wrong_model_does_not() {
    for case in ["syn_si_ch4", "syn_two_phase"] {
        let p = exact(&refined(case));
        let tables = reflections(&p).unwrap();
        assert_eq!(tables.len(), p.phases.len());
        for t in &tables {
            println!("{case} {}: RF {:?} RF2 {:?} over {} of {}", t.phase, t.rf, t.rf2, t.counted, t.reflections.len());
            assert!(t.counted > 10 && t.counted <= t.reflections.len());
            assert!(t.rf.unwrap() < 1e-6 && t.rf2.unwrap() < 1e-6, "{case} {}: {:?} {:?}", t.phase, t.rf, t.rf2);
            // Sorted by falling d, positions rising, every row a reflection inside the limits.
            assert!(t.reflections.windows(2).all(|w| w[0].d >= w[1].d - 1e-9 && w[0].position <= w[1].position + 1e-9));
            let [lo, hi] = p.histogram.limits;
            assert!(t.reflections.iter().all(|r| r.multiplicity >= 1.0 && r.f2_calc >= 0.0 && (lo - 0.5..hi + 0.5).contains(&r.position)));
        }
        // A model that is wrong in the guest occupancy no longer agrees with the same pattern.
        let mut wrong = p.clone();
        let host = wrong.phases[0].atoms.iter().position(|a| a.element.starts_with('O')).unwrap();
        wrong.phases[0].atoms[host].occ *= 0.6;
        let off = &reflections(&wrong).unwrap()[0];
        println!("{case}: with a host oxygen at 0.6 of its occupancy RF {:.2} RF2 {:.2}", off.rf.unwrap(), off.rf2.unwrap());
        assert!(off.rf.unwrap() > 1.0 && off.rf2.unwrap() > 1.0);
    }
}

#[test]
fn the_refined_synthetic_case_has_small_bragg_r_and_one_csv_line_per_reflection() {
    let p = refined("syn_si_ch4");
    let t = &reflections(&p).unwrap()[0];
    println!("syn_si_ch4 against its noisy pattern: RF {:.3} RF2 {:.3} over {}", t.rf.unwrap(), t.rf2.unwrap(), t.counted);
    // The pattern has counting noise (Rwp 5 %), and the weak reflections carry most of it.
    assert!(t.rf.unwrap() < 20.0 && t.rf2.unwrap() < 20.0 && t.rf.unwrap() > 0.1);
    let csv = reflections_csv(&p).unwrap();
    let mut lines = csv.lines();
    assert_eq!(lines.next().unwrap(), "phase,h,k,l,multiplicity,d,two_theta,f2_obs,f2_calc");
    assert_eq!(lines.count(), t.reflections.len());
}

#[test]
fn the_powder_cif_has_the_pattern_the_factors_and_a_block_per_phase() {
    let p = refined("syn_two_phase");
    let text = powder_cif(&p).unwrap();
    let blocks: Vec<&str> = text.lines().filter(|l| l.starts_with("data_")).collect();
    assert_eq!(blocks.len(), 1 + p.phases.len(), "{blocks:?}");
    let value = |key: &str| -> f64 { text.lines().find_map(|l| l.strip_prefix(key)).unwrap_or_else(|| panic!("no {key}")).trim().parse().unwrap() };
    let (rwp, rp, rexp, gof) = (value("_pd_proc_ls_prof_wR_factor "), value("_pd_proc_ls_prof_R_factor "), value("_pd_proc_ls_prof_wR_expected "), value("_refine_ls_goodness_of_fit_all "));
    println!("Rwp {rwp} Rp {rp} Rexp {rexp} GOF {gof}");
    let golden: serde_json::Value = serde_json::from_str(&file("syn_two_phase", "final.json")).unwrap();
    assert!((100.0 * rwp - golden["Rwp"].as_f64().unwrap()).abs() < 0.3, "Rwp as a fraction, near GSAS-II's");
    assert!(rp > 0.0 && rp < rwp * 1.5 && (rwp / rexp - gof).abs() < 0.02 * gof);
    let n = value("_pd_meas_number_of_points ") as usize;
    let at = text.find("_pd_proc_ls_weight\n").unwrap() + "_pd_proc_ls_weight\n".len();
    let rows = text[at..].lines().take_while(|l| !l.is_empty() && !l.starts_with("data_")).count();
    assert_eq!(rows, n);
    for key in ["_diffrn_radiation_wavelength", "_pd_phase_mass_%", "_refine_ls_R_F_factor", "_refine_ls_R_Fsqd_factor", "_refln_F_squared_meas", "_atom_site_label", "_cell_length_a", "_pd_block_diffractogram_id"] {
        assert!(text.contains(key), "{key}");
    }
    assert_eq!(text.matches("_pd_phase_mass_%").count(), p.phases.len());
    let mass: f64 = text.lines().filter_map(|l| l.strip_prefix("_pd_phase_mass_% ")).map(|v| v.parse::<f64>().unwrap()).sum();
    assert!((mass - 100.0).abs() < 0.01);
    // Every phase block reads back as a structure with the cell of the project.
    for (k, ph) in p.phases.iter().enumerate() {
        let start = text.match_indices("\ndata_").nth(k).unwrap().0 + 1;
        let end = text[start + 5..].find("\ndata_").map_or(text.len(), |e| start + 5 + e);
        let s = clavisxrd::cif::parse_cif(&text[start..end]).unwrap();
        let volume = ph.structure().unwrap().cell.volume();
        assert!((s.cell.volume() - volume).abs() < 1e-3 * volume, "{}", ph.name);
    }
}
