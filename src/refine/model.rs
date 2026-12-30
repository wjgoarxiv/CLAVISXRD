// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo
// Parameter names, the A0..A5 cell form and its Laue-class ties follow GSAS-II 5.10.3
// (`GSASIIlattice.cell2A`, `cellVary`; `GSASIIstrIO` parameter names; UChicago Argonne, LLC,
// see NOTICE).

//! Refinement project (`clavisxrd.project/v1`) and its named parameters.

use serde::{Deserialize, Serialize};

use crate::cell::Cell;
use crate::cif::{Site, Structure};
use crate::refine::guests::{library, Molecule};
use crate::refine::rigid::RigidBody;
use crate::symmetry::space_group;
use crate::tof::TofInstrument;

pub const SCHEMA: &str = "clavisxrd.project/v1";

/// An observed pattern; without σ the weights are Poisson. `two_theta` holds degrees, or µs for a
/// time-of-flight histogram.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Points {
    pub two_theta: Vec<f64>,
    pub intensity: Vec<f64>,
    #[serde(default)]
    pub sigma: Option<Vec<f64>>,
}

/// Where the observed pattern lives; measured data stay outside the repository.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct DataRef {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub columns: Vec<usize>,
    #[serde(default)]
    pub weight_mode: String,
    #[serde(default)]
    pub two_theta: Vec<f64>,
    #[serde(default)]
    pub local_only: bool,
    /// The pattern itself, for a fit in the browser.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub points: Option<Points>,
}

/// Instrument parameters, GSAS-II `.instprm` keys. A constant-wavelength instrument has every field
/// from `lam` to `shl`; a time-of-flight one has `tof` instead, and these are NaN.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InstrumentParams {
    /// `PXC` (X-ray), `PNC` (neutron) or `PNT` (time-of-flight neutron).
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tof: Option<TofInstrument>,
    #[serde(default = "absent", skip_serializing_if = "f64_is_nan")]
    pub lam: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lam2: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub i2_i1: Option<f64>,
    #[serde(default = "absent", skip_serializing_if = "f64_is_nan")]
    pub polariz: f64,
    #[serde(default)]
    pub azimuth: f64,
    #[serde(rename = "Zero", default = "absent", skip_serializing_if = "f64_is_nan")]
    pub zero: f64,
    #[serde(rename = "U", default = "absent", skip_serializing_if = "f64_is_nan")]
    pub u: f64,
    #[serde(rename = "V", default = "absent", skip_serializing_if = "f64_is_nan")]
    pub v: f64,
    #[serde(rename = "W", default = "absent", skip_serializing_if = "f64_is_nan")]
    pub w: f64,
    #[serde(rename = "X", default = "absent", skip_serializing_if = "f64_is_nan")]
    pub x: f64,
    #[serde(rename = "Y", default = "absent", skip_serializing_if = "f64_is_nan")]
    pub y: f64,
    #[serde(rename = "Z", default = "absent", skip_serializing_if = "f64_is_nan")]
    pub z: f64,
    #[serde(rename = "SH/L", default = "absent", skip_serializing_if = "f64_is_nan")]
    pub shl: f64,
}

fn absent() -> f64 {
    f64::NAN
}

fn f64_is_nan(v: &f64) -> bool {
    v.is_nan()
}

impl InstrumentParams {
    /// No values yet.
    pub(crate) fn empty(kind: &str) -> Self {
        let nan = f64::NAN;
        InstrumentParams {
            kind: kind.into(),
            tof: None,
            lam: nan,
            lam2: None,
            i2_i1: None,
            polariz: nan,
            azimuth: 0.0,
            zero: nan,
            u: nan,
            v: nan,
            w: nan,
            x: nan,
            y: nan,
            z: nan,
            shl: nan,
        }
    }

