// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! Browser API (wasm-bindgen). The logic lives in plain functions so native tests cover it.

use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

use crate::cif::{parse_cif, Structure};
use crate::expdata::{self, ExpData};
use crate::intensity::{icorr, two_theta};
use crate::io::{bmpmask, export, gpx, image, imctrl, tiff};
use crate::md::{MdModel, MAX_UISO};
use crate::pattern::{
    d_min, effective_polariz, profile_sum, simulate as simulate_pattern, structure_factors, validate, Instrument, Radiation, Sample,
};
use crate::refine::model::Project;
use crate::refine::recipe::hydrate_default;
use crate::refine::session;
use crate::reflections::generate;
use crate::sf::UnitCell;
use crate::tof::{self, TofInstrument};

/// Reference structures (guests included): the RA example refinements, then the third-party
/// CIFs listed in fixtures/structures/PROVENANCE.md.
const REFERENCES: [(&str, &str, &str); 8] = [
    ("sI-CH4", "sI CH4 hydrate (Pm-3n)", include_str!("../fixtures/structures/sI-CH4.cif")),
    ("sII-THF", "sII THF hydrate (Fd-3m)", include_str!("../fixtures/structures/sII-THF.cif")),
    ("sH-Xe-NH", "sH Xe + neohexane hydrate (P6/mmm)", include_str!("../fixtures/structures/sH-Xe-NH.cif")),
    ("Ih", "Hexagonal ice Ih (P63/mmc)", include_str!("../fixtures/structures/Ih.cif")),
    ("TBAB-P-4", "TBAB semiclathrate hydrate (P-4)", include_str!("../fixtures/structures/TBAB-P-4.cif")),
    ("TBPB-Pmma", "TBPB semiclathrate hydrate (Pmma)", include_str!("../fixtures/structures/TBPB-Pmma.cif")),
    ("CO2-I", "Dry ice CO2-I, 1.0 GPa (Pa-3)", include_str!("../fixtures/structures/CO2-I.cif")),
    ("LaB6", "LaB6 line-profile standard, SRM 660 (Pm-3m)", include_str!("../fixtures/structures/LaB6.cif")),
];

/// Synthetic instrument profile used for every reference (same as the GSAS-II golden runs).
const PROFILE: &str = include_str!("../fixtures/golden/instrument_cu1.instprm");

/// Largest number of grid points one call may request.
const MAX_POINTS: usize = 200_000;

#[derive(Debug, Clone, Serialize)]
pub struct ReferenceInfo {
    pub id: String,
    pub label: String,
    /// a, b, c (Å), α, β, γ (°)
    pub cell: [f64; 6],
}

#[derive(Debug, Clone, Deserialize)]
pub struct SimRequest {
    /// (λ Å, intensity ratio); the first entry is the primary line, at most two entries.
    pub wavelengths: Vec<(f64, f64)>,
    pub two_theta_min: f64,
    pub two_theta_max: f64,
    pub step: f64,
    #[serde(default = "one")]
    pub lattice_scale: f64,
    #[serde(default)]
    pub zero_shift: f64,
}

fn one() -> f64 {
    1.0
}

