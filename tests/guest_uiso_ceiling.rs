// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! A guest whose true displacement is above the guest Uiso limit: xenon in both cages of sI with
//! θ 0.85 / 0.95 and Uiso 0.06 / 0.30 Å², simulated with seeded noise. With the lab's limit of
//! 0.2 Å² the structure routine cannot take the large-cage Uiso and its occupancies are off; the
//! result has to say so. With the limit raised in the project the occupancies come back.

mod common;

use clavisxrd::refine::builder::{build, BuildRequest, GuestRequest};
use clavisxrd::refine::forward::Forward;
use clavisxrd::refine::lsq::Observed;
use clavisxrd::refine::model::Project;
use clavisxrd::refine::recipe::Run;
use clavisxrd::refine::routines::{run_routine, Checked, Options, Purpose, Status};

const TRUTH: [(&str, f64, f64); 2] = [("SC", 0.85, 0.06), ("LC", 0.95, 0.30)];

/// The start model (Uiso 0.03 in both cages) and the pattern of the truth.
fn xenon() -> (Project, Observed) {
    let text = std::fs::read_to_string(common::root().join("fixtures/golden/refine/syn_si_ch4/start.json")).unwrap();
    let mut p = Project::from_json(&text).unwrap();
    (p.phases, p.cages, p.constraints) = (Vec::new(), Vec::new(), Vec::new());
    let guests = TRUTH.iter().map(|&(cage, theta, _)| GuestRequest { molecule: "Xe".into(), cage: cage.into(), theta, pose: None, full: false }).collect();
    build(&mut p, &BuildRequest { framework: "sI".into(), guests, ..Default::default() }, &[]).unwrap();
    p.histogram.scale = 2000.0;
    let mut truth = p.clone();
    for (cage, _, u) in TRUTH {
        truth.phases[0].atoms.iter_mut().find(|a| a.label == format!("Xe_{cage}")).unwrap().uiso = Some(u);
    }
    let x: Vec<f64> = (0..3251).map(|i| 5.0 + 0.02 * i as f64).collect();
    let y = Forward::new(&truth, x.clone()).unwrap().calc(&truth).unwrap().ycalc;
    // Counting noise from a fixed linear congruential stream (Box–Muller).
    let mut s: u64 = 12345;
    let mut gauss = || {
        let mut u = [0.0f64; 2];
        for v in &mut u {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            *v = ((s >> 11) as f64 + 1.0) / (1u64 << 53) as f64;
        }
        (-2.0 * u[0].ln()).sqrt() * (2.0 * std::f64::consts::PI * u[1]).cos()
    };
    let sigma: Vec<f64> = y.iter().map(|v| v.max(1.0).sqrt()).collect();
    let noisy: Vec<f64> = y.iter().zip(&sigma).map(|(v, s)| v + s * gauss()).collect();
    (p, Observed::from_sigma(x, noisy, &sigma))
}

fn structure(p: &mut Project, obs: &Observed) -> (Run, Checked) {
    let out = run_routine(p, obs, Purpose::Structure, &Options::default(), &mut |_| true).unwrap();
    println!("Rwp {:.3}, status {:?}, loops {} ({})", out.0.fit.rwp, out.1.status, out.1.loops, out.1.loop_end);
    for c in &out.0.occupancy.cages {
        println!("  θ {} = {:.4} ± {:?}", c.cage, c.theta, c.sigma);
    }
    for a in p.phases[0].atoms.iter().filter(|a| a.label.starts_with("Xe")) {
        println!("  Uiso {} = {:?}", a.label, a.uiso);
    }
    for h in &out.1.held {
        println!("  held {} [{}]: {}", h.stage, h.code, h.reason);
    }
    for w in &out.1.warnings {
        println!("  warning: {w}");
    }
    for n in &out.1.notes {
        println!("  note: {n}");
    }
    out
}

fn theta(run: &Run, cage: &str) -> f64 {
    run.occupancy.cages.iter().find(|c| c.cage == cage).unwrap().theta
}

#[test]
fn a_uiso_held_by_the_limit_marks_the_occupancy_as_unreliable() {
    let (start, obs) = xenon();
    assert_eq!(start.limits.guest_uiso.max, Some(0.2), "the lab's limit is the default");
    let mut p = start.clone();
    let (run, checked) = structure(&mut p, &obs);
    let limited: Vec<&String> = checked.warnings.iter().filter(|w| w.contains("unreliable")).collect();
    assert!(!limited.is_empty(), "{:?}", checked.warnings);
    // The cage whose Uiso the limit kept out is named with the limit.
    let large = limited.iter().find(|w| w.contains("sI/LC")).unwrap_or_else(|| panic!("{limited:?}"));
    assert!(large.contains("cage occupancy") && large.contains("Xe_LC") && large.contains("limit of 0.2 Å²") && large.contains("limits.guest_uiso.max"), "{large}");
    assert_eq!(checked.status, Status::NeedsReview);
    let u = p.phases[0].atoms.iter().find(|a| a.label == "Xe_LC").unwrap().uiso.unwrap();
    assert!(u <= 0.2, "nothing above the limit was accepted: {u}");
    // What the warning is about: at least one occupancy is off by many of its σ.
    let off = TRUTH.iter().map(|&(cage, truth, _)| (theta(&run, cage) - truth).abs()).fold(0.0, f64::max);
    println!("largest occupancy error with the limit: {off:.3}");
    assert!(off > 0.03, "{off}");
    // The small cage's Uiso is tied to the large one's or biased by it: it is named as well.
    if checked.notes.iter().any(|n| n.contains("guest Uiso tied across the cages")) {
        assert!(limited.iter().any(|w| w.contains("sI/SC")), "{limited:?}");
    }
}

#[test]
fn the_limit_raised_in_the_project_recovers_the_occupancies() {
    let (start, obs) = xenon();
    // The limit is a value of the project: through its JSON, as a caller sets it.
    let mut json: serde_json::Value = serde_json::from_str(&clavisxrd::io::export::to_json(&start).unwrap()).unwrap();
    json["limits"] = serde_json::json!({ "guest_uiso": { "min": 0.0, "max": 1.0 } });
    let mut p = Project::from_json(&json.to_string()).unwrap();
    assert_eq!((p.limits.guest_uiso.max, p.limits.host_o_uiso.max), (Some(1.0), Some(1.0)));
    let (run, checked) = structure(&mut p, &obs);
    for (cage, truth, u_truth) in TRUTH {
        let row = run.occupancy.cages.iter().find(|c| c.cage == cage).unwrap();
        assert!((row.theta - truth).abs() < 0.01, "θ {cage}: {} vs {truth}", row.theta);
        let u = p.phases[0].atoms.iter().find(|a| a.label == format!("Xe_{cage}")).unwrap().uiso.unwrap();
        assert!((u - u_truth).abs() < 0.01, "Uiso {cage}: {u} vs {u_truth}");
    }
    assert!(!checked.warnings.iter().any(|w| w.contains("unreliable")), "{:?}", checked.warnings);
    assert!(!checked.held.iter().any(|h| h.code == "guest_uiso_max"), "{:?}", checked.held);
}