    fn check(&self, bragg_brentano: bool) -> Result<(), String> {
        match (self.kind.as_str(), &self.tof) {
            ("PXC" | "PNC", None) => {
                let fields = [
                    ("lam", self.lam), ("polariz", self.polariz), ("Zero", self.zero), ("U", self.u), ("V", self.v),
                    ("W", self.w), ("X", self.x), ("Y", self.y), ("Z", self.z), ("SH/L", self.shl),
                ];
                match fields.iter().find(|f| f.1.is_nan()) {
                    Some((name, _)) => Err(format!("instrument: missing field `{name}`")),
                    None => Ok(()),
                }
            }
            ("PNT", Some(_)) if bragg_brentano => Err("time-of-flight data need the Debye-Scherrer geometry".into()),
            ("PNT", Some(t)) => t.validate().map_err(|e| format!("instrument.tof: {e}")),
            ("PNT", None) => Err("instrument: missing field `tof`".into()),
            ("PXC" | "PNC", Some(_)) => Err(format!("instrument type {:?} does not take `tof`", self.kind)),
            _ => Err(format!("instrument type {:?} not supported (PXC, PNC or PNT)", self.kind)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Displacement {
    #[serde(rename = "Shift", default)]
    pub shift: f64,
    #[serde(rename = "Transparency", default)]
    pub transparency: f64,
    #[serde(rename = "DisplaceX", default)]
    pub displace_x: f64,
    #[serde(rename = "DisplaceY", default)]
    pub displace_y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Absorption {
    /// μR of a cylinder (Debye–Scherrer).
    #[serde(rename = "Absorption", default)]
    pub mu_r: f64,
    /// Suortti surface roughness (Bragg–Brentano).
    #[serde(rename = "SurfRoughA", default)]
    pub surf_a: f64,
    #[serde(rename = "SurfRoughB", default)]
    pub surf_b: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Background {
    /// Only `chebyschev-1` (GSAS-II spelling) is supported.
    #[serde(rename = "type")]
    pub kind: String,
    pub coeffs: Vec<f64>,
    /// Broad peaks that belong to the background (GSAS-II `peaksList`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub peaks: Vec<BackgroundPeak>,
}

/// One background peak: a pseudo-Voigt of integrated intensity `int` at `pos` (degrees) with
/// Gaussian variance `sig` (centidegrees²) and Lorentzian width `gam` (centidegrees).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BackgroundPeak {
    pub pos: f64,
    pub int: f64,
    pub sig: f64,
    pub gam: f64,
}

impl BackgroundPeak {
    /// Term 0..3: position, intensity, sig, gam.
    pub fn term(&self, k: usize) -> f64 {
        [self.pos, self.int, self.sig, self.gam][k]
    }

    pub fn term_mut(&mut self, k: usize) -> &mut f64 {
        [&mut self.pos, &mut self.int, &mut self.sig, &mut self.gam][k]
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Histogram {
    #[serde(default)]
    pub data: DataRef,
    /// Range used in the fit: 2θ (degrees) or time of flight (µs).
    pub limits: [f64; 2],
    pub scale: f64,
    pub instrument: InstrumentParams,
    /// `Bragg-Brentano` or `Debye-Scherrer`.
    pub geometry: String,
    #[serde(default = "default_gonio")]
    pub gonio_radius: f64,
    #[serde(default)]
    pub displacement: Displacement,
    #[serde(default)]
    pub absorption: Absorption,
    pub background: Background,
    /// Where U, V, W, X and Y come from in the checked routines.
    #[serde(default, skip_serializing_if = "ProfileSource::is_instrument")]
    pub profile_source: ProfileSource,
    /// What the profile was calibrated on ("calibrated on LaB6, 2026-11-29"), for a profile from a
    /// standard.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calibration: Option<String>,
}

/// `instrument`: the values of an instrument file (a LaB6 calibration), never refined by the
/// checked routines; when they are not physical in the fitted range, the routine goes on with
/// `sample-derived` and says so. `sample-derived`: no calibration exists; the widths are refined on the sample
/// itself, then fixed. Such a profile holds the sample's own broadening and is not transferable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum ProfileSource {
    #[default]
    #[serde(rename = "instrument")]
    Instrument,
    #[serde(rename = "sample-derived")]
    SampleDerived,
    /// Refined on a standard by the `irf` routine; used like an instrument file afterwards.
    #[serde(rename = "standard")]
    Standard,
}

impl ProfileSource {
    fn is_instrument(&self) -> bool {
        *self == ProfileSource::Instrument
    }
}

fn default_gonio() -> f64 {
    200.0
}

impl Histogram {
    /// No data and no instrument yet.
    pub(crate) fn empty() -> Self {
        Histogram {
            data: DataRef::default(),
            limits: [0.0; 2],
            scale: 1.0,
            instrument: InstrumentParams::empty("PXC"),
            geometry: "Debye-Scherrer".into(),
            gonio_radius: default_gonio(),
            displacement: Displacement::default(),
            absorption: Absorption::default(),
            background: Background { kind: "chebyschev-1".into(), coeffs: Vec::new(), peaks: Vec::new() },
            profile_source: ProfileSource::Instrument,
            calibration: None,
        }
    }

    pub fn bragg_brentano(&self) -> bool {
        self.geometry.contains("Bragg")
    }

    /// Smallest spacing (Å) inside the limits.
    pub fn d_min(&self) -> f64 {
        match &self.instrument.tof {
            Some(t) => self.limits[0] / t.dif_c,
            None => self.instrument.lam / (2.0 * (self.limits[1] / 2.0).to_radians().sin()),
        }
    }
}

/// Isotropic size or microstrain of one phase in one histogram, with its Lorentzian fraction.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Broadening {
    #[serde(default = "isotropic")]
    pub model: String,
    pub value: f64,
    pub mix: f64,
}

fn isotropic() -> String {
    "isotropic".to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Atom {
    pub label: String,
    #[serde(rename = "type")]
    pub element: String,
    pub xyz: [f64; 3],
    pub occ: f64,
    pub mult: u32,
    /// `I` isotropic or `A` anisotropic.
    pub adp: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uiso: Option<f64>,
    /// U11, U22, U33, U12, U13, U23 (Å²).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uij: Option<[f64; 6]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Phase {
    pub name: String,
    pub space_group: String,
    /// a, b, c (Å), α, β, γ (degrees).
    pub cell: [f64; 6],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub framework: Option<String>,
    /// Phase scale in this histogram (GSAS-II `p:h:Scale`).
    pub scale: f64,
    pub size: Broadening,
    pub mustrain: Broadening,
    pub atoms: Vec<Atom>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bodies: Vec<RigidBody>,
}

/// A GSAS-II constraint row: `equation` Σ mult·var = total, `equiv` var_i = var_0·m_0/m_i,
/// `hold` keeps the vars fixed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Constraint {
    pub kind: String,
    pub vars: Vec<String>,
    pub mults: Vec<f64>,
    #[serde(default)]
    pub total: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CageGroup {
    pub phase: String,
    pub cage: String,
    /// The guest species, when several share one cage or the molecule was placed by name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guest: Option<String>,
    /// Atom labels, the reference (heavy) atom first.
    pub atoms: Vec<String>,
    pub cages_per_cell: f64,
    /// The guests of this cage fill it: with another group in the cage, Σθ = 1 is an equation.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub full: bool,
}

/// A value of the last refinement, by its GSAS-II name.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RefinedValue {
    pub name: String,
    pub value: f64,
    pub sigma: f64,
}

/// The last refinement of the project, as reported by the program that ran it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LastFit {
    /// Percent.
    pub rwp: f64,
    #[serde(default)]
    pub gof: Option<f64>,
    #[serde(default)]
    pub chisq: Option<f64>,
    #[serde(default)]
    pub nobs: Option<usize>,
    pub converged: bool,
    pub parameters: Vec<RefinedValue>,
}

/// A range a refined value has to stay in, and the value from which the result carries a warning.
/// A limit is a gate: the stage that passes it is undone; values are never clipped.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct Limit {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warn: Option<f64>,
}

impl Limit {
    /// Which bound `v` breaks: `"min"` or `"max"`.
    pub fn broken(&self, v: f64) -> Option<&'static str> {
        if self.min.is_some_and(|m| v < m) {
            Some("min")
        } else if self.max.is_some_and(|m| v > m) {
            Some("max")
        } else {
            None
        }
    }
}

/// Limits of the checked routines. The defaults are those of the lab's driver script (0.2.0): guest Uiso at most 0.2 Å²
/// with a warning above 0.15, host O Uiso warned above 0.1, microstrain at most 30000 with a warning
/// above 10000, crystallite size between 0.0101 and 9.99 µm, host O within 0.5 Å of its start site.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Limits {
    #[serde(default = "Limits::guest_uiso")]
    pub guest_uiso: Limit,
    #[serde(default = "Limits::host_o_uiso")]
    pub host_o_uiso: Limit,
    #[serde(default)]
    pub host_h_uiso: Limit,
    #[serde(default = "Limits::microstrain")]
    pub microstrain: Limit,
    #[serde(default = "Limits::size")]
    pub size: Limit,
    /// Å.
    #[serde(default = "Limits::host_shift")]
    pub host_shift_max: f64,
    /// Å: how far an atom of a guest molecule may move from its start when its origin or
    /// orientation is refined. Not from the lab script, which does not refine them.
    #[serde(default = "Limits::guest_shift")]
    pub guest_shift_max: f64,
    /// By parameter name, as `0::AUiso:9`; these come before the classes.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub params: std::collections::BTreeMap<String, Limit>,
}

impl Limits {
    fn guest_uiso() -> Limit {
        Limit { min: Some(0.0), max: Some(0.2), warn: Some(0.15) }
    }
    fn host_o_uiso() -> Limit {
        Limit { min: Some(0.0), max: Some(1.0), warn: Some(0.1) }
    }
    fn microstrain() -> Limit {
        Limit { min: Some(0.0), max: Some(30000.0), warn: Some(10000.0) }
    }
    fn size() -> Limit {
        Limit { min: Some(0.0101), max: Some(9.99), warn: None }
    }
    fn host_shift() -> f64 {
        0.5
    }
    fn guest_shift() -> f64 {
        1.0
    }