#[derive(Debug, Clone, Serialize)]
pub struct Tick {
    pub hkl: [i32; 3],
    pub two_theta: f64,
    pub d: f64,
    /// Integrated intensity |F|²·Icorr of the primary line.
    pub i: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SimResult {
    pub two_theta: Vec<f64>,
    pub y: Vec<f64>,
    pub ticks: Vec<Tick>,
}

pub fn references() -> Vec<ReferenceInfo> {
    REFERENCES
        .iter()
        .map(|(id, label, _)| ReferenceInfo {
            id: id.to_string(),
            label: label.to_string(),
            cell: reference(id).expect("embedded CIF parses").parameters,
        })
        .collect()
}

pub(crate) fn reference(id: &str) -> Result<Structure, String> {
    let (_, _, cif) = REFERENCES.iter().find(|r| r.0 == id).ok_or_else(|| format!("unknown reference {id:?}"))?;
    parse_cif(cif)
}

fn profile_value(key: &str) -> f64 {
    PROFILE
        .lines()
        .find_map(|l| l.strip_prefix(key)?.strip_prefix(':')?.trim().parse().ok())
        .unwrap_or_else(|| panic!("embedded profile lacks {key}"))
}

fn instrument(req: &SimRequest) -> Result<Instrument, String> {
    let (lam1, _) = *req.wavelengths.first().ok_or("at least one wavelength is required")?;
    if req.wavelengths.len() > 2 {
        return Err("at most two wavelengths (Kα1, Kα2) are supported".into());
    }
    let lam2 = req.wavelengths.get(1).copied();
    for (lam, ratio) in req.wavelengths.iter() {
        if !(lam.is_finite() && *lam > 0.1 && *lam < 5.0 && ratio.is_finite() && *ratio >= 0.0) {
            return Err(format!("wavelength {lam} Å / ratio {ratio} out of range"));
        }
    }
    if !req.zero_shift.is_finite() || req.zero_shift.abs() > 5.0 {
        return Err("zero shift must be within ±5°".into());
    }
    Ok(Instrument {
        radiation: Radiation::XRay,
        lam1,
        lam2,
        polariz: profile_value("Polariz."),
        zero: req.zero_shift,
        uvw: [profile_value("U"), profile_value("V"), profile_value("W")],
        xyz: [profile_value("X"), profile_value("Y"), profile_value("Z")],
        shl: profile_value("SH/L"),
    })
}

fn grid(req: &SimRequest) -> Result<Vec<f64>, String> {
    let (lo, hi, step) = (req.two_theta_min, req.two_theta_max, req.step);
    if !(lo.is_finite() && hi.is_finite() && step.is_finite()) || lo <= 0.0 || hi >= 180.0 || hi <= lo || step <= 0.0 {
        return Err("need 0 < 2θ min < 2θ max < 180 and step > 0".into());
    }
    let intervals = ((hi - lo) / step).floor();
    if intervals >= MAX_POINTS as f64 {
        return Err(format!("{intervals} points requested; at most {MAX_POINTS}"));
    }
    let n = intervals as usize + 1;
    Ok((0..n).map(|i| lo + i as f64 * step).collect())
}

pub fn simulate_reference(id: &str, req: &SimRequest) -> Result<SimResult, String> {
    simulate_parsed(&reference(id)?, &instrument(req)?, req, 0.0)
}

/// Pattern and ticks of `s`; ticks weaker than `tick_floor` × the strongest tick are dropped.
fn simulate_parsed(s: &Structure, inst: &Instrument, req: &SimRequest, tick_floor: f64) -> Result<SimResult, String> {
    let x = grid(req)?;
    let scale = req.lattice_scale;
    if !(scale.is_finite() && (0.5..=2.0).contains(&scale)) {
        return Err("lattice scale must be within 0.5–2".into());
    }
    let y = simulate_pattern(s, inst, &Sample::default(), &x, scale)?;

    let cell = UnitCell::from_structure(s)?;
    let f2 = structure_factors(&cell, inst)?;
    let polariz = effective_polariz(inst);
    let volume = s.cell.volume() * scale.powi(3);
    let (lo, hi) = (x[0], x[x.len() - 1]);
    let d_min = inst.lam1 / (2.0 * ((hi - inst.zero).clamp(0.01, 179.9) / 2.0).to_radians().sin()) / scale;
    let mut ticks: Vec<Tick> = generate(s, d_min, f64::INFINITY)?
        .into_iter()
        .filter_map(|r| {
            let d = r.d * scale;
            let tth = two_theta(d, inst.lam1)? + inst.zero;
            (lo..=hi).contains(&tth).then(|| Tick {
                hkl: r.hkl,
                two_theta: tth,
                d,
                i: f2(r.hkl, d) * icorr(r.multiplicity, tth, polariz, volume),
            })
        })
        .collect();
    if tick_floor > 0.0 {
        let imax = ticks.iter().map(|t| t.i).fold(0.0, f64::max);
        ticks.retain(|t| t.i >= tick_floor * imax);
    }
    Ok(SimResult { two_theta: x, y, ticks })
}

/// Largest number of parsed structures kept for [`simulate_structure`]; the oldest goes first.
pub const MAX_STRUCTURES: usize = 16;

thread_local! {
    /// (next handle, [(handle, structure)] with the most recently used last).
    static STRUCTURES: std::cell::RefCell<(u32, Vec<(u32, Structure)>)> = const { std::cell::RefCell::new((1, Vec::new())) };
}

#[derive(Debug, Clone, Serialize)]
pub struct AtomInfo {
    pub label: String,
    pub species: String,
    pub xyz: [f64; 3],
    pub occ: f64,
    /// U_iso (Å²) of an isotropic site, or U_eq of an anisotropic one.
    pub uiso: f64,
    /// U11, U22, U33, U12, U13, U23 (Å²) when the site is anisotropic.
    pub uij: Option<[f64; 6]>,
    /// Images of the site in the unit cell.
    pub mult: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct StructureInfo {
    pub handle: u32,
    pub block: String,
    /// a, b, c (Å), α, β, γ (°)
    pub cell: [f64; 6],
    pub space_group: Option<String>,
    pub laue: Option<String>,
    pub atoms: Vec<AtomInfo>,
    pub warnings: Vec<String>,
}

/// Parse a CIF (block `block`, or the first with atoms) and keep it under a new handle.
pub fn structure_info(text: &str, block: Option<&str>) -> Result<StructureInfo, String> {
    let s = crate::cif::parse_cif_block(text, block)?;
    UnitCell::from_structure(&s)?;
    let atoms = s
        .sites
        .iter()
        .map(|site| AtomInfo {
            label: site.label.clone(),
            species: site.element.clone(),
            xyz: site.frac,
            occ: site.occupancy,
            uiso: site.u_iso,
            uij: site.u_aniso,
            mult: crate::symmetry::expand_site(&s.ops, site.frac, crate::symmetry::SITE_TOL).len(),
        })
        .collect();
    let laue = s.space_group.as_deref().and_then(crate::symmetry::space_group).map(|g| g.laue.to_string());
    let mut info = StructureInfo {
        handle: 0,
        block: s.name.clone(),
        cell: s.parameters,
        space_group: s.space_group.clone(),
        laue,
        atoms,
        warnings: s.warnings.clone(),
    };
    info.handle = STRUCTURES.with(|store| {
        let mut store = store.borrow_mut();
        let handle = store.0;
        store.0 = store.0.wrapping_add(1).max(1);
        if store.1.len() >= MAX_STRUCTURES {
            store.1.remove(0);
        }
        store.1.push((handle, s));
        handle
    });
    Ok(info)
}

#[derive(Debug, Clone, Deserialize)]
pub struct StructRequest {
    #[serde(flatten)]
    pub sim: SimRequest,
    /// "xray" (default) or "neutron".
    #[serde(default)]
    pub radiation: Option<String>,
    /// Instrument overrides; the embedded golden profile fills what is left out.
    #[serde(default)]
    pub polariz: Option<f64>,
    #[serde(default)]
    pub uvw: Option<[f64; 3]>,
    #[serde(default)]
    pub xy: Option<[f64; 2]>,
    #[serde(default)]
    pub shl: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StructSimResult {
    #[serde(flatten)]
    pub result: SimResult,
    pub warnings: Vec<String>,
}

fn struct_instrument(req: &StructRequest) -> Result<Instrument, String> {
    let mut inst = instrument(&req.sim)?;
    inst.radiation = match req.radiation.as_deref() {
        None | Some("xray") => Radiation::XRay,
        Some("neutron") => Radiation::Neutron,
        Some(other) => return Err(format!("radiation must be \"xray\" or \"neutron\", got {other:?}")),
    };
    if let Some(p) = req.polariz {
        inst.polariz = p;
    }
    if let Some(uvw) = req.uvw {
        inst.uvw = uvw;
    }
    if let Some([x, y]) = req.xy {
        inst.xyz[0] = x;
        inst.xyz[1] = y;
    }
    if let Some(shl) = req.shl {
        inst.shl = shl;
    }
    Ok(inst)
}

fn kept_structure(handle: u32) -> Result<Structure, String> {
    STRUCTURES.with(|store| {
        let mut store = store.borrow_mut();
        let i = store.1.iter().position(|(h, _)| *h == handle).ok_or_else(|| format!("unknown structure handle {handle}"))?;
        let entry = store.1.remove(i);
        let s = entry.1.clone();
        store.1.push(entry);
        Ok(s)
    })
}

/// Simulate a structure kept by [`structure_info`]. Warns when an X-ray pattern runs past the
/// range in which a pseudo atom's form factor is valid.
pub fn simulate_handle(handle: u32, req: &StructRequest) -> Result<StructSimResult, String> {
    let inst = struct_instrument(req)?;
    let s = kept_structure(handle)?;
    let result = simulate_parsed(&s, &inst, &req.sim, 0.0)?;
    let mut warnings = Vec::new();
    if inst.radiation == Radiation::XRay {
        let s_max = ((req.sim.two_theta_max - inst.zero) / 2.0).to_radians().sin() / inst.lam1;
        let cell = UnitCell::from_structure(&s)?;
        for e in &cell.elements {
            if let Some(limit) = e.valid_s_max().filter(|m| s_max > *m) {
                let tth = 2.0 * (limit * inst.lam1).asin().to_degrees() + inst.zero;
                warnings.push(format!(
                    "pseudo atom {} is valid up to sin θ/λ = {limit:.2} Å⁻¹ (2θ = {tth:.1}°); this pattern reaches {s_max:.2} Å⁻¹",
                    e.name()
                ));
            }
        }
    }
    Ok(StructSimResult { result, warnings })
}

/// Request of [`simulate_structure`] with `radiation: "tof"`.
#[derive(Debug, Clone, Deserialize)]
pub struct TofRequest {
    /// Text of a GSAS-II PNT instrument parameter file.
    pub instprm: String,
    /// Time-of-flight range (µs).
    pub tof_min: f64,
    pub tof_max: f64,
    /// Step as a fraction of the time of flight (ΔT/T).
    pub step: f64,
    #[serde(default = "one")]
    pub lattice_scale: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct TofTick {
    pub hkl: [i32; 3],
    pub tof: f64,
    pub d: f64,
    /// Integrated intensity |F|²·Icorr.
    pub i: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct TofSimResult {
    pub tof: Vec<f64>,
    pub y: Vec<f64>,
    pub ticks: Vec<TofTick>,
}

/// Time-of-flight neutron pattern of a structure kept by [`structure_info`].
pub fn simulate_handle_tof(handle: u32, req: &TofRequest) -> Result<TofSimResult, String> {
    let inst = TofInstrument::from_instprm(&req.instprm)?;
    let (lo, hi, step) = (req.tof_min, req.tof_max, req.step);
    if !(lo.is_finite() && hi.is_finite() && step.is_finite() && 0.0 < lo && lo < hi && 0.0 < step && step <= 0.1) {
        return Err("need 0 < TOF min < TOF max and 0 < step ≤ 0.1".into());
    }
    let scale = req.lattice_scale;
    if !(0.5..=2.0).contains(&scale) {
        return Err("lattice scale must be within 0.5–2".into());
    }
    let intervals = ((hi / lo).ln() / step.ln_1p()).floor();
    if intervals >= MAX_POINTS as f64 {
        return Err(format!("{intervals} points requested; at most {MAX_POINTS}"));
    }
    let x: Vec<f64> = (0..=intervals as i32).map(|i| lo * (1.0 + step).powi(i)).collect();
    let s = kept_structure(handle)?;
    let y = tof::simulate(&s, &inst, &Sample::default(), &x, scale)?;
    let cell = UnitCell::from_structure(&s)?;
    let b = cell.neutron_lengths()?;
    let volume = s.cell.volume() * scale.powi(3);
    let ticks = generate(&s, lo / inst.dif_c / scale, f64::INFINITY)?
        .into_iter()
        .map(|r| {
            let d = r.d * scale;
            let i = cell.f_squared_neutron(r.hkl, d, &b) * r.multiplicity as f64 * inst.lorentz(d) / volume;
            TofTick { hkl: r.hkl, tof: inst.tof(d), d, i }
        })
        .filter(|t| (lo..=hi).contains(&t.tof))
        .collect();
    Ok(TofSimResult { tof: x, y, ticks })
}

/// Largest number of scattering atoms one MD frame may hold.
pub const MAX_MD_ATOMS: usize = 50_000;
/// Largest estimated atoms × reflections product of one MD model. Measured (tools/md_bench.mjs,
/// release WASM in Node): 444_S1 at 5–80° is 1.3e9 and takes 1.9 s, so 3e9 stays under 5 s.
pub const MAX_MD_WORK: f64 = 3.0e9;
/// MD ticks below this fraction of the strongest are left out (a supercell has thousands).
const MD_TICK_FLOOR: f64 = 1e-3;

#[derive(Debug, Clone, Serialize)]
pub struct MdInfo {
    pub frames: usize,
    /// Scattering atoms in frame 0.
    pub atoms: usize,
    pub elements: std::collections::BTreeMap<String, usize>,
    /// a, b, c (Å), α, β, γ (°) of frame 0.
    pub cell: [f64; 6],
    pub dropped_virtual: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MdRequest {
    #[serde(flatten)]
    pub sim: SimRequest,
    #[serde(default = "yes")]
    pub include_h: bool,
    #[serde(default)]
    pub uiso: f64,
}

fn yes() -> bool {
    true
}

pub fn md_info(text: &str) -> Result<MdInfo, String> {
    let frames = crate::gro::count_frames(text)?;
    let f = crate::gro::read_frame(text, 0)?;
    let mut elements = std::collections::BTreeMap::new();
    for a in &f.atoms {
        *elements.entry(a.element.to_string()).or_default() += 1;
    }
    Ok(MdInfo { frames, atoms: f.atoms.len(), elements, cell: f.cell.parameters(), dropped_virtual: f.dropped_virtual })
}

/// The sums are built for this lattice scale (the slider's top), so moving the slider reuses them.
const MD_SCALE_MAX: f64 = 1.03;
/// Largest estimated reflection count of one MD model (memory and peak count, whatever the atoms).
pub const MAX_MD_REFL: f64 = 2.0e6;

thread_local! {
    /// The last MD model, keyed by (text hash, frame, include_h).
    static MD_CACHE: std::cell::RefCell<Option<(u64, MdModel)>> = const { std::cell::RefCell::new(None) };
}

fn md_key(text: &str, frame: usize, include_h: bool) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (text, frame, include_h).hash(&mut h);
    h.finish()
}

fn build_md_model(text: &str, frame: usize, include_h: bool, d0_min: f64) -> Result<MdModel, String> {
    let f = crate::gro::read_frame(text, frame)?;
    let atoms = f.atoms.iter().filter(|a| include_h || a.element != "H").count();
    check_md_work(atoms, f.cell.volume(), d0_min)?;
    MdModel::new(&f, include_h, d0_min)
}

/// Refuse a box that would take too long or too much memory.
pub(crate) fn check_md_work(atoms: usize, volume: f64, d0_min: f64) -> Result<(), String> {
    if atoms > MAX_MD_ATOMS {
        return Err(format!("{atoms} atoms; at most {MAX_MD_ATOMS} are supported"));
    }
    // Reflections in half the reciprocal sphere of radius 1/d_min.
    let n_refl = 2.0 * std::f64::consts::PI / 3.0 * volume / d0_min.powi(3);
    let work = atoms as f64 * n_refl;
    if !(work.is_finite() && work <= MAX_MD_WORK && n_refl <= MAX_MD_REFL) {
        return Err(format!(
            "this box needs about {n_refl:.1e} reflections and {work:.1e} atom-reflection terms \
             (limits {MAX_MD_REFL:.0e} and {MAX_MD_WORK:.0e}); use a smaller box, or trim the pattern file to a lower 2θ max"
        ));
    }
    Ok(())
}

/// Checked instrument and grid of a request.
pub(crate) fn md_setup(req: &MdRequest) -> Result<(Instrument, Vec<f64>), String> {
    let inst = instrument(&req.sim)?;
    let x = grid(&req.sim)?;
    let scale = req.sim.lattice_scale;
    if !(scale.is_finite() && (0.5..=2.0).contains(&scale)) {
        return Err("lattice scale must be within 0.5–2".into());
    }
    if !(req.uiso.is_finite() && (0.0..=MAX_UISO).contains(&req.uiso)) {
        return Err(format!("Uiso must be within 0–{MAX_UISO} Å²"));
    }
    validate(&inst, &Sample::default(), &x, scale)?;
    Ok((inst, x))
}

/// Pattern and ticks of a model.
pub(crate) fn md_result(model: &MdModel, inst: &Instrument, x: Vec<f64>, req: &MdRequest) -> SimResult {
    let scale = req.sim.lattice_scale;
    let peaks = model.peaks(inst.lam1, scale, req.uiso, d_min(inst, &x, scale));
    let volume = model.cell.volume() * scale.powi(3);
    let y = profile_sum(inst, &Sample::default(), &x, volume, peaks.iter().map(|p| (p.d, p.f2_mult)));
    let (lo, hi) = (x[0], x[x.len() - 1]);
    let mut ticks: Vec<Tick> = peaks
        .iter()
        .filter_map(|p| {
            let tth = two_theta(p.d, inst.lam1)? + inst.zero;
            (lo..=hi).contains(&tth).then(|| Tick {
                hkl: p.hkl,
                two_theta: tth,
                d: p.d,
                i: p.f2_mult * icorr(1, tth, effective_polariz(inst), volume),
            })
        })
        .collect();
    let imax = ticks.iter().map(|t| t.i).fold(0.0, f64::max);
    ticks.retain(|t| t.i >= MD_TICK_FLOOR * imax);
    SimResult { two_theta: x, y, ticks }
}

pub fn simulate_md_frame(text: &str, frame: usize, req: &MdRequest) -> Result<SimResult, String> {
    let (inst, x) = md_setup(req)?;
    let scale = req.sim.lattice_scale;
    let d0 = d_min(&inst, &x, scale);
    let key = md_key(text, frame, req.include_h);
    MD_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        let fresh = matches!(&*cache, Some((k, m)) if *k == key && m.d0_min <= d0);
        if !fresh {
            *cache = None;
            let build_d = d0 * (scale / MD_SCALE_MAX).min(1.0);
            *cache = Some((key, build_md_model(text, frame, req.include_h, build_d)?));
        }
        let model = &cache.as_ref().expect("model just built").1;
        Ok(md_result(model, &inst, x, req))
    })
}

pub(crate) fn to_js<T: Serialize>(v: &T) -> Result<JsValue, JsError> {
    // Maps (MdInfo.elements) become plain objects, not JS `Map`s.
    v.serialize(&serde_wasm_bindgen::Serializer::new().serialize_maps_as_objects(true))
        .map_err(|e| JsError::new(&e.to_string()))
}

#[wasm_bindgen(start)]
pub fn start() {
    #[cfg(feature = "console_error_panic_hook")]
    console_error_panic_hook::set_once();
}

#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[wasm_bindgen]
pub fn list_references() -> Result<JsValue, JsError> {
    to_js(&references())
}

#[wasm_bindgen]
pub fn simulate(ref_id: &str, request: JsValue) -> Result<JsValue, JsError> {
    let req: SimRequest = serde_wasm_bindgen::from_value(request).map_err(|e| JsError::new(&e.to_string()))?;
    to_js(&simulate_reference(ref_id, &req).map_err(|e| JsError::new(&e))?)
}

#[wasm_bindgen]
pub fn parse_md(text: &str) -> Result<JsValue, JsError> {
    to_js(&md_info(text).map_err(|e| JsError::new(&e))?)
}

#[wasm_bindgen]
pub fn simulate_md(text: &str, frame: usize, request: JsValue) -> Result<JsValue, JsError> {
    let req: MdRequest = serde_wasm_bindgen::from_value(request).map_err(|e| JsError::new(&e.to_string()))?;
    to_js(&simulate_md_frame(text, frame, &req).map_err(|e| JsError::new(&e))?)
}

#[wasm_bindgen]
pub fn parse_structure(cif_text: &str, block: Option<String>) -> Result<JsValue, JsError> {
    to_js(&structure_info(cif_text, block.as_deref()).map_err(|e| JsError::new(&e))?)
}

/// Pattern of a parsed structure: X-ray or constant-wavelength neutron ([`StructRequest`]), or
/// time-of-flight neutron when `radiation` is "tof" ([`TofRequest`]).
#[wasm_bindgen]
pub fn simulate_structure(handle: u32, request: JsValue) -> Result<JsValue, JsError> {
    if js_sys::Reflect::get(&request, &"radiation".into()).is_ok_and(|r| r == "tof") {
        let req: TofRequest = serde_wasm_bindgen::from_value(request).map_err(|e| JsError::new(&e.to_string()))?;
        return to_js(&simulate_handle_tof(handle, &req).map_err(|e| JsError::new(&e))?);
    }
    let req: StructRequest = serde_wasm_bindgen::from_value(request).map_err(|e| JsError::new(&e.to_string()))?;
    to_js(&simulate_handle(handle, &req).map_err(|e| JsError::new(&e))?)
}

#[wasm_bindgen]
pub fn parse_experimental(text: &str) -> Result<JsValue, JsError> {
    let d: ExpData = expdata::parse(text).map_err(|e| JsError::new(&e))?;
    to_js(&d)
}

/// Recipes `fit_run` can take, as objects: the staged default first, then the checked routines
/// `identify`, `quantify` and `structure`, which have no stage list of their own.
#[wasm_bindgen]
pub fn list_recipes() -> Result<JsValue, JsError> {
    let mut all = vec![hydrate_default()];
    all.extend(crate::refine::routines::recipes());
    to_js(&all)
}

/// The instrument of a project as a GSAS-II `.instprm` file. A sample-derived profile says in its
/// header that it is not a calibrated instrument profile.
#[wasm_bindgen]
pub fn export_instprm(project_json: &str) -> Result<String, JsError> {
    use crate::refine::model::ProfileSource;
    use crate::refine::profile_source::{instprm, SAMPLE_NOTE};
    let p = Project::from_json(project_json).map_err(|e| JsError::new(&e))?;
    let i = &p.histogram.instrument;
    if i.tof.is_some() {
        return Err(JsError::new("a time-of-flight instrument is not written as a constant-wavelength file"));
    }
    let note = match (p.histogram.profile_source, &p.histogram.calibration) {
        (ProfileSource::SampleDerived, _) => SAMPLE_NOTE,
        (ProfileSource::Standard, Some(calibrated)) => calibrated,
        _ => "written by CLAVISXRD",
    };
    Ok(instprm(i, note))
}

/// Keep a fit for a project JSON whose `histogram.data.points` holds the pattern.
#[wasm_bindgen]
pub fn fit_create(project_json: &str) -> Result<u32, JsError> {
    session::create(project_json).map_err(|e| JsError::new(&e))
}

/// Run a recipe (JSON) and return its result. `progress` is called with every cycle, scan point and
/// stage, and may call `fit_cancel`; the call blocks until the run ends.
#[wasm_bindgen]
pub fn fit_run(handle: u32, recipe_json: &str, progress: Option<js_sys::Function>) -> Result<JsValue, JsError> {
    let mut on_event = |e: session::Event| -> Result<(), String> {
        let Some(f) = &progress else { return Ok(()) };
        let event = serde_wasm_bindgen::to_value(&e).map_err(|e| e.to_string())?;
        f.call1(&JsValue::NULL, &event).map(drop).map_err(|e| format!("progress callback: {e:?}"))
    };
    to_js(&session::start(handle, recipe_json, &mut on_event).map_err(|e| JsError::new(&e))?)
}

#[wasm_bindgen]
pub fn fit_cancel(handle: u32) -> Result<(), JsError> {
    session::cancel(handle).map_err(|e| JsError::new(&e))
}

#[wasm_bindgen]
pub fn fit_result(handle: u32) -> Result<JsValue, JsError> {
    to_js(&session::result(handle).map_err(|e| JsError::new(&e))?)
}

#[derive(Debug, Clone, Serialize)]
pub struct ImageInfo {
    pub width: usize,
    pub height: usize,
    pub description: Option<String>,
    pub min: f64,
    pub max: f64,
    pub sum: f64,
}

pub fn image_info(data: &[u8]) -> Result<ImageInfo, String> {
    let im = tiff::parse_tiff(data)?;
    let fold = |f: fn(f64, f64) -> f64| im.pixels.iter().copied().reduce(f).unwrap_or(0.0);
    Ok(ImageInfo {
        width: im.width,
        height: im.height,
        min: fold(f64::min),
        max: fold(f64::max),
        sum: fold(|a, b| a + b),
        description: im.description,
    })
}

/// `controls`: the object of `parse_imctrl` plus the keys of [`image::Controls::from_map`] it lacks.
pub fn integrate_bytes(tif: &[u8], mask: Option<&[u8]>, controls: &str) -> Result<image::Integrated, String> {
    let map = serde_json::from_str(controls).map_err(|e| format!("image controls: {e}"))?;
    let controls = image::Controls::from_map(&map)?;
    let mask = mask.map(bmpmask::parse_bmp_mask).transpose()?;
    image::integrate(&tiff::parse_tiff(tif)?, mask.as_ref(), &controls)
}

/// Size, range and description of a TIFF detector image.
#[wasm_bindgen]
pub fn parse_image(data: &[u8]) -> Result<JsValue, JsError> {
    to_js(&image_info(data).map_err(|e| JsError::new(&e))?)
}

#[wasm_bindgen]
pub fn parse_imctrl(text: &str) -> Result<JsValue, JsError> {
    to_js(&imctrl::parse_imctrl(text).map_err(|e| JsError::new(&e))?)
}

/// 1D patterns from a TIFF image, an optional .bmp mask and image controls (JSON).
#[wasm_bindgen]
pub fn integrate_image(tif: &[u8], mask: Option<Vec<u8>>, controls_json: &str) -> Result<JsValue, JsError> {
    to_js(&integrate_bytes(tif, mask.as_deref(), controls_json).map_err(|e| JsError::new(&e))?)
}

/// A project as a JS object, through its JSON so that both forms hold the same.
pub(crate) fn project_to_js(project: &Project) -> Result<JsValue, JsError> {
    let text = export::to_json(project).map_err(|e| JsError::new(&e))?;
    js_sys::JSON::parse(&text).map_err(|e| JsError::new(&format!("project JSON: {e:?}")))
}

fn read_project(json: &str) -> Result<Project, JsError> {
    Project::from_json(json).map_err(|e| JsError::new(&e))
}

/// A GSAS-II project file as `{project, histograms, warnings}`; `histogram` picks one by name (the
/// first by default).
#[wasm_bindgen]
pub fn parse_gpx(data: &[u8], histogram: Option<String>) -> Result<JsValue, JsError> {
    let out = gpx::read_gpx(data, histogram.as_deref()).map_err(|e| JsError::new(&e))?;
    let result = js_sys::Object::new();
    for (key, value) in
        [("project", project_to_js(&out.project)?), ("histograms", to_js(&out.histograms)?), ("warnings", to_js(&out.warnings)?)]
    {
        js_sys::Reflect::set(&result, &key.into(), &value).map_err(|e| JsError::new(&format!("{e:?}")))?;
    }
    Ok(result.into())
}

/// Check a project object and return its JSON.
#[wasm_bindgen]
pub fn project_to_json(project: JsValue) -> Result<String, JsError> {
    let text = js_sys::JSON::stringify(&project).map_err(|e| JsError::new(&format!("project: {e:?}")))?;
    let text = text.as_string().ok_or_else(|| JsError::new("project: not an object"))?;
    export::to_json(&read_project(&text)?).map_err(|e| JsError::new(&e))
}

/// Check a project JSON and return it as an object.
#[wasm_bindgen]
pub fn project_from_json(json: &str) -> Result<JsValue, JsError> {
    project_to_js(&read_project(json)?)
}

/// Project JSON with "guests", "water" or "both" as pseudo atoms.
#[wasm_bindgen]
pub fn to_pseudo(project_json: &str, which: &str) -> Result<String, JsError> {
    use crate::refine::pseudo::{to_pseudo, Which};
    let which = match which {
        "guests" => Which::Guests,
        "water" => Which::Water,
        "both" => Which::Both,
        other => return Err(JsError::new(&format!("{other}: not guests, water or both"))),
    };
    let out = to_pseudo(&read_project(project_json)?, which).map_err(|e| JsError::new(&e))?;
    export::to_json(&out).map_err(|e| JsError::new(&e))
}

/// CIF of one phase of a project JSON.
#[wasm_bindgen]
pub fn export_cif(project_json: &str, phase: usize) -> Result<String, JsError> {
    export::cif(&read_project(project_json)?, phase).map_err(|e| JsError::new(&e))
}

/// The reflections of every phase of a project JSON with points: `[{phase, rf, rf2, counted,
/// reflections: [{hkl, multiplicity, d, position, f2_obs, f2_calc}]}]`, the R factors in percent.
#[wasm_bindgen]
pub fn reflection_table(project_json: &str) -> Result<JsValue, JsError> {
    let table = export::reflections(&read_project(project_json)?).map_err(|e| JsError::new(&e))?;
    serde_wasm_bindgen::to_value(&table).map_err(|e| JsError::new(&e.to_string()))
}

/// The reflections of every phase of a project JSON with points, as CSV.
#[wasm_bindgen]
pub fn export_reflections(project_json: &str) -> Result<String, JsError> {
    export::reflections_csv(&read_project(project_json)?).map_err(|e| JsError::new(&e))
}

/// The refinement of a project JSON with points as a powder CIF: pattern, agreement factors, and
/// per phase the structure, weight fraction, Bragg R factors and reflections.
#[wasm_bindgen]
pub fn export_powder_cif(project_json: &str) -> Result<String, JsError> {
    export::powder_cif(&read_project(project_json)?).map_err(|e| JsError::new(&e))
}

/// Observed and calculated pattern of a project JSON with points, as CSV.
#[wasm_bindgen]
pub fn export_csv(project_json: &str) -> Result<String, JsError> {
    export::csv(&read_project(project_json)?).map_err(|e| JsError::new(&e))
}

/// Zip with the files and script that build the project in GSAS-II.
#[wasm_bindgen]
pub fn export_bundle(project_json: &str) -> Result<Vec<u8>, JsError> {
    export::bundle(&read_project(project_json)?).map_err(|e| JsError::new(&e))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(lattice_scale: f64, zero_shift: f64) -> SimRequest {
        SimRequest {
            wavelengths: vec![(1.540598, 1.0)],
            two_theta_min: 5.0,
            two_theta_max: 60.0,
            step: 0.02,
            lattice_scale,
            zero_shift,
        }
    }

    #[test]
    fn lists_the_references() {
        let ids: Vec<String> = references().into_iter().map(|r| r.id).collect();
        assert_eq!(ids, ["sI-CH4", "sII-THF", "sH-Xe-NH", "Ih", "TBAB-P-4", "TBPB-Pmma", "CO2-I", "LaB6"]);
    }

    #[test]
    fn lattice_scale_scales_every_tick_d() {
        for id in ["sI-CH4", "sII-THF", "sH-Xe-NH", "Ih"] {
            let a = simulate_reference(id, &req(1.0, 0.0)).unwrap();
            let b = simulate_reference(id, &req(1.01, 0.0)).unwrap();
            let by_hkl: std::collections::HashMap<_, _> = a.ticks.iter().map(|t| (t.hkl, t.d)).collect();
            let mut n = 0;
            for t in &b.ticks {
                if let Some(d0) = by_hkl.get(&t.hkl) {
                    assert!((t.d / d0 - 1.01).abs() <= 1e-9, "{id} {:?}", t.hkl);
                    n += 1;
                }
            }
            assert!(n > 5, "{id}: too few common ticks");
        }
    }

    #[test]
    fn zero_shift_moves_ticks_exactly() {
        let a = simulate_reference("sII-THF", &req(1.0, 0.0)).unwrap();
        let b = simulate_reference("sII-THF", &req(1.0, 0.1)).unwrap();
        let by_hkl: std::collections::HashMap<_, _> = a.ticks.iter().map(|t| (t.hkl, t.two_theta)).collect();
        for t in &b.ticks {
            if let Some(t0) = by_hkl.get(&t.hkl) {
                assert!((t.two_theta - t0 - 0.1).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn bad_requests_are_errors() {
        assert!(simulate_reference("nope", &req(1.0, 0.0)).is_err());
        assert!(simulate_reference("Ih", &req(-1.0, 0.0)).is_err());
        assert!(simulate_reference("Ih", &req(f64::NAN, 0.0)).is_err());
        let mut r = req(1.0, 0.0);
        r.step = 1e-7;
        assert!(simulate_reference("Ih", &r).is_err());
        r = req(1.0, 0.0);
        r.wavelengths.clear();
        assert!(simulate_reference("Ih", &r).is_err());
    }

    /// H-M symbol only (no ops loop), one pseudo atom, one anisotropic site.
    const PMMA: &str = "data_pmma\n_cell_length_a 6\n_cell_length_b 5\n_cell_length_c 7\n_cell_angle_alpha 90\n\
        _cell_angle_beta 90\n_cell_angle_gamma 90\n_symmetry_space_group_name_H-M 'P m m a'\nloop_\n_atom_site_label\n\
        _atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n_atom_site_U_iso_or_equiv\n\
        W1 Wa 0.1 0.2 0.3 0.03\nO1 O 0.25 0 0.4 0.02\nloop_\n_atom_site_aniso_label\n_atom_site_aniso_U_11\n\
        _atom_site_aniso_U_22\n_atom_site_aniso_U_33\n_atom_site_aniso_U_12\n_atom_site_aniso_U_13\n_atom_site_aniso_U_23\n\
        O1 0.02 0.03 0.025 0 0 0\n";

    fn struct_req(radiation: &str, tth_max: f64) -> StructRequest {
        let mut sim = req(1.0, 0.0);
        sim.two_theta_max = tth_max;
        StructRequest { sim, radiation: Some(radiation.into()), polariz: None, uvw: None, xy: None, shl: None }
    }

    #[test]
    fn structure_api_parses_and_simulates() {
        let info = structure_info(PMMA, None).unwrap();
        assert_eq!((info.block.as_str(), info.space_group.as_deref(), info.laue.as_deref()), ("pmma", Some("P m m a"), Some("mmm")));
        assert_eq!(info.atoms.iter().map(|a| a.mult).collect::<Vec<_>>(), [8, 2]);
        assert!(info.atoms[0].uij.is_none() && info.atoms[1].uij.is_some());
        for radiation in ["xray", "neutron"] {
            let out = simulate_handle(info.handle, &struct_req(radiation, 60.0)).unwrap();
            assert!(out.result.y.iter().any(|v| *v > 0.0) && !out.result.ticks.is_empty(), "{radiation}");
            assert!(out.warnings.is_empty(), "{radiation}: {:?}", out.warnings);
        }
        let x = simulate_handle(info.handle, &struct_req("xray", 60.0)).unwrap().result.y;
        let n = simulate_handle(info.handle, &struct_req("neutron", 60.0)).unwrap().result.y;
        assert!(x.iter().zip(&n).any(|(a, b)| (a - b).abs() > 1e-9 * a.abs().max(1.0)), "neutron path ignored");
        // Cu Kα at 2θ = 90° reaches sin θ/λ = 0.46 Å⁻¹, past the pseudo-atom range.
        let w = simulate_handle(info.handle, &struct_req("xray", 90.0)).unwrap().warnings;
        assert!(w.len() == 1 && w[0].contains("Wa"), "{w:?}");
        assert!(simulate_handle(info.handle, &struct_req("neutron", 90.0)).unwrap().warnings.is_empty());
        assert!(simulate_handle(info.handle, &struct_req("gamma", 60.0)).is_err());
    }

    #[test]
    fn time_of_flight_simulation() {
        let instprm = std::fs::read_to_string(format!("{}/fixtures/golden/tof/instrument_pnt.instprm", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let handle = structure_info(PMMA, None).unwrap().handle;
        let r = TofRequest { instprm, tof_min: 2000.0, tof_max: 20000.0, step: 1e-3, lattice_scale: 1.0 };
        let out = simulate_handle_tof(handle, &r).unwrap();
        assert!(out.tof.len() == out.y.len() && *out.tof.last().unwrap() <= 20000.0 + 1e-6);
        let top = out.ticks.iter().max_by(|a, b| a.i.total_cmp(&b.i)).unwrap();
        let near = |t: f64| out.y[out.tof.partition_point(|x| *x < t)];
        assert!(near(top.tof) > 0.1 * out.y.iter().cloned().fold(0.0, f64::max));
        for (bad, what) in [
            (TofRequest { step: 1e-9, ..r.clone() }, "points requested"),
            (TofRequest { step: f64::NAN, ..r.clone() }, "step"),
            (TofRequest { tof_min: 0.0, ..r.clone() }, "TOF min"),
            (TofRequest { lattice_scale: f64::NAN, ..r.clone() }, "lattice scale"),
            (TofRequest { instprm: r.instprm.replace("difC", "dif"), ..r.clone() }, "difC"),
        ] {
            let e = simulate_handle_tof(handle, &bad).unwrap_err();
            assert!(e.contains(what), "{e}");
        }
    }

    #[test]
    fn structure_handles_are_bounded() {
        let first = structure_info(PMMA, Some("pmma")).unwrap().handle;
        for _ in 0..MAX_STRUCTURES {
            structure_info(PMMA, None).unwrap();
        }
        let e = simulate_handle(first, &struct_req("xray", 60.0)).unwrap_err();
        assert!(e.contains("unknown structure handle"), "{e}");
        let e = structure_info(&PMMA.replace("_cell_length_b 5\n", ""), None).unwrap_err();
        assert!(e.contains("_cell_length_b"), "{e}");
        assert!(structure_info(PMMA, Some("nope")).is_err());
    }

    fn md(name: &str) -> String {
        std::fs::read_to_string(format!("{}/fixtures/md/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    #[test]
    fn md_request_defaults_and_info() {
        let r: MdRequest = serde_json::from_str(
            r#"{"wavelengths":[[1.540598,1.0]],"two_theta_min":5,"two_theta_max":40,"step":0.02}"#,
        )
        .unwrap();
        assert!(r.include_h && r.uiso == 0.0 && r.sim.lattice_scale == 1.0);
        let info = md_info(&md("222_S1_inputH2O.gro")).unwrap();
        assert_eq!((info.frames, info.atoms, info.dropped_virtual), (1, 1104, 368));
        assert_eq!(info.elements["O"], 368);
    }

    #[test]
    fn md_simulation_and_limits() {
        let mut r = MdRequest { sim: req(1.0, 0.0), include_h: true, uiso: 0.0 };
        r.sim.two_theta_max = 40.0;
        let out = simulate_md_frame(&md("sI_222.gro"), 0, &r).unwrap();
        let imax = out.ticks.iter().map(|t| t.i).fold(0.0, f64::max);
        assert!(!out.ticks.is_empty() && out.ticks.iter().all(|t| t.i >= MD_TICK_FLOOR * imax));
        assert!(out.y.iter().all(|v| v.is_finite()));
        // The cached path equals the plain structure path (the one matched to GSAS-II).
        for (scale, uiso, h) in [(1.0, 0.0, true), (1.012, 0.01, true), (0.99, 0.02, false)] {
            let text = md("sI_CH4_222.gro");
            let mut q = MdRequest { sim: req(scale, 0.05), include_h: h, uiso };
            q.sim.two_theta_max = 40.0;
            q.sim.wavelengths = vec![(1.540598, 1.0), (1.544426, 0.5)];
            let fast = simulate_md_frame(&text, 0, &q).unwrap().y;
            let f = crate::gro::read_frame(&text, 0).unwrap();
            let s = crate::md::structure_from_frame(&f, h, uiso).unwrap();
            let slow = simulate_parsed(&s, &instrument(&q.sim).unwrap(), &q.sim, 0.0).unwrap().y;
            let top = slow.iter().cloned().fold(0.0, f64::max);
            let worst = fast.iter().zip(&slow).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max) / top;
            assert!(worst < 1e-9, "scale {scale} uiso {uiso} H {h}: max diff {worst:e} of peak");
        }
        // sH: hexagonal equivalents merge within SAME_D; the shift stays invisible.
        let text = md("sH_222.gro");
        let mut q = MdRequest { sim: req(1.0, 0.0), include_h: true, uiso: 0.0 };
        q.sim.two_theta_max = 40.0;
        let fast = simulate_md_frame(&text, 0, &q).unwrap().y;
        let s = crate::md::structure_from_frame(&crate::gro::read_frame(&text, 0).unwrap(), true, 0.0).unwrap();
        let slow = simulate_parsed(&s, &instrument(&q.sim).unwrap(), &q.sim, 0.0).unwrap().y;
        let top = slow.iter().cloned().fold(0.0, f64::max);
        let worst = fast.iter().zip(&slow).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max) / top;
        assert!(worst < 1e-6, "sH merged peaks: max diff {worst:e} of peak");
        // A model built for 2θ ≤ 30° is rebuilt when 40° and a shorter λ need smaller d.
        let text = md("sI_222.gro");
        let mut q = MdRequest { sim: req(0.97, 0.0), include_h: true, uiso: 0.0 };
        q.sim.two_theta_max = 30.0;
        simulate_md_frame(&text, 0, &q).unwrap();
        q.sim.two_theta_max = 40.0;
        q.sim.wavelengths = vec![(1.5, 1.0)];
        let fast = simulate_md_frame(&text, 0, &q).unwrap().y;
        let s = crate::md::structure_from_frame(&crate::gro::read_frame(&text, 0).unwrap(), true, 0.0).unwrap();
        let slow = simulate_parsed(&s, &instrument(&q.sim).unwrap(), &q.sim, 0.0).unwrap().y;
        let top = slow.iter().cloned().fold(0.0, f64::max);
        let worst = fast.iter().zip(&slow).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max) / top;
        assert!(worst < 1e-9, "rebuilt model: max diff {worst:e} of peak");
        r.uiso = 0.5;
        assert!(simulate_md_frame(&md("sI_222.gro"), 0, &r).is_err());
        r.uiso = 0.0;
        assert!(simulate_md_frame(&md("sI_222.gro"), 1, &r).is_err());
        r.sim.lattice_scale = 3.0;
        assert!(simulate_md_frame(&md("sI_222.gro"), 0, &r).is_err());
        // A box far beyond the work bound is refused with a hint, before any reflection is built.
        let mut r = MdRequest { sim: req(1.0, 0.0), include_h: true, uiso: 0.0 };
        r.sim.two_theta_max = 170.0;
        let many: String = (0..40_000)
            .map(|i| format!("{:>5}SOL     OW{:>5}{:8.3}{:8.3}{:8.3}\n", i % 99999, i % 99999, 0.1, 0.2, 0.3))
            .collect();
        let text = format!("big\n{}\n{many}  30.00000  30.00000  30.00000\n", 40_000);
        let e = simulate_md_frame(&text, 0, &r).unwrap_err();
        assert!(e.contains("2θ max"), "{e}");
        // Two atoms in a 10 nm box at 170° (≈4.6e6 reflections) pass the work bound but not the reflection bound.
        let text = "few\n2\n    1SOL     OW    1   0.100   0.200   0.300\n    1SOL     OW    2   0.400   0.200   0.300\n  10.00000  10.00000  10.00000\n";
        let e = simulate_md_frame(text, 0, &r).unwrap_err();
        assert!(e.contains("reflections"), "{e}");
    }
}
