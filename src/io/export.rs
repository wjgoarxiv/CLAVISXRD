// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! Writers: CIF of a phase, CSV of the fitted pattern, and a bundle from which `make_gpx.py` builds
//! the same project in GSAS-II.

use std::collections::HashMap;

use serde_json::json;

use crate::cif::ueq;
use crate::data::pseudo_data::PSEUDO;
use crate::refine::forward::{peak_position, run_reflections, Forward};
use crate::refine::model::{cell_to_a, laue_ties, Histogram, InstrumentParams, Phase, Project};
use crate::refine::params::{site_basis, ParamId};
use crate::refine::quant::weight_fractions;
use crate::refine::session::observed;
use crate::scatter::Species;
use crate::symmetry::{expand_site, space_group, SymOp};

const MAKE_GPX: &str = include_str!("make_gpx.py");

/// `v` with its standard uncertainty in CIF notation, `1.2340(15)`: two digits of `s` below 20, else
/// one. Every digit of `v` when there is none.
fn with_su(v: f64, s: Option<f64>) -> String {
    let Some(s) = s.filter(|s| s.is_finite() && *s > 0.0) else { return v.to_string() };
    let mut exp = s.log10().floor() as i32;
    let mut digits = s / 10f64.powi(exp);
    if digits < 1.95 {
        exp -= 1;
        digits *= 10.0;
    }
    if exp > 0 {
        let unit = 10f64.powi(exp);
        return format!("{:.0}({:.0})", (v / unit).round() * unit, digits.round() * unit);
    }
    format!("{v:.*}({digits:.0})", -exp as usize)
}

/// A CIF value: bare when it is a plain word, else quoted.
fn word(s: &str) -> String {
    let plain = |c: char| c.is_ascii_alphanumeric() || "+-.*".contains(c);
    if s.starts_with(|c: char| c.is_ascii_alphanumeric()) && s.chars().all(plain) {
        return s.to_string();
    }
    let mut s: String = s.chars().map(|c| if c.is_ascii_graphic() || c == ' ' { c } else { '_' }).collect();
    // Not every reader tells a quoted word from a tag or a keyword.
    if ["_", "data_", "loop_", "save_", "global_", "stop_"].iter().any(|k| s.to_ascii_lowercase().starts_with(k)) {
        s.insert(0, 'x');
    }
    match s.contains('\'') {
        false => format!("'{s}'"),
        true => format!("\"{}\"", s.replace('"', "_")),
    }
}

/// `O-2` as `O2-`, `2H` as `D`.
fn type_symbol(element: &str) -> String {
    let flipped = |sign: char| element.split_once(sign).map(|(el, n)| format!("{el}{n}{sign}"));
    match element {
        "2H" => "D".into(),
        _ => flipped('-').or_else(|| flipped('+')).unwrap_or_else(|| element.to_string()),
    }
}

fn operator(op: &SymOp) -> String {
    let part = |i: usize| {
        let mut s = String::new();
        for (r, axis) in op.rot[i].iter().zip(["x", "y", "z"]) {
            match r {
                0 => {}
                1 if s.is_empty() => s += axis,
                1 => s += &format!("+{axis}"),
                _ => s += &format!("-{axis}"),
            }
        }
        // Translations are twenty-fourths of a cell edge.
        let t = (op.trans[i] * 24.0).round() as i32;
        if t != 0 {
            let g = (1..=24).rev().find(|g| t % g == 0 && 24 % g == 0).unwrap_or(1);
            s += &format!("{}{}/{}", if t > 0 { "+" } else { "-" }, t.abs() / g, 24 / g);
        }
        s
    };
    format!("'{},{},{}'", part(0), part(1), part(2))
}

/// σ of the last refinement by parameter.
fn sigmas(project: &Project) -> HashMap<ParamId, f64> {
    let rows = project.last_fit.iter().flat_map(|f| &f.parameters);
    rows.filter(|p| p.sigma.is_finite() && p.sigma > 0.0).filter_map(|p| Some((ParamId::parse(&p.name).ok()?, p.sigma))).collect()
}

