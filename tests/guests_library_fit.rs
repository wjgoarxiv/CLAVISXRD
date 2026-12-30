// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! A fit with every built-in molecule: the hydrate from the builder, its pattern from the forward
//! model with counting noise, and the checked `structure` routine from a displaced occupancy.
//! This tests that the engine handles each molecule as a rigid guest; the pattern is the engine's
//! own, so it says nothing about the real hydrate, and the framework a molecule is tested in is a
//! choice of this test, not a statement about where the molecule belongs.
//!
//! Per molecule: the framework is the first of sI, sII, sH in whose large cage the builder can
//! place it, at θ = 0.9; in sII and sH methane fills the other cages at θ = 0.8. The builder puts
//! the molecule on the cage centre as it is and, when an atom then lies nearer to a host oxygen
//! than the contact limit, in the first of its 200 seeded orientations that keeps the limit. The
//! reference cell of the framework is used; a molecule that keeps clear in none of the three is put
//! into sH in the orientation nearest to fitting, and the table says that it touches the host.
//! Pattern: Cu Kα1, the profile of `fixtures/golden/guests/a_truth.json`, 5 to 70° in steps of
//! 0.02° (3251 points), counting noise from a seed that is 20261230 mixed with the molecule's
//! name, so that every molecule has its own noise whatever the order of the list. Start: θ = 0.6
//! in the large cage, 0.5 for methane, the pose of the truth.
//!
//! What passes: the routine ends without an error, θ of the large-cage guest is within 0.05 and
//! within 5 σ of 0.9, and Rwp is at most 1.10 times the R expected from the noise.

mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use clavisxrd::refine::builder::{build, BuildRequest, GuestRequest};
use clavisxrd::refine::guests::{guest_contact, library_info, pose_of, LibraryEntry, Pose};
use clavisxrd::refine::model::Project;
use clavisxrd::refine::routines::{run_routine, Options, Purpose};

const THETA: f64 = 0.9;
const THETA_START: f64 = 0.6;
const HELP: &str = "CH4";
const HELP_THETA: f64 = 0.8;
const HELP_START: f64 = 0.5;
const STEP: f64 = 0.02;
const SEED: u64 = 20261230;
/// θ of the large-cage guest has to come back within this of 0.9, and within 5 σ.
const TOLERANCE: f64 = 0.05;
/// Rwp may be this many times the expected R of the noise.
const RWP_FACTOR: f64 = 1.10;

/// Molecules whose fit does not pass, with the reason the exhaustive run gave. They are run and
/// printed like the others and not asserted. A name that is not in the list any more is ignored.
const NOT_PASSING: [(&str, &str); 0] = [];

/// The seed of a molecule's noise: FNV-1a of its name over the common seed.
fn seed_of(name: &str) -> u64 {
    name.bytes().fold(SEED ^ 0xcbf29ce484222325, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3))
}

struct Outcome {
    name: String,
    framework: &'static str,
    atoms: usize,
    help: bool,
    /// How the builder placed the molecule.
    placed: String,
    theta: f64,
    sigma: Option<f64>,
    rwp: f64,
    expected: f64,
    seconds: f64,
    status: String,
    held: Vec<String>,
    /// Why the molecule does not pass; empty when it does.
    failure: String,
}

fn request(e: &LibraryEntry, framework: &str, help: bool, cell: Option<[f64; 6]>) -> BuildRequest {
    let guest = |m: &str, cage: &str, theta: f64| GuestRequest { molecule: m.into(), cage: cage.into(), theta, pose: None, full: false };
    let mut guests = vec![guest(&e.name, "LC", THETA)];
    if help {
        let others: &[&str] = if framework == "sH" { &["SC", "MC"] } else { &["SC"] };
        guests.extend(others.iter().map(|c| guest(HELP, c, HELP_THETA)));
    }
    BuildRequest { framework: framework.into(), cell, guests, ..BuildRequest::default() }
}

