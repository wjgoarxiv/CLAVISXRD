// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! The three ways an MD Uiso enters a fit, seen from a refinement stage of the checked routines
//! on the simulated sI methane pattern: held values are not refined, start values are, and a
//! window lets the fit move only inside it.

mod common;

use clavisxrd::expdata;
use clavisxrd::md_thermal::apply::{apply_md_uiso, apply_md_uiso_with, release_md_uiso, ApplyOptions, Mode, Width};
use clavisxrd::md_thermal::uiso::{Row, Table};
use clavisxrd::refine::engine::{Engine, Outcome};
use clavisxrd::refine::lsq::Observed;
use clavisxrd::refine::model::Project;
use clavisxrd::refine::recipe::{hydrate_default, run, Progress};
use clavisxrd::symmetry::space_group;

/// The model the default recipe ends at, so that the guest Uiso stage has one thing to do.
fn load() -> (Project, Observed) {
    let file = |name: &str| std::fs::read_to_string(common::root().join("fixtures/golden/refine/syn_si_ch4").join(name)).unwrap();
    let mut p = Project::from_json(&file("start.json")).unwrap();
    let d = expdata::parse(&file("data.csv")).unwrap();
    let sigma = d.sigma.expect("sigma column");
    let obs = Observed::from_sigma(d.two_theta, d.intensity, &sigma);
    run(&mut p, &obs, &hydrate_default(), &mut |_| true).unwrap();
    (p, obs)
}

/// An MD table for the two methane carbons.
fn table(p: &Project, small: f64, large: f64) -> Table {
    let row = |site: &str, cage: &str, uiso: f64| Row {
        site: site.into(),
        cage: cage.into(),
        residue: "CH4".into(),
        element: "C".into(),
        uiso,
        uij: [uiso, uiso, uiso, 0.0, 0.0, 0.0],
        biso: 0.0,
        n: 1,
        molecules: 1,
        replicates: vec![Some(uiso)],
        mapped: true,
    };
    Table {
        space_group: space_group(&p.phases[0].space_group).unwrap().symbol.into(),
        cell: p.phases[0].cell,
        md_cell: p.phases[0].cell,
        rows: vec![row("SMC", "SC", small), row("LMC", "LC", large)],
        frames: vec![1],
        site_moves: vec![0],
        cage_changes: vec![0],
        warnings: vec![],
        notes: vec![],
    }
}

fn uiso(p: &Project, label: &str) -> f64 {
    p.phases[0].atoms.iter().find(|a| a.label == label).unwrap().uiso.unwrap()
}

/// The scales, then the guest Uiso stage: its outcome, the project after it and the held codes.
fn guest_uiso_stage(p: &Project, obs: &Observed) -> (Outcome, Project, Vec<String>) {
    let mut quiet = |_: &Progress| true;
    let mut e = Engine::new(p, obs, 30, &mut quiet);
    e.rietveld_stage("scales", &[]).unwrap();
    let out = e.rietveld_stage("guest_U", &["guest_uiso@0".to_string()]).unwrap();
    (out, e.project.clone(), e.held.iter().map(|h| format!("{} [{}] {}", h.stage, h.code, h.reason)).collect())
}

#[test]
fn hold_start_and_limit_act_on_a_refinement_stage() {
    let (base, obs) = load();
    let (small, large) = (uiso(&base, "SMC"), uiso(&base, "LMC"));
    println!("fitted guest Uiso {small:.4} / {large:.4}");
    assert!(small > 0.005 && large > 0.005);
    // An MD table half as large again as what the pattern asks for, so that a refinement moves.
    let (md_small, md_large) = (1.5 * small, 1.5 * large);
    let t = table(&base, md_small, md_large);
    let back = |p: &Project| (uiso(p, "SMC") - small).abs() < 2e-3 && (uiso(p, "LMC") - large).abs() < 2e-3;

    let mut started = base.clone();
    let applied = apply_md_uiso_with(&mut started, &t, &ApplyOptions { mode: Mode::Start, width: None }).unwrap();
    assert_eq!(applied.mode, Mode::Start);
    assert!(uiso(&started, "SMC") == md_small && (uiso(&started, "LMH1") - 1.5 * md_large).abs() < 1e-12);
    let (out, fitted, held) = guest_uiso_stage(&started, &obs);
    println!("start: accepted {}, Uiso {:.4} / {:.4}; held {held:?}", out.accepted, uiso(&fitted, "SMC"), uiso(&fitted, "LMC"));
    assert!(out.accepted && held.is_empty(), "{held:?}");
    assert!(back(&fitted), "the start values were refined back to the fit");
    assert!((uiso(&fitted, "LMH1") - 1.5 * uiso(&fitted, "LMC")).abs() < 1e-9, "the hydrogens followed their carbon");

    // Held, the stage refines its scale only: the values stay those of the table.
    let mut fixed = base.clone();
    let hold = apply_md_uiso(&mut fixed, &t).unwrap();
    let (_, fitted, _) = guest_uiso_stage(&fixed, &obs);
    assert!(uiso(&fitted, "SMC") == md_small && uiso(&fitted, "LMC") == md_large && uiso(&fitted, "LMH1") == uiso(&fixed, "LMH1"));
    // Released, it refines as from the start mode.
    let mut freed = fixed.clone();
    release_md_uiso(&mut freed, &hold, false).unwrap();
    let (out, fitted, held) = guest_uiso_stage(&freed, &obs);
    assert!(out.accepted && held.is_empty() && back(&fitted), "{held:?}");

    // A window of ± 5 % around values the pattern does not want: the gate refuses the fit by the
    // parameter's own limit, and the values stay inside the window.
    let mut narrow = base.clone();
    let done = apply_md_uiso_with(&mut narrow, &t, &ApplyOptions { mode: Mode::Limit, width: Some(Width::Relative(0.05)) }).unwrap();
    let (out, fitted, held) = guest_uiso_stage(&narrow, &obs);
    println!("limit ± 5 %: accepted {}, Uiso {:.4} / {:.4}; held {held:?}", out.accepted, uiso(&fitted, "SMC"), uiso(&fitted, "LMC"));
    assert!(!out.strict && held.iter().any(|h| h.contains("[limit_min]")), "{held:?}");
    for v in done.values.iter().filter(|v| !v.follower) {
        let (l, u) = (v.limit.unwrap(), uiso(&fitted, &v.label));
        assert!(l.min.unwrap() <= u && u <= l.max.unwrap(), "{} {u} outside {l:?}", v.label);
    }
    // A window wide enough for the answer lets the fit reach it.
    let mut wide = base.clone();
    apply_md_uiso_with(&mut wide, &t, &ApplyOptions { mode: Mode::Limit, width: Some(Width::Relative(0.6)) }).unwrap();
    let (out, fitted, held) = guest_uiso_stage(&wide, &obs);
    println!("limit ± 60 %: accepted {}, Uiso {:.4} / {:.4}; held {held:?}", out.accepted, uiso(&fitted, "SMC"), uiso(&fitted, "LMC"));
    assert!(out.accepted && held.is_empty() && back(&fitted), "{held:?}");
    // The window released, the narrow start refines like the free one.
    release_md_uiso(&mut narrow, &done, false).unwrap();
    assert!(narrow.limits.params.is_empty());
    let (out, fitted, _) = guest_uiso_stage(&narrow, &obs);
    assert!(out.accepted && back(&fitted));
}