/// σ of a, b, c where the reciprocal metric is diagonal up to fixed angles. Other cells need the
/// covariance of their terms, which the project does not keep.
fn cell_sigma(ph: &Phase, p: usize, s: &HashMap<ParamId, f64>, laue: &str) -> Result<[Option<f64>; 3], String> {
    let ties = laue_ties(laue, &ph.cell);
    if ties.free.iter().any(|&i| i > 2) {
        return Ok([None; 3]);
    }
    let a = cell_to_a(&ph.cell)?;
    Ok([0, 1, 2].map(|k| {
        let root = ties.tied.iter().find(|t| t.0 == k).map_or(k, |t| t.1);
        s.get(&ParamId::A(p, root)).map(|s| ph.cell[k] * s / (2.0 * a[root]))
    }))
}

/// Phase `p` as a CIF data block, with the standard uncertainties of the project's last fit.
pub fn cif(project: &Project, p: usize) -> Result<String, String> {
    let ph = project.phases.get(p).ok_or_else(|| format!("no phase {p}"))?;
    let structure = ph.structure()?;
    let sg = space_group(&ph.space_group).ok_or_else(|| format!("phase {}: unknown space group {:?}", ph.name, ph.space_group))?;
    let s = sigmas(project);
    let su = |id: ParamId| s.get(&id).copied();
    let name: String = ph.name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).collect();
    let mut out = format!("data_{}\n_audit_creation_method CLAVISXRD\n", if name.is_empty() { "phase" } else { &name });
    out += &format!("_pd_phase_name {}\n", word(&ph.name));
    let lengths = cell_sigma(ph, p, &s, sg.laue)?;
    for (k, key) in ["length_a", "length_b", "length_c", "angle_alpha", "angle_beta", "angle_gamma"].iter().enumerate() {
        out += &format!("_cell_{key} {}\n", with_su(ph.cell[k], lengths.get(k).copied().flatten()));
    }
    out += &format!("_cell_volume {}\n", structure.cell.volume());
    out += &format!("_space_group_name_H-M_alt {}\n", word(sg.symbol));
    if sg.number > 0 {
        out += &format!("_space_group_IT_number {}\n", sg.number);
    }
    out += "loop_\n_space_group_symop_operation_xyz\n";
    for op in &structure.ops {
        out += &format!("{}\n", operator(op));
    }
    out += "loop_\n_atom_site_label\n_atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n\
            _atom_site_occupancy\n_atom_site_adp_type\n_atom_site_U_iso_or_equiv\n_atom_site_site_symmetry_multiplicity\n";
    for (i, at) in ph.atoms.iter().enumerate() {
        // A free coordinate carries the ones tied to it by the site.
        let mut var = [0.0; 3];
        for (k, dir) in site_basis(&structure.ops, at.xyz) {
            let s = su(ParamId::Pos(p, i, k)).unwrap_or(0.0);
            (0..3).for_each(|j| var[j] += (dir[j] / dir[k] * s).powi(2));
        }
        let xyz = [0, 1, 2].map(|k| with_su(at.xyz[k], Some(var[k].sqrt())));
        let (kind, u) = match at.uij {
            Some(u) if at.adp == "A" => ("Uani", ueq(&structure.cell, &u).to_string()),
            _ => ("Uiso", with_su(at.uiso.unwrap_or(0.0), su(ParamId::Uiso(p, i)))),
        };
        out += &format!(
            "{} {} {} {} {kind} {u} {}\n",
            word(&at.label),
            word(&type_symbol(&at.element)),
            xyz.join(" "),
            with_su(at.occ, su(ParamId::Frac(p, i))),
            expand_site(&structure.ops, at.xyz, 1e-3).len()
        );
    }
    let mut rows = String::new();
    for (i, at) in ph.atoms.iter().enumerate().filter(|(_, at)| at.adp == "A") {
        let u = at.uij.ok_or_else(|| format!("phase {} atom {}: no Uij", ph.name, at.label))?;
        let u: Vec<String> = u.iter().enumerate().map(|(k, v)| with_su(*v, su(ParamId::Uij(p, i, k)))).collect();
        rows += &format!("{} {}\n", word(&at.label), u.join(" "));
    }
    if !rows.is_empty() {
        out += "loop_\n_atom_site_aniso_label\n";
        for k in ["11", "22", "33", "12", "13", "23"] {
            out += &format!("_atom_site_aniso_U_{k}\n");
        }
        out += &rows;
    }
    Ok(out)
}