/// The first of sI, sII and sH in whose large cage the builder places the molecule clear of the
/// host, in the reference cell; `None` when it touches the host in all of them.
fn framework_of(e: &LibraryEntry) -> Option<&'static str> {
    ["sI", "sII", "sH"].into_iter().find(|f| {
        let mut p = common::guest_shell();
        build(&mut p, &request(e, f, *f != "sI", None), &[]).is_ok() && guest_contact(&p, f, &e.name, "LC") == Ok(None)
    })
}

fn fit_one(e: &LibraryEntry) -> Outcome {
    let framework = framework_of(e).unwrap_or("sH");
    let help = framework != "sI";
    let begun = Instant::now();
    let mut out = Outcome {
        name: e.name.clone(),
        framework,
        atoms: e.elements.len(),
        help,
        placed: String::new(),
        theta: f64::NAN,
        sigma: None,
        rwp: f64::NAN,
        expected: f64::NAN,
        seconds: 0.0,
        status: String::new(),
        held: Vec::new(),
        failure: String::new(),
    };
    let mut truth = common::guest_shell();
    // A molecule that keeps clear in no large cage goes into that of sH all the same, as the builder
    // places it: in the orientation nearest to fitting. The table says that it touches the host.
    if let Err(error) = build(&mut truth, &request(e, framework, help, None), &[]) {
        out.failure = format!("not built: {error}");
        out.seconds = begun.elapsed().as_secs_f64();
        return out;
    }
    let touches = guest_contact(&truth, framework, &e.name, "LC").ok().flatten().is_some();
    let turned = pose_of(&truth, framework, &e.name, "LC").map(|p| p.quaternion != Pose::default().quaternion).unwrap_or(false);
    out.placed = format!("{}{}", if turned { "turned" } else { "as given" }, if touches { ", touches the host" } else { "" });

    let (obs, expected) = common::noisy_pattern(&truth, STEP, seed_of(&e.name));
    out.expected = expected;
    let mut start: Project = truth.clone();
    common::set_theta(&mut start, &e.name, "LC", THETA_START);
    for g in truth.cages.iter().filter(|g| g.guest.as_deref() == Some(HELP) && g.cage != "LC") {
        common::set_theta(&mut start, HELP, &g.cage, HELP_START);
    }
    match run_routine(&mut start, &obs, Purpose::Structure, &Options::default(), &mut |_| true) {
        Err(error) => out.failure = format!("the routine ended with an error: {error}"),
        Ok((run, checked)) => {
            let row = run.occupancy.cages.iter().find(|r| r.cage == "LC" && r.guest.as_deref() == Some(e.name.as_str())).expect("the guest has a row");
            (out.theta, out.sigma, out.rwp) = (row.theta, row.sigma, run.fit.rwp);
            out.status = format!("{:?}", checked.status);
            out.held = checked.held.iter().map(|h| format!("{}:{}", h.stage, h.code)).collect();
            let occupancy_held = checked.held.iter().find(|h| h.blocks.iter().any(|b| b.starts_with("guest_occ")));
            let off = (row.theta - THETA).abs();
            out.failure = if let Some(h) = occupancy_held.filter(|_| off > TOLERANCE) {
                format!("occupancy held ({}): {}", h.code, h.reason)
            } else if off > TOLERANCE {
                format!("θ = {:.4}, {:.4} from the true {THETA}", row.theta, off)
            } else if row.sigma.is_some_and(|s| off > 5.0 * s.max(0.002)) {
                format!("θ = {:.4} is {:.1} σ from the true {THETA}", row.theta, off / row.sigma.unwrap())
            } else if !(run.fit.rwp <= RWP_FACTOR * expected) {
                format!("Rwp {:.3} % against {:.3} % expected from the noise", run.fit.rwp, expected)
            } else {
                String::new()
            };
        }
    }
    out.seconds = begun.elapsed().as_secs_f64();
    out
}