    fn is_default(&self) -> bool {
        *self == Limits::default()
    }
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            guest_uiso: Self::guest_uiso(),
            host_o_uiso: Self::host_o_uiso(),
            host_h_uiso: Limit::default(),
            microstrain: Self::microstrain(),
            size: Self::size(),
            host_shift_max: Self::host_shift(),
            guest_shift_max: Self::guest_shift(),
            params: Default::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Project {
    pub schema: String,
    pub name: String,
    pub histogram: Histogram,
    pub phases: Vec<Phase>,
    #[serde(default)]
    pub cages: Vec<CageGroup>,
    #[serde(default)]
    pub constraints: Vec<Constraint>,
    /// Limits of the checked routines; absent from the JSON while they are the defaults.
    #[serde(default, skip_serializing_if = "Limits::is_default")]
    pub limits: Limits,
    /// Names of the parameters marked for refinement.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refine: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_fit: Option<LastFit>,
    /// Guest molecules made for this project, beside the built-in ones; absent from the JSON while empty.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub molecules: Vec<Molecule>,
    /// What `from_json` changed on reading, and what it found that the user should know: a
    /// molecule of the project that stands for a built-in one of the same name.
    #[serde(skip)]
    pub warnings: Vec<String>,
}

impl Project {
    pub fn from_json(text: &str) -> Result<Self, String> {
        let mut p: Project = serde_json::from_str(text).map_err(|e| format!("project JSON: {e}"))?;
        if p.schema != SCHEMA {
            return Err(format!("unsupported project schema {:?} (expected {SCHEMA})", p.schema));
        }
        if p.histogram.background.kind != "chebyschev-1" {
            return Err(format!("background {:?} not supported (only chebyschev-1)", p.histogram.background.kind));
        }
        p.histogram.instrument.check(p.histogram.bragg_brentano()).map_err(|e| format!("project JSON: {e}"))?;
        for (n, pk) in p.histogram.background.peaks.iter().enumerate() {
            if !((0..4).all(|k| pk.term(k).is_finite()) && pk.sig >= 0.0 && pk.gam >= 0.0) {
                return Err(format!("background peak {n}: sig and gam must be finite and not negative"));
            }
        }
        if p.histogram.instrument.tof.is_some() && !p.histogram.background.peaks.is_empty() {
            return Err("background peaks need a constant-wavelength instrument".into());
        }
        for ph in &mut p.phases {
            p.warnings.extend(ph.prepare_bodies()?);
            ph.structure()?;
        }
        check_molecules(&p.molecules)?;
        p.warnings.extend(shadowed_builtins(&p.molecules).into_iter().map(|name| {
            format!("molecule {name} of this project has the name of a built-in guest; the project's own is used wherever {name} is asked for, the built-in one is not")
        }));
        Ok(p)
    }
}

/// The project's own molecules: each one valid as a guest, under a name no other one of the project
/// has. One under the name of a built-in guest is allowed and stands for it ([`shadowed_builtins`]):
/// the built-in list grows, and a project written before must still open.
pub fn check_molecules(molecules: &[Molecule]) -> Result<(), String> {
    for (k, m) in molecules.iter().enumerate() {
        Molecule::new(&m.name, m.elements.clone(), m.xyz.clone()).map_err(|e| format!("project JSON: molecules[{k}]: {e}"))?;
        if molecules[..k].iter().any(|o| o.name == m.name) {
            return Err(format!("project JSON: molecules[{k}]: a molecule {} is already in the project", m.name));
        }
    }
    Ok(())
}

/// Names of the project's own `molecules` that a built-in guest has too. The project's molecule
/// takes the place of the built-in one wherever a molecule is looked up by name.
pub fn shadowed_builtins(molecules: &[Molecule]) -> Vec<String> {
    let builtin = library();
    molecules.iter().filter(|m| builtin.iter().any(|b| b.name == m.name)).map(|m| m.name.clone()).collect()
}

/// GSAS-II reciprocal metric A0..A5: A = (a*², b*², c*², 2a*b*cosγ*, 2a*c*cosβ*, 2b*c*cosα*), so
/// 1/d² = A0 h² + A1 k² + A2 l² + A3 hk + A4 hl + A5 kl.
pub fn cell_to_a(cell: &[f64; 6]) -> Result<[f64; 6], String> {
    let c = Cell::from_parameters(cell[0], cell[1], cell[2], cell[3], cell[4], cell[5])?;
    let r = c.reciprocal();
    let g = |i: usize, j: usize| r[i][0] * r[j][0] + r[i][1] * r[j][1] + r[i][2] * r[j][2];
    Ok([g(0, 0), g(1, 1), g(2, 2), 2.0 * g(0, 1), 2.0 * g(0, 2), 2.0 * g(1, 2)])
}

/// Inverse of [`cell_to_a`].
pub fn a_to_cell(a: &[f64; 6]) -> Result<[f64; 6], String> {
    let gs = [[a[0], a[3] / 2.0, a[4] / 2.0], [a[3] / 2.0, a[1], a[5] / 2.0], [a[4] / 2.0, a[5] / 2.0, a[2]]];
    let det = gs[0][0] * (gs[1][1] * gs[2][2] - gs[1][2] * gs[2][1]) - gs[0][1] * (gs[1][0] * gs[2][2] - gs[1][2] * gs[2][0])
        + gs[0][2] * (gs[1][0] * gs[2][1] - gs[1][1] * gs[2][0]);
    if !(det.is_finite() && det > 0.0) {
        return Err("reciprocal metric A0..A5 is not positive definite".to_string());
    }
    let inv = |i: usize, j: usize| {
        let (i1, i2, j1, j2) = ((i + 1) % 3, (i + 2) % 3, (j + 1) % 3, (j + 2) % 3);
        (gs[j1][i1] * gs[j2][i2] - gs[j1][i2] * gs[j2][i1]) / det
    };
    let (ga, gb, gc) = (inv(0, 0).sqrt(), inv(1, 1).sqrt(), inv(2, 2).sqrt());
    let ang = |v: f64, p: f64| (v / p).clamp(-1.0, 1.0).acos().to_degrees();
    Ok([ga, gb, gc, ang(inv(1, 2), gb * gc), ang(inv(0, 2), ga * gc), ang(inv(0, 1), ga * gb)])
}

/// The independent A terms of a Laue class and how the others follow, as GSAS-II `cellVary`.
pub struct LaueTies {
    pub free: Vec<usize>,
    /// `(i, free, coeff)`: A[i] = coeff·A[free].
    pub tied: Vec<(usize, usize, f64)>,
    /// Terms fixed at zero.
    pub zero: Vec<usize>,
}

pub fn laue_ties(laue: &str, cell: &[f64; 6]) -> LaueTies {
    let right = |v: f64| (v - 90.0).abs() < 1e-6;
    let (free, tied, zero) = match laue {
        "m3" | "m3m" => (vec![0], vec![(1, 0, 1.0), (2, 0, 1.0)], vec![3, 4, 5]),
        "4/m" | "4/mmm" => (vec![0, 2], vec![(1, 0, 1.0)], vec![3, 4, 5]),
        "6/m" | "6/mmm" | "3m1" | "31m" | "3" => (vec![0, 2], vec![(1, 0, 1.0), (3, 0, 1.0)], vec![4, 5]),
        "3R" | "3mR" => (vec![0, 3], vec![(1, 0, 1.0), (2, 0, 1.0), (4, 3, 1.0), (5, 3, 1.0)], vec![]),
        "mmm" => (vec![0, 1, 2], vec![], vec![3, 4, 5]),
        "2/m" => {
            let unique = if !right(cell[3]) { 5 } else if !right(cell[5]) { 3 } else { 4 };
            (vec![0, 1, 2, unique], vec![], [3, 4, 5].into_iter().filter(|i| *i != unique).collect())
        }
        _ => (vec![0, 1, 2, 3, 4, 5], vec![], vec![]),
    };
    LaueTies { free, tied, zero }
}

impl Phase {
    /// The phase as a [`Structure`] with its current cell, atoms and operators.
    pub fn structure(&self) -> Result<Structure, String> {
        let sg = space_group(&self.space_group)
            .ok_or_else(|| format!("phase {}: unknown space group {:?}", self.name, self.space_group))?;
        let [a, b, c, al, be, ga] = self.cell;
        let cell = Cell::from_parameters(a, b, c, al, be, ga).map_err(|e| format!("phase {}: {e}", self.name))?;
        let mut sites = Vec::with_capacity(self.atoms.len());
        for at in &self.atoms {
            let (u_iso, u_aniso) = match (at.adp.as_str(), at.uiso, at.uij) {
                ("I", Some(u), _) => (u, None),
                ("A", _, Some(u)) => ((u[0] + u[1] + u[2]) / 3.0, Some(u)),
                _ => return Err(format!("phase {} atom {}: ADP {:?} without its values", self.name, at.label, at.adp)),
            };
            sites.push(Site {
                label: at.label.clone(),
                element: at.element.clone(),
                frac: at.xyz,
                occupancy: at.occ,
                u_iso,
                u_aniso,
                sites_per_cell: self.bodies.iter().any(|b| b.atoms.contains(&at.label)).then_some(at.mult as f64),
            });
        }
        Ok(Structure {
            name: self.name.clone(),
            parameters: self.cell,
            cell,
            ops: sg.full_ops(),
            sites,
            space_group: Some(sg.symbol.to_string()),
            warnings: Vec::new(),
        })
    }

    pub fn laue(&self) -> Result<&'static str, String> {
        space_group(&self.space_group)
            .map(|s| s.laue)
            .ok_or_else(|| format!("phase {}: unknown space group {:?}", self.name, self.space_group))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_round_trips_the_cell() {
        for cell in [[11.9, 11.9, 11.9, 90.0, 90.0, 90.0], [4.5, 4.5, 7.33, 90.0, 90.0, 120.0], [5.1, 6.2, 7.3, 80.0, 95.0, 101.0]] {
            let back = a_to_cell(&cell_to_a(&cell).unwrap()).unwrap();
            for (x, y) in cell.iter().zip(&back) {
                assert!((x - y).abs() < 1e-9, "{cell:?} -> {back:?}");
            }
        }
        let a = cell_to_a(&[10.0, 10.0, 10.0, 90.0, 90.0, 90.0]).unwrap();
        assert!((a[0] - 0.01).abs() < 1e-15 && a[3].abs() < 1e-15);
    }
}