/// The points inside the limits with the pattern calculated now: position, observed, calculated,
/// background, difference, σ.
pub fn csv(project: &Project) -> Result<String, String> {
    let obs = observed(&project.histogram)?;
    let c = Forward::new(project, obs.x.clone())?.calc(project)?;
    let first = if project.histogram.instrument.tof.is_some() { "tof" } else { "two_theta" };
    let mut out = format!("{first},obs,calc,bkg,diff,sigma\n");
    for i in 0..obs.x.len() {
        let (o, y) = (obs.y[i], c.ycalc[i]);
        out += &format!("{},{o},{y},{},{},{}\n", obs.x[i], c.ybkg[i], o - y, 1.0 / obs.w[i].sqrt());
    }
    Ok(out)
}

/// One reflection of a phase with the pattern as it is calculated now.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ReflectionRow {
    pub hkl: [i32; 3],
    /// Laue-equivalent indices, Friedel pairs included.
    pub multiplicity: f64,
    /// Å.
    pub d: f64,
    /// Degrees 2θ of Kα1 with the zero and displacement of the histogram, or µs.
    pub position: f64,
    /// |F|² the pattern assigns to the reflection: the calculated one times the profile-weighted
    /// mean of observed over calculated intensity under its peak (Rietveld's partition, GSAS-II's
    /// `GetFobsSq`). Overlapping reflections share the observed intensity as the model does, so
    /// these are biased towards the model.
    pub f2_obs: f64,
    pub f2_calc: f64,
}

/// The reflections of one phase and its Bragg agreement factors.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct PhaseReflections {
    pub phase: String,
    /// Σ|F²obs − F²calc| / ΣF²obs over the reflections with F²obs > 0, percent (GSAS-II's RF²).
    pub rf2: Option<f64>,
    /// Σ|Fobs − Fcalc| / ΣFobs over the same reflections, percent (GSAS-II's RF).
    pub rf: Option<f64>,
    /// How many reflections the two factors count.
    pub counted: usize,
    pub reflections: Vec<ReflectionRow>,
}

/// Every phase's reflections inside the limits with observed and calculated |F|², and the Bragg
/// R factors of each phase. Needs the points of a constant-wavelength pattern.
pub fn reflections(project: &Project) -> Result<Vec<PhaseReflections>, String> {
    let obs = observed(&project.histogram)?;
    let lists = run_reflections(project)?;
    let mut forward = Forward::new(project, obs.x.clone())?;
    let extracted = forward.extract(project, &obs.y)?;
    let mut out = Vec::with_capacity(project.phases.len());
    for (i, ph) in project.phases.iter().enumerate() {
        let calc = forward.intensities(project, i)?;
        let a = cell_to_a(&ph.cell)?;
        let rows: Vec<ReflectionRow> = lists[i]
            .iter()
            .zip(calc.iter().zip(&extracted[i]))
            .map(|(r, (&f2_calc, &f2_obs))| {
                let d = crate::refine::forward::d_from_a(&a, r.hkl);
                ReflectionRow { hkl: r.hkl, multiplicity: r.mult, d, position: peak_position(&project.histogram, d), f2_obs, f2_calc }
            })
            .collect();
        let counted: Vec<&ReflectionRow> = rows.iter().filter(|r| r.f2_obs > 0.0 && r.f2_obs.is_finite() && r.f2_calc.is_finite()).collect();
        let sum2: f64 = counted.iter().map(|r| r.f2_obs).sum();
        let sum1: f64 = counted.iter().map(|r| r.f2_obs.sqrt()).sum();
        let rf2 = (sum2 > 0.0).then(|| 100.0 * counted.iter().map(|r| (r.f2_obs - r.f2_calc).abs()).sum::<f64>() / sum2);
        let rf = (sum1 > 0.0).then(|| 100.0 * counted.iter().map(|r| (r.f2_obs.sqrt() - r.f2_calc.max(0.0).sqrt()).abs()).sum::<f64>() / sum1);
        out.push(PhaseReflections { phase: ph.name.clone(), rf2, rf, counted: counted.len(), reflections: rows });
    }
    Ok(out)
}