/// Fit `entries` on all cores, print the table and assert the molecules that are not listed.
fn fit_all(entries: Vec<LibraryEntry>) {
    let begun = Instant::now();
    let (next, rows) = (AtomicUsize::new(0), Mutex::new(Vec::new()));
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get()).min(entries.len().max(1));
    std::thread::scope(|s| {
        for _ in 0..workers {
            s.spawn(|| loop {
                let k = next.fetch_add(1, Ordering::Relaxed);
                let Some(e) = entries.get(k) else { break };
                let row = fit_one(e);
                rows.lock().unwrap().push((k, row));
            });
        }
    });
    let mut rows = rows.into_inner().unwrap();
    rows.sort_by_key(|(k, _)| *k);
    println!("| molecule | framework | atoms | help gas | placed | θ | σ | θ − 0.9 | Rwp % | expected % | s | status | held | result |");
    println!("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
    let mut failed = Vec::new();
    for (_, r) in &rows {
        let listed = NOT_PASSING.iter().find(|(n, _)| *n == r.name);
        let result = match (r.failure.is_empty(), listed) {
            (true, None) => "ok".to_string(),
            (true, Some(_)) => "ok, though listed as not passing".to_string(),
            (false, Some((_, why))) => format!("listed: {why}; now: {}", r.failure),
            (false, None) => format!("FAILED: {}", r.failure),
        };
        println!(
            "| {} | {} | {} | {} | {} | {:.4} | {} | {:+.4} | {:.3} | {:.3} | {:.1} | {} | {} | {result} |",
            r.name,
            r.framework,
            r.atoms,
            if r.help { HELP } else { "" },
            r.placed,
            r.theta,
            r.sigma.map_or("".into(), |s| format!("{s:.4}")),
            r.theta - THETA,
            r.rwp,
            r.expected,
            r.seconds,
            r.status,
            r.held.join(" "),
        );
        if !r.failure.is_empty() && listed.is_none() {
            failed.push(format!("{}: {}", r.name, r.failure));
        }
    }
    let passed: Vec<f64> = rows.iter().filter(|(_, r)| r.failure.is_empty()).map(|(_, r)| (r.theta - THETA).abs()).collect();
    let mut sorted = passed.clone();
    sorted.sort_by(f64::total_cmp);
    if let (Some(median), Some(worst)) = (sorted.get(sorted.len() / 2), sorted.last()) {
        println!("{} of {} pass; |θ − 0.9|: median {median:.4}, largest {worst:.4}; {:.0} s on {workers} threads", passed.len(), rows.len(), begun.elapsed().as_secs_f64());
    }
    assert!(failed.is_empty(), "{} molecules do not fit and are not listed:\n{}", failed.len(), failed.join("\n"));
}

/// Of every framework the molecule with the fewest atoms and the one with the most, among those
/// that are not listed as not passing: six fits.
#[test]
fn the_smallest_and_the_largest_guest_of_each_framework_fit() {
    let all: Vec<(LibraryEntry, &str)> = library_info().into_iter().filter_map(|e| framework_of(&e).map(|f| (e, f))).collect();
    let mut picked: Vec<LibraryEntry> = Vec::new();
    for framework in ["sI", "sII", "sH"] {
        let of: Vec<&LibraryEntry> = all.iter().filter(|(e, f)| *f == framework && !NOT_PASSING.iter().any(|(n, _)| *n == e.name)).map(|(e, _)| e).collect();
        let (Some(small), Some(large)) = (of.iter().min_by_key(|e| e.elements.len()), of.iter().max_by_key(|e| e.elements.len())) else { continue };
        picked.push((*small).clone());
        if large.name != small.name {
            picked.push((*large).clone());
        }
    }
    assert_eq!(picked.len(), 6, "a smallest and a largest molecule for each of the three frameworks");
    fit_all(picked);
}

/// Every molecule of the list. Minutes, so on request:
/// `cargo test --release --test guests_library_fit -- --ignored --nocapture`.
#[test]
#[ignore]
fn every_guest_fits() {
    fit_all(library_info());
}
