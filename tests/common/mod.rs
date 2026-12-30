// SPDX-License-Identifier: Apache-2.0
//! Shared loaders for the GSAS-II golden fixtures (see tools/golden/make_golden.py).
#![allow(dead_code)]

use std::path::PathBuf;

use clavisxrd::cif::{parse_cif, Structure};
use serde_json::Value;

pub fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

pub fn manifest() -> Value {
    let text = std::fs::read_to_string(root().join("fixtures/golden/manifest.json")).expect("manifest.json");
    serde_json::from_str(&text).expect("manifest JSON")
}

pub fn structure(reference: &str) -> Structure {
    let text = std::fs::read_to_string(root().join(format!("fixtures/structures/{reference}.cif"))).expect("CIF");
    parse_cif(&text).expect("parse CIF")
}

/// Rows of a golden CSV as f64 columns (header skipped).
pub fn csv(name: &str) -> Vec<Vec<f64>> {
    let text = std::fs::read_to_string(root().join("fixtures/golden").join(name)).expect("golden CSV");
    text.lines().skip(1).map(|l| l.split(',').map(|v| v.parse().expect("number")).collect()).collect()
}

pub struct Case {
    pub reference: String,
    pub instrument: String,
    pub refl_csv: String,
    pub pattern_csv: String,
}

pub fn cases() -> Vec<Case> {
    manifest()["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| Case {
            reference: c["reference"].as_str().unwrap().to_string(),
            instrument: c["instrument"].as_str().unwrap().to_string(),
            refl_csv: c["refl_csv"].as_str().unwrap().to_string(),
            pattern_csv: c["pattern_csv"].as_str().unwrap().to_string(),
        })
        .collect()
}

/// (primary wavelength, 2θ min, 2θ max, step) of an instrument in the manifest.
pub fn instrument(name: &str) -> (f64, f64, f64, f64) {
    let m = manifest();
    let spec = &m["instruments"][name];
    let lam = spec["lam"].get("Lam").or_else(|| spec["lam"].get("Lam1")).unwrap().as_f64().unwrap();
    let r: Vec<f64> = spec["range"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
    (lam, r[0], r[1], r[2])
}

pub fn d_from_two_theta(lam: f64, tth: f64) -> f64 {
    lam / (2.0 * (tth.to_radians() / 2.0).sin())
}

/// A file of fixtures/golden/robust (tools/golden/make_golden_robust.py).
pub fn robust(name: &str) -> String {
    std::fs::read_to_string(root().join("fixtures/golden/robust").join(name)).unwrap_or_else(|e| panic!("robust/{name}: {e}"))
}

pub fn robust_json(name: &str) -> Value {
    serde_json::from_str(&robust(name)).expect("robust JSON")
}

/// A project of the robust goldens with the simulated pattern they share.
pub fn robust_project(name: &str) -> (clavisxrd::refine::model::Project, clavisxrd::refine::lsq::Observed) {
    let p = clavisxrd::refine::model::Project::from_json(&robust(name)).unwrap();
    let d = clavisxrd::expdata::parse(&robust("data.csv")).unwrap();
    let sigma = d.sigma.expect("sigma column");
    (p, clavisxrd::refine::lsq::Observed::from_sigma(d.two_theta, d.intensity, &sigma))
}

/// Rwp of `ours` against a golden pattern with weights 1/max(y, 1e-6·max y).
pub fn pattern_rwp(ours: &[f64], gsas: &[f64]) -> f64 {
    let floor = 1e-6 * gsas.iter().cloned().fold(0.0, f64::max);
    let (mut num, mut den) = (0.0, 0.0);
    for (a, b) in ours.iter().zip(gsas) {
        let w = 1.0 / b.max(floor);
        num += w * (a - b).powi(2);
        den += w * b * b;
    }
    (num / den).sqrt()
}

/// An empty project with the Cu Kα1 histogram of the guest goldens (`guests/a_truth.json`: 5 to
/// 70° 2θ, U V W X Y of a laboratory instrument, a three-term background), for a phase from the
/// builder.
pub fn guest_shell() -> clavisxrd::refine::model::Project {
    let text = std::fs::read_to_string(root().join("fixtures/golden/guests/a_truth.json")).unwrap();
    let mut p = clavisxrd::refine::model::Project::from_json(&text).unwrap();
    (p.phases, p.cages, p.constraints) = (Vec::new(), Vec::new(), Vec::new());
    p
}

/// A linear congruential generator (Knuth's MMIX constants) with a Box-Muller normal deviate: the
/// counting noise of the synthetic patterns, the same on every machine.
pub struct Lcg(pub u64);

impl Lcg {
    /// Uniform in (0, 1).
    pub fn uniform(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((self.0 >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    }

    pub fn normal(&mut self) -> f64 {
        let (u, v) = (self.uniform(), self.uniform());
        (-2.0 * u.ln()).sqrt() * (2.0 * std::f64::consts::PI * v).cos()
    }
}

/// The pattern of `truth` from `lo` to its upper limit in steps of `step` degrees with counting
/// noise: y + √y·n, n normal from `seed`, σ = √y. Returns it with the expected R factor
/// 100·√(N / Σ w y²) (percent), the Rwp of a perfect model.
pub fn noisy_pattern(truth: &clavisxrd::refine::model::Project, step: f64, seed: u64) -> (clavisxrd::refine::lsq::Observed, f64) {
    let [lo, hi] = truth.histogram.limits;
    let x: Vec<f64> = (0..=((hi - lo) / step).round() as usize).map(|k| lo + step * k as f64).collect();
    let calc = clavisxrd::refine::forward::Forward::new(truth, x.clone()).unwrap().calc(truth).unwrap().ycalc;
    let mut rng = Lcg(seed);
    let sigma: Vec<f64> = calc.iter().map(|y| y.max(1.0).sqrt()).collect();
    let y: Vec<f64> = calc.iter().zip(&sigma).map(|(y, s)| y + s * rng.normal()).collect();
    let expected = 100.0 * (y.len() as f64 / y.iter().zip(&sigma).map(|(y, s)| y * y / (s * s)).sum::<f64>()).sqrt();
    (clavisxrd::refine::lsq::Observed::from_sigma(x, y, &sigma), expected)
}

/// Put the guest of `cage` in the first phase at `theta` molecules per cage, as a start value.
pub fn set_theta(p: &mut clavisxrd::refine::model::Project, guest: &str, cage: &str, theta: f64) {
    let g = p.cages.iter().find(|g| g.guest.as_deref() == Some(guest) && g.cage == cage).unwrap_or_else(|| panic!("no {guest} in {cage}")).clone();
    for a in p.phases[0].atoms.iter_mut().filter(|a| g.atoms.contains(&a.label)) {
        a.occ = theta * g.cages_per_cell / a.mult as f64;
    }
}