/// The reflections of every phase as CSV: phase, h, k, l, multiplicity, d, position, observed and
/// calculated |F|².
pub fn reflections_csv(project: &Project) -> Result<String, String> {
    let first = if project.histogram.instrument.tof.is_some() { "tof" } else { "two_theta" };
    let mut out = format!("phase,h,k,l,multiplicity,d,{first},f2_obs,f2_calc\n");
    for ph in reflections(project)? {
        for r in &ph.reflections {
            out += &format!("{},{},{},{},{},{:.5},{:.4},{:.6e},{:.6e}\n", word(&ph.phase), r.hkl[0], r.hkl[1], r.hkl[2], r.multiplicity, r.d, r.position, r.f2_obs, r.f2_calc);
        }
    }
    Ok(out)
}

/// The refinement as a powder CIF (pdCIF): one block with the agreement factors and the measured,
/// calculated and background pattern, then one block per phase with its structure
/// ([`cif`]), weight fraction, Bragg R factors and reflections. The data names are those of
/// GSAS-II's CIF export. Needs the points of a constant-wavelength pattern.
pub fn powder_cif(project: &Project) -> Result<String, String> {
    let h = &project.histogram;
    if h.instrument.tof.is_some() {
        return Err("the powder CIF is written for constant-wavelength patterns".into());
    }
    let obs = observed(h)?;
    let c = Forward::new(project, obs.x.clone())?.calc(project)?;
    let n = obs.x.len();
    let (mut wd2, mut wy2, mut ad, mut ay) = (0.0, 0.0, 0.0, 0.0);
    for i in 0..n {
        let d = obs.y[i] - c.ycalc[i];
        wd2 += obs.w[i] * d * d;
        wy2 += obs.w[i] * obs.y[i] * obs.y[i];
        ad += d.abs();
        ay += obs.y[i].abs();
    }
    let refined = project.last_fit.as_ref().map_or(0, |f| f.parameters.len());
    let free = n.saturating_sub(refined).max(1) as f64;
    let (rwp, rp, rexp) = ((wd2 / wy2).sqrt(), ad / ay, (free / wy2).sqrt());
    let block = |name: &str| -> String { name.chars().map(|ch| if ch.is_ascii_alphanumeric() || ch == '-' { ch } else { '_' }).collect() };
    let id = block(if project.name.is_empty() { "refinement" } else { &project.name });
    let mut out = format!("data_{id}_pattern\n_audit_creation_method {}\n", word(&format!("CLAVISXRD {}", env!("CARGO_PKG_VERSION"))));
    out += &format!("_pd_block_id {id}_pattern\n_pd_calc_method 'Rietveld Refinement'\n");
    out += &format!("_diffrn_radiation_probe {}\n", if h.instrument.kind == "PXC" { "x-ray" } else { "neutron" });
    match (h.instrument.lam2, h.instrument.i2_i1) {
        (Some(l2), Some(ratio)) => {
            out += &format!("loop_\n_diffrn_radiation_wavelength\n_diffrn_radiation_wavelength_wt\n_diffrn_radiation_wavelength_id\n{} 1.0 1\n{l2} {ratio} 2\n", h.instrument.lam);
        }
        _ => out += &format!("_diffrn_radiation_wavelength {}\n", h.instrument.lam),
    }
    out += &format!("_pd_proc_ls_prof_R_factor {:.5}\n_pd_proc_ls_prof_wR_factor {:.5}\n_pd_proc_ls_prof_wR_expected {:.5}\n", rp, rwp, rexp);
    out += &format!("_refine_ls_goodness_of_fit_all {:.4}\n_refine_ls_number_parameters {refined}\n", (wd2 / free).sqrt());
    out += &format!("_pd_meas_2theta_range_min {:.5}\n_pd_meas_2theta_range_max {:.5}\n_pd_meas_number_of_points {n}\n_pd_proc_number_of_points {n}\n", obs.x[0], obs.x[n - 1]);
    out += "loop_\n_pd_phase_block_id\n";
    for ph in &project.phases {
        out += &format!("{id}_{}\n", block(&ph.name));
    }
    out += "loop_\n_pd_meas_2theta_scan\n_pd_meas_intensity_total\n_pd_calc_intensity_total\n_pd_proc_intensity_bkg_calc\n_pd_proc_ls_weight\n";
    for i in 0..n {
        out += &format!("{:.5} {:.4} {:.4} {:.4} {:.6e}\n", obs.x[i], obs.y[i], c.ycalc[i], c.ybkg[i], obs.w[i]);
    }
    let fractions = weight_fractions(project, None).ok();
    let tables = reflections(project)?;
    for (p, ph) in project.phases.iter().enumerate() {
        // The structure block of the phase, under a name that says which refinement it is of.
        let structure = cif(project, p)?;
        let body = structure.split_once('\n').map_or("", |x| x.1);
        out += &format!("\ndata_{id}_{}\n_pd_block_id {id}_{}\n_pd_block_diffractogram_id {id}_pattern\n", block(&ph.name), block(&ph.name));
        out += body;
        if let Some(f) = fractions.as_ref().and_then(|f| f.get(p)) {
            out += &format!("_pd_phase_mass_% {:.3}\n", 100.0 * f.fraction);
        }
        let t = &tables[p];
        if let Some(r) = t.rf {
            out += &format!("_refine_ls_R_F_factor {:.5}\n", r / 100.0);
        }
        if let Some(r) = t.rf2 {
            out += &format!("_refine_ls_R_Fsqd_factor {:.5}\n", r / 100.0);
        }
        out += &format!("_reflns_number_total {}\n", t.reflections.len());
        if !t.reflections.is_empty() {
            out += "loop_\n_refln_index_h\n_refln_index_k\n_refln_index_l\n_refln_F_squared_meas\n_refln_F_squared_calc\n_refln_d_spacing\n";
            for r in &t.reflections {
                out += &format!("{} {} {} {:.6e} {:.6e} {:.5}\n", r.hkl[0], r.hkl[1], r.hkl[2], r.f2_obs, r.f2_calc, r.d);
            }
        }
    }
    Ok(out)
}

pub fn to_json(project: &Project) -> Result<String, String> {
    serde_json::to_string_pretty(project).map_err(|e| format!("project JSON: {e}"))
}

fn instprm(i: &InstrumentParams) -> Result<String, String> {
    let mut rows: Vec<(String, String)> = vec![("Type".into(), i.kind.clone()), ("Bank".into(), "1".into())];
    let mut put = |k: &str, v: f64| rows.push((k.into(), v.to_string()));
    put("Azimuth", i.azimuth);
    if let Some(t) = &i.tof {
        let map = serde_json::to_value(t).map_err(|e| e.to_string())?;
        for (k, v) in map.as_object().into_iter().flatten() {
            put(k, v.as_f64().ok_or_else(|| format!("instrument {k} is not finite"))?);
        }
    } else {
        match (i.lam2, i.i2_i1) {
            (Some(lam2), Some(ratio)) => {
                put("Lam1", i.lam);
                put("Lam2", lam2);
                put("I(L2)/I(L1)", ratio);
            }
            _ => put("Lam", i.lam),
        }
        for (k, v) in [
            ("Polariz.", i.polariz), ("Zero", i.zero), ("U", i.u), ("V", i.v), ("W", i.w), ("X", i.x), ("Y", i.y), ("Z", i.z),
            ("SH/L", i.shl),
        ] {
            put(k, v);
        }
    }
    Ok(rows.iter().fold("#GSAS-II instrument parameter file\n".to_string(), |s, (k, v)| s + k + ":" + v + "\n"))
}

fn xye(h: &Histogram) -> Result<String, String> {
    let p = h.data.points.as_ref().ok_or("the project has no observed points")?;
    let whole = Histogram { limits: [f64::NEG_INFINITY, f64::INFINITY], ..h.clone() };
    let obs = observed(&whole)?;
    let poisson = || p.intensity.iter().map(|y| y.max(1.0).sqrt()).collect();
    let sigma = p.sigma.clone().unwrap_or_else(poisson);
    let rows = obs.x.iter().zip(&obs.y).zip(&sigma).map(|((x, y), s)| format!("{x} {y} {s}\n"));
    Ok(rows.collect())
}

/// Tables of the pseudo atoms in the project, which GSAS-II does not have.
fn pseudo_tables(project: &Project) -> Result<Option<String>, String> {
    let mut rows = serde_json::Map::new();
    for d in PSEUDO.iter().filter(|d| project.phases.iter().flat_map(|p| &p.atoms).any(|a| a.element == d.symbol)) {
        let mass = Species::resolve(d.symbol)?.0.mass()?;
        rows.insert(d.symbol.into(), json!({ "formula": d.formula, "Z": d.z, "fa": d.fa, "fb": d.fb, "fc": d.fc, "mass": mass }));
    }
    Ok((!rows.is_empty()).then(|| format!("{:#}\n", serde_json::Value::Object(rows))))
}

/// A zip with `phase_<n>.cif`, `data_1.xye`, `inst_1.instprm`, `project.json` and `make_gpx.py`,
/// the script that builds the project in GSAS-II.
pub fn bundle(project: &Project) -> Result<Vec<u8>, String> {
    let mut files = Vec::new();
    for p in 0..project.phases.len() {
        files.push((format!("phase_{}.cif", p + 1), cif(project, p)?));
    }
    files.push(("data_1.xye".into(), xye(&project.histogram)?));
    files.push(("inst_1.instprm".into(), instprm(&project.histogram.instrument)?));
    files.push(("project.json".into(), to_json(project)?));
    if let Some(t) = pseudo_tables(project)? {
        files.push(("pseudo_atoms.json".into(), t));
    }
    files.push(("make_gpx.py".into(), MAKE_GPX.into()));
    Ok(zip(&files.iter().map(|(n, t)| (n.as_str(), t.as_bytes())).collect::<Vec<_>>()))
}

/// CRC-32 (IEEE 802.3), bit by bit.
fn crc32(data: &[u8]) -> u32 {
    !data.iter().fold(!0u32, |crc, &b| {
        (0..8).fold(crc ^ b as u32, |c, _| if c & 1 == 1 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 })
    })
}

/// A zip of stored (uncompressed) files, dated 1980-01-01.
pub fn zip(files: &[(&str, &[u8])]) -> Vec<u8> {
    let (mut out, mut directory) = (Vec::new(), Vec::new());
    for (name, data) in files {
        let mut common = Vec::new();
        // Version 2.0, UTF-8 names, stored, time 0, date 1980-01-01.
        for v in [20u16, 0x0800, 0, 0, 0x21] {
            common.extend(v.to_le_bytes());
        }
        for v in [crc32(data), data.len() as u32, data.len() as u32] {
            common.extend(v.to_le_bytes());
        }
        common.extend((name.len() as u16).to_le_bytes());
        common.extend([0, 0]);
        directory.extend(b"PK\x01\x02\x14\x00");
        directory.extend(&common);
        // No comment, disk 0, no attributes.
        directory.extend([0; 10]);
        directory.extend((out.len() as u32).to_le_bytes());
        directory.extend(name.as_bytes());
        out.extend(b"PK\x03\x04");
        out.extend(&common);
        out.extend(name.as_bytes());
        out.extend(*data);
    }
    let start = out.len() as u32;
    out.extend(&directory);
    out.extend(b"PK\x05\x06\x00\x00\x00\x00");
    for _ in 0..2 {
        out.extend((files.len() as u16).to_le_bytes());
    }
    out.extend((directory.len() as u32).to_le_bytes());
    out.extend(start.to_le_bytes());
    out.extend([0, 0]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cif::parse_cif;
    use crate::io::gpx::read_gpx;
    use crate::refine::model::{LastFit, RefinedValue};
    use std::path::PathBuf;

    fn root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
    }

    fn syn(histogram: Option<&str>) -> Project {
        read_gpx(&std::fs::read(root().join("fixtures/golden/gpx/syn.gpx")).unwrap(), histogram).unwrap().project
    }

    #[test]
    fn standard_uncertainties() {
        for (v, s, want) in [
            (4.502661, 0.000031, "4.50266(3)"),
            (1.23456, 0.0015, "1.2346(15)"),
            (1.23456, 0.00195, "1.235(2)"),
            (0.5, 0.0994, "0.50(10)"),
            (0.5, 0.0996, "0.50(10)"),
            (-12.3456, 1.0, "-12.3(10)"),
            (1234.5, 27.0, "1230(30)"),
            (1234.5, 140.0, "1230(140)"),
            (3.25, 0.0, "3.25"),
            (3.25, f64::NAN, "3.25"),
        ] {
            assert_eq!(with_su(v, Some(s)), want, "{v} {s}");
        }
        assert_eq!(with_su(1.0 / 3.0, None), "0.3333333333333333");
    }

    #[test]
    fn cif_round_trip_is_exact() {
        for ph in syn(None).phases {
            let mut project = syn(None);
            project.last_fit = None;
            project.phases = vec![ph.clone()];
            let text = cif(&project, 0).unwrap();
            let back = parse_cif(&text).unwrap();
            let want = ph.structure().unwrap();
            assert_eq!(back.parameters, ph.cell);
            assert_eq!(back.ops, want.ops);
            assert_eq!(space_group(&back.space_group.unwrap()).unwrap().symbol, space_group(&ph.space_group).unwrap().symbol);
            assert_eq!(back.sites.len(), want.sites.len());
            for (b, w) in back.sites.iter().zip(&want.sites) {
                assert_eq!((&b.label, &b.element, b.frac, b.occupancy, b.u_aniso), (&w.label, &w.element, w.frac, w.occupancy, w.u_aniso));
                if w.u_aniso.is_none() {
                    assert_eq!(b.u_iso, w.u_iso);
                }
            }
            assert!(back.warnings.is_empty(), "{:?}", back.warnings);
        }
    }

    #[test]
    fn operators_of_every_space_group_round_trip() {
        for symbol in ["P 1", "P m -3 n", "F d -3 m", "P 6/m m m", "P 63/m m c", "P m m a", "R -3 m", "I 41/a m d", "P 61"] {
            for op in space_group(symbol).unwrap_or_else(|| panic!("{symbol}")).full_ops() {
                assert_eq!(SymOp::parse(&operator(&op)).unwrap(), op, "{symbol} {}", operator(&op));
            }
        }
    }

    #[test]
    fn cif_values_carry_their_uncertainty() {
        let mut project = syn(None);
        let a = project.phases[0].cell[0];
        let value = |name: &str, sigma: f64| RefinedValue { name: name.into(), value: 0.0, sigma };
        let sigma_a = 2.0 / a.powi(3) * 3e-5;
        let free = project.phases[0].atoms.iter().position(|at| at.element == "O" && at.xyz[0] == at.xyz[1]).expect("O on x,x,x");
        project.phases[0].atoms[free].xyz = [0.18364; 3];
        project.last_fit = Some(LastFit {
            rwp: 5.0,
            gof: None,
            chisq: None,
            nobs: None,
            converged: true,
            parameters: vec![value("0::A0", sigma_a), value(&format!("0::dAx:{free}"), 2.6e-4), value("0::AUiso:0", 3e-3)],
        });
        let text = cif(&project, 0).unwrap();
        for key in ["a", "b", "c"] {
            assert!(text.contains(&format!("_cell_length_{key} {a:.5}(3)\n")), "{text}");
        }
        assert!(text.contains(" 0.1836(3) 0.1836(3) 0.1836(3) "), "{text}");
        assert!(parse_cif(&text).is_ok());
        // Phase 1 keeps every digit.
        assert!(!cif(&project, 1).unwrap().contains('('));
    }

    #[test]
    fn awkward_labels_stay_one_value() {
        let mut project = syn(None);
        project.last_fit = None;
        for (i, label) in ["O 1", "O'a", "O'\"b", "_O", "#1", "O-2", "1\n2", "Loop_"].iter().enumerate() {
            project.phases[0].atoms[i].label = label.to_string();
        }
        project.phases[0].atoms[0].element = "O-2".into();
        project.phases[0].name = "sI (CH4) data_x".into();
        let back = parse_cif(&cif(&project, 0).unwrap()).unwrap();
        assert_eq!(back.sites.len(), project.phases[0].atoms.len());
        assert_eq!(back.sites[0].element, "O-2");
        let labels: Vec<&str> = back.sites[..8].iter().map(|s| s.label.as_str()).collect();
        assert_eq!(labels, ["O 1", "O'a", "O'_b", "x_O", "#1", "O-2", "1_2", "xLoop_"]);
    }

    #[test]
    fn csv_holds_the_fitted_points() {
        for (histogram, first) in [(None, "two_theta"), (Some("PWDR syn tof"), "tof")] {
            let project = syn(histogram);
            let text = csv(&project).unwrap();
            let (head, rows) = text.split_once('\n').unwrap();
            assert_eq!(head, format!("{first},obs,calc,bkg,diff,sigma"));
            let rows: Vec<Vec<f64>> = rows.lines().map(|l| l.split(',').map(|v| v.parse().unwrap()).collect()).collect();
            let obs = observed(&project.histogram).unwrap();
            assert_eq!(rows.len(), obs.x.len());
            for (i, r) in rows.iter().enumerate() {
                assert_eq!((r[0], r[1]), (obs.x[i], obs.y[i]));
                assert!((r[4] - (r[1] - r[2])).abs() < 1e-9 && (r[5] * r[5] * obs.w[i] - 1.0).abs() < 1e-12 && r[3] <= r[2] + 1e-9);
            }
        }
        let mut project = syn(None);
        project.histogram.data.points = None;
        assert!(csv(&project).unwrap_err().contains("points"));
        assert!(bundle(&project).unwrap_err().contains("points"));
    }

    #[test]
    fn project_json_is_lossless() {
        let mut project = syn(None);
        project.histogram.scale = 0.1 + 0.2;
        project.phases[1].scale = f64::MIN_POSITIVE;
        for p in [project, syn(Some("PWDR syn tof"))] {
            let once = Project::from_json(&to_json(&p).unwrap()).unwrap();
            let twice = Project::from_json(&to_json(&once).unwrap()).unwrap();
            // As text, since absent instrument terms are NaN.
            assert!(to_json(&once).unwrap() == to_json(&twice).unwrap());
            assert!(serde_json::to_string(&once.histogram).unwrap() == serde_json::to_string(&p.histogram).unwrap());
            assert_eq!((&once.refine, &once.constraints, &once.last_fit), (&p.refine, &p.constraints, &p.last_fit));
            assert_eq!((once.phases[0].cell, once.phases[0].scale), (p.phases[0].cell, p.phases[0].scale));
        }
    }

    /// Files of a stored zip, read through its central directory.
    fn unzip(z: &[u8]) -> Vec<(String, Vec<u8>)> {
        let u16_at = |i: usize| u16::from_le_bytes(z[i..i + 2].try_into().unwrap()) as usize;
        let u32_at = |i: usize| u32::from_le_bytes(z[i..i + 4].try_into().unwrap()) as usize;
        let end = z.len() - 22;
        assert_eq!(&z[end..end + 4], b"PK\x05\x06");
        let mut at = u32_at(end + 16);
        let mut out = Vec::new();
        for _ in 0..u16_at(end + 10) {
            assert_eq!(&z[at..at + 4], b"PK\x01\x02");
            let (crc, size, name_len, offset) = (u32_at(at + 16), u32_at(at + 20), u16_at(at + 28), u32_at(at + 42));
            let name = String::from_utf8(z[at + 46..at + 46 + name_len].to_vec()).unwrap();
            assert_eq!(&z[offset..offset + 4], b"PK\x03\x04");
            let start = offset + 30 + u16_at(offset + 26) + u16_at(offset + 28);
            let data = z[start..start + size].to_vec();
            assert_eq!(crc32(&data) as usize, crc);
            out.push((name, data));
            at += 46 + name_len;
        }
        assert_eq!(at, end);
        out
    }

    #[test]
    fn bundle_holds_the_project() {
        assert_eq!(crc32(b"123456789"), 0xcbf4_3926);
        let project = syn(None);
        let files = unzip(&bundle(&project).unwrap());
        let names: Vec<&str> = files.iter().map(|f| f.0.as_str()).collect();
        assert_eq!(names, ["phase_1.cif", "phase_2.cif", "data_1.xye", "inst_1.instprm", "project.json", "make_gpx.py"]);
        let text = |k: usize| std::str::from_utf8(&files[k].1).unwrap();
        assert_eq!(crate::expdata::parse(text(2)).unwrap().intensity, project.histogram.data.points.as_ref().unwrap().intensity);
        assert!(text(3).contains("\nSH/L:0.002\n"));
        assert_eq!(serde_json::from_str::<Project>(text(4)).unwrap(), project);
        let mut pseudo = project.clone();
        pseudo.phases[0].atoms[0].element = "Wa".into();
        assert!(unzip(&bundle(&pseudo).unwrap()).iter().any(|f| f.0 == "pseudo_atoms.json"));
        let tof = syn(Some("PWDR syn tof"));
        let files = unzip(&bundle(&tof).unwrap());
        let inst = crate::tof::TofInstrument::from_instprm(std::str::from_utf8(&files[2].1).unwrap()).unwrap();
        assert_eq!(Some(inst), tof.histogram.instrument.tof);
    }
}
