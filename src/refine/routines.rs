// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo
// The step order of the three routines, the structure blocks with their recoveries, the global
// loop and the status classes follow the lab's GSAS-II driver script 0.2.0 (`steps.py`, `pipeline.py`, its default
// recipes; J. Mok and co-workers).

//! The checked routines: `identify` (do these phases explain the pattern?), `quantify` (how much
//! of each?) and `structure` (occupancies, displacement and host positions as well). Each runs a
//! fixed, recorded order of stages on the transaction engine and ends with a status and the
//! reasons for it.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::refine::background::{diagnostics, bragg_mask, initial, Diagnostics, UpdateOpts};
use crate::refine::cages::{check_groups, check_shared, groups, guest_name, host, hydrate_constraints, is_h, occupancy, shared_cages, H_GUEST_U, H_HOST_U};
use crate::refine::engine::{without_held, BackgroundRecord, Engine, Held, Outcome, StageOpts};
use crate::refine::forward::SCALE_FLOOR;
use crate::refine::gates::{convergence_class, given_outside, warnings as limit_warnings, widths_positive, Convergence, HostReference, State, Tracker};
use crate::refine::lebail::LeBail;
use crate::refine::lsq::{refine, Controls, Fit, Observed};
use crate::refine::model::{BackgroundPeak, Constraint, ProfileSource, Project};
use crate::refine::nnls::{constrain_scale_sum, scale_start, ScaleStart};
use crate::refine::params::ParamId;
use crate::refine::profile_source::{run_schedule, start_sample_profile, width_seed, SeedLog};
use crate::refine::quant::weight_fractions;
use crate::refine::recipe::{vary_list, Progress, Run};
use crate::refine::riding::Riding;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Purpose {
    /// Le Bail fit of the candidate phases and a list of the peaks they do not explain.
    Identify,
    /// Phase scales and weight fractions.
    Quantify,
    /// Weight fractions, guest occupancy and displacement, host positions, cells.
    Structure,
    /// Zero, U, V, W, X and Y of the instrument from the pattern of a standard.
    Irf,
}

impl Purpose {
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "identify" => Some(Purpose::Identify),
            "quantify" => Some(Purpose::Quantify),
            "structure" => Some(Purpose::Structure),
            "irf" => Some(Purpose::Irf),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Purpose::Identify => "identify",
            Purpose::Quantify => "quantify",
            Purpose::Structure => "structure",
            Purpose::Irf => "irf",
        }
    }
}

/// The routines as recipes `fit_run` takes: a name, no stages, the default settings.
pub fn recipes() -> Vec<crate::refine::recipe::Recipe> {
    [Purpose::Identify, Purpose::Quantify, Purpose::Structure, Purpose::Irf]
        .map(|p| crate::refine::recipe::Recipe {
            name: p.name().into(),
            stages: Vec::new(),
            max_cycles: Options::default().max_cycles,
            options: Some(Options::default()),
            ..crate::refine::recipe::hydrate_default()
        })
        .to_vec()
}

/// Settings of the routines; the defaults are those of the recipes of the lab's driver script (0.2.0).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Options {
    pub max_cycles: usize,
    /// Chebyshev terms of the background.
    pub background_terms: usize,
    /// log₁₀ λ of the first background estimate; None takes GSAS-II's rule.
    pub log_lambda: Option<f64>,
    pub extract_cycles: usize,
    /// Update the background from the Le Bail model.
    pub background_update: bool,
    pub background_passes: usize,
    /// Cutoff period of the background smooth, degrees.
    pub background_smooth: f64,
    pub background_mask_fwhm: f64,
    /// Turn broad humps into background peaks.
    pub background_peaks: bool,
    /// Smallest relative gain of the Le Bail Rwp for a background update to be kept.
    pub background_min_gain: f64,
    /// A phase with less of the Bragg intensity keeps size and microstrain fixed and is left out
    /// of the joint cell stages; its cell is tried alone, and a trial that does not settle leaves
    /// a note, not a held entry.
    pub minor_phase_share: f64,
    /// A phase with a smaller weight fraction keeps its atoms fixed.
    pub min_weight_fraction: f64,
    pub max_loops: usize,
    /// Loops after which a block that is never adopted is held.
    pub skip_after: usize,
    /// Rwp change (percentage points) over two loops below which the loop stops as a plateau.
    pub rwp_plateau: f64,
    /// Refine the origin and the orientation of guest molecules that are rigid bodies (structure
    /// routine only). Off, the bodies stay where the model has them, as in the lab script.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub refine_orientation: bool,
    /// Refine the Chebyshev terms of the background with the scales once the structure blocks
    /// have run, before the global loop (structure routine only). Off, the background stays the
    /// one estimated under the Le Bail model.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub refine_background: bool,
    /// A cage of one guest whose occupancy a stage asks above 1, with 1 within 3 σ of the asked
    /// value, is fixed at 1 and the stage is run again; the result says so in a note. Off, such
    /// a stage is refused (`cage_theta`), as is every value further above 1 in both cases.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub full_cage_at_one: bool,
    /// A guest atom whose Uiso a stage puts below zero, with zero within 3 σ of the fitted value,
    /// keeps the Uiso it had before that stage for the rest of the routine and the stage is run
    /// again; the result says so in a note. Off, such a stage is refused (`uiso_negative`), as is
    /// every Uiso further below zero, and every negative Uiso of the host, in both cases.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hold_guest_uiso: bool,
    /// `irf`: refine the wavelength in place of the standard's cell, which stays certified.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub free_wavelength: bool,
    /// `irf`: asked for a free cell of the standard. Refused; the field exists so that the
    /// request is answered by name.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub free_cell: bool,
    /// `irf`: intensities from the standard's structure. Off, they are extracted (Le Bail), so
    /// texture or absorption of the standard does not reach the widths.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub structure_intensities: bool,
    /// `irf`: the day of the measurement or of the calibration, for the note of the profile.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calibration_date: Option<String>,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            max_cycles: 30,
            background_terms: 36,
            log_lambda: None,
            extract_cycles: 10,
            background_update: true,
            background_passes: 2,
            background_smooth: 1.2,
            background_mask_fwhm: 1.5,
            background_peaks: true,
            background_min_gain: 0.01,
            minor_phase_share: 0.03,
            min_weight_fraction: 0.10,
            max_loops: 12,
            skip_after: 2,
            rwp_plateau: 0.005,
            refine_orientation: false,
            refine_background: false,
            full_cage_at_one: false,
            hold_guest_uiso: false,
            free_wavelength: false,
            free_cell: false,
            structure_intensities: false,
            calibration_date: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// Every block settled inside its limits. A numerical statement: it is no proof that the
    /// structure is unique or right.
    StableCandidate,
    /// A block is held, a warning stands, or the last call did not settle.
    NeedsReview,
}

/// A peak of the pattern that the fitted phases do not explain.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Unexplained {
    pub two_theta: f64,
    /// (observed − calculated)/σ at its top.
    pub weighted_residual: f64,
}

/// The background at the start and how it was checked.
#[derive(Debug, Clone, Default, Serialize)]
pub struct BackgroundCheck {
    /// The first estimate on the fitted points, for the comparison plot.
    pub initial: Vec<f64>,
    pub updates: Vec<BackgroundRecord>,
    /// The final background against the final model.
    pub diagnostics: Diagnostics,
}

/// What a checked routine reports beside the refined values.
#[derive(Debug, Clone, Serialize)]
pub struct Checked {
    pub purpose: Purpose,
    pub status: Status,
    pub held: Vec<Held>,
    pub warnings: Vec<String>,
    /// How the model was treated, where that differs from what a reader would assume.
    pub notes: Vec<String>,
    pub profile_source: ProfileSource,
    /// Profile values held in the structure stages.
    pub fixed: Vec<(String, f64)>,
    pub background: BackgroundCheck,
    pub unexplained: Vec<Unexplained>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scale_start: Option<ScaleStart>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width_seed: Option<SeedLog>,
    /// Each phase's share of the Le Bail Bragg intensity.
    pub shares: Vec<f64>,
    /// Phases whose profile, and phases whose atoms, stayed fixed because there is too little of them.
    pub minor_profile: Vec<String>,
    pub minor_structure: Vec<String>,
    /// Global loops run and how the loop ended: `stable`, `plateau`, `limit` or empty.
    pub loops: usize,
    pub loop_end: String,
}

fn one(name: impl Into<String>) -> Vec<String> {
    vec![name.into()]
}

fn median(v: &[f64]) -> Option<f64> {
    let mut s = v.to_vec();
    s.sort_by(f64::total_cmp);
    (!s.is_empty()).then(|| if s.len() % 2 == 1 { s[s.len() / 2] } else { 0.5 * (s[s.len() / 2 - 1] + s[s.len() / 2]) })
}

fn update_opts(o: &Options) -> UpdateOpts {
    UpdateOpts { terms: o.background_terms, smooth: o.background_smooth, mask_fwhm: o.background_mask_fwhm, auto_peaks: o.background_peaks, max_relative_rmse: 0.02 }
}

/// Background passes `from..=to`; stops at the first that is not adopted or changes less than 3 σ.
pub(crate) fn background_passes(e: &mut Engine, o: &Options, declared: &[BackgroundPeak], from: usize, to: usize, rec: &mut Checked) -> Result<(), String> {
    if !o.background_update {
        return Ok(());
    }
    let noise = median(&e.obs.w.iter().map(|w| 1.0 / w.sqrt()).collect::<Vec<_>>()).unwrap_or(0.0);
    for k in from..=to {
        let r = e.update_background(k, declared, &update_opts(o), o.background_min_gain, o.extract_cycles)?;
        let stop = !r.accepted || r.max_change < 3.0 * noise;
        rec.background.updates.push(r);
        if stop || e.cancelled {
            break;
        }
    }
    Ok(())
}

/// The Le Bail part of every routine: intensities extracted, cells, the per-phase sample
/// broadening (or the profile itself for a sample-derived one), the background updates and the
/// zero shift. Returns the phases with too little intensity to carry a profile of their own.
fn sample_lebail(e: &mut Engine, o: &Options, declared: &[BackgroundPeak], rec: &mut Checked) -> Result<BTreeSet<usize>, String> {
    let n = e.project.phases.len();
    let names: Vec<String> = e.project.phases.iter().map(|ph| ph.name.clone()).collect();
    let sample = e.project.histogram.profile_source == ProfileSource::SampleDerived;
    let plain = StageOpts::default();
    // From the microstrain an earlier fit left, the cells and the background below end elsewhere and
    // the widths with them: a project that was fitted starts again from the value of a new phase.
    // One that was not keeps the value it was given.
    let given: Vec<f64> = e.project.phases.iter().map(|ph| ph.mustrain.value).collect();
    if e.project.last_fit.is_some() {
        e.project.phases.iter_mut().for_each(|ph| ph.mustrain.value = 1000.0);
    }
    if e.project.phases.iter().all(|ph| !ph.atoms.is_empty()) {
        e.stage("P00_hist_scale", &one("hist_scale"), StageOpts { repeats: 1, recover: false, require_stability: false, ..plain })?;
    }
    e.extract("P01_start_LeBail", 1)?;
    e.extract("P02_LeBail_extract", o.extract_cycles)?;
    let mut minor = BTreeSet::new();
    if sample {
        for p in 0..n {
            e.stage(&format!("P_{}_cell", names[p]), &one(format!("cells@{p}")), plain)?;
        }
        e.stage("P_position_initial", &one("Zero"), plain)?;
        rec.width_seed = Some(width_seed(&mut e.project, e.obs)?);
        e.extract("P_seed_check", o.extract_cycles)?;
        background_passes(e, o, declared, 1, 1, rec)?;
        run_schedule(e)?;
    } else {
        for p in 0..n {
            e.stage(&format!("P_{}_cell_pre", names[p]), &one(format!("cells@{p}")), plain)?;
        }
        background_passes(e, o, declared, 1, 1, rec)?;
        rec.shares = e.lebail.as_mut().expect("Le Bail mode").shares(&e.project)?;
        if n > 1 {
            minor = (0..n).filter(|&p| rec.shares[p] < o.minor_phase_share).collect();
            // A minor phase keeps the profile it was given.
            minor.iter().for_each(|&p| e.project.phases[p].mustrain.value = given[p]);
        }
        for p in 0..n {
            let label = format!("P_{}_cell", names[p]);
            e.stage(&label, &one(format!("cells@{p}")), plain)?;
            if minor.contains(&p) {
                // A cell stage of a minor phase that did not settle keeps its last accepted fit.
                // The phase owns too little of the pattern for that to be a block to review; a
                // value a gate refused stays held. The note is for this stage: where it settled,
                // what the earlier try left open is over.
                let pre = format!("{label}_pre");
                let open = e.held.iter().any(|h| h.code == "unstable" && h.stage == label);
                e.held.retain(|h| !(h.code == "unstable" && (h.stage == label || h.stage == pre)));
                if open {
                    rec.notes.push(format!(
                        "cell of {} cannot be told from the pattern (it holds {:.1} % of the Bragg intensity): kept at its last accepted value",
                        names[p],
                        100.0 * rec.shares[p]
                    ));
                }
                continue;
            }
            e.project.phases[p].mustrain.mix = 0.0;
            e.project.phases[p].size.value = 1.0;
            e.stage(&format!("P_{}_microstrain", names[p]), &one(format!("mustrain@{p}")), plain)?;
            let label = format!("P_{}_size", names[p]);
            let size = e.stage(&label, &one(format!("size@{p}")), plain)?;
            if !size.accepted && !size.skipped {
                // Peaks too sharp to show a size: the checkpoint the stage went back to has the
                // 1 µm set above, and it stays there. That is an answer, not a block to review.
                e.held.retain(|h| h.stage != label);
                rec.notes.push(format!("crystallite size of {} cannot be told from the pattern: kept at 1 µm and fixed", names[p]));
            }
            e.stage(&format!("P_{}_LGmix", names[p]), &one(format!("lgmix@{p}")), plain)?;
        }
    }
    background_passes(e, o, declared, 2, o.background_passes, rec)?;
    let cells: Vec<String> = (0..n).filter(|p| !minor.contains(p)).map(|p| format!("cells@{p}")).collect();
    e.stage("P_position", &one("Zero"), plain)?;
    e.stage("P_cells_confirm", &cells, plain)?;
    e.stage("P_position_confirm", &one("Zero"), plain)?;
    e.stage("P_cells_final", &cells, plain)?;
    rec.minor_profile = minor.iter().map(|&p| names[p].clone()).collect();
    Ok(minor)
}

/// Peaks of the weighted residual above 8 σ, strongest first, at most 25.
fn unexplained(e: &mut Engine) -> Result<Vec<Unexplained>, String> {
    let a = e.lebail.as_mut().ok_or("the review needs the Le Bail model")?.agreement(&e.project, e.obs)?;
    let z: Vec<f64> = (0..e.obs.x.len()).map(|i| (e.obs.y[i] - a.ycalc[i]) * e.obs.w[i].sqrt()).collect();
    let mut out: Vec<Unexplained> = (1..z.len().saturating_sub(1))
        .filter(|&i| z[i] > 8.0 && z[i] >= z[i - 1] && z[i] >= z[i + 1])
        .map(|i| Unexplained { two_theta: e.obs.x[i], weighted_residual: z[i] })
        .collect();
    out.sort_by(|a, b| b.weighted_residual.total_cmp(&a.weighted_residual));
    out.truncate(25);
    Ok(out)
}

/// From extracted intensities back to the structures: Σ phase scales = 1, the scale start, and
/// the scales refined one after the other and then together.
fn rietveld_init(e: &mut Engine, rec: &mut Checked) -> Result<(), String> {
    e.end_lebail();
    constrain_scale_sum(&mut e.project)?;
    if e.project.phases.len() > 1 {
        rec.scale_start = Some(scale_start(&mut e.project, e.obs)?);
    }
    if e.project.histogram.scale < 1e-10 {
        e.project.histogram.scale = 1000.0;
    }
    let s = StageOpts { structural: true, ..StageOpts::default() };
    e.stage("R00_hist_scale", &one("hist_scale"), s)?;
    if e.project.phases.len() > 1 {
        let first = e.stage("R01_phase_scales", &one("phase_scales"), s)?;
        if !first.accepted && !first.skipped {
            e.project.histogram.scale = 1000.0;
            e.stage("R01b_phase_scales_hist1000", &one("phase_scales"), s)?;
            e.stage("R01c_hist_scale", &one("hist_scale"), s)?;
        }
        e.stage("R02_joint_scales", &e.scale_blocks.clone(), s)?;
    }
    Ok(())
}

/// Anisotropic atoms become isotropic at their mean U, so that the displacement blocks can refine
/// them; the hydrate equations are written again for the new atoms.
fn isotropic_atoms(project: &mut Project) -> Result<usize, String> {
    let mut n = 0;
    for a in project.phases.iter_mut().flat_map(|ph| ph.atoms.iter_mut()) {
        if let (true, Some(u)) = (a.adp == "A", a.uij) {
            a.uiso = Some((u[0] + u[1] + u[2]) / 3.0);
            a.uij = None;
            a.adp = "I".into();
            n += 1;
        }
    }
    if n > 0 {
        let atom_term = |v: &String| v.contains("::Afrac:") || v.contains("::AUiso:") || v.contains("::AU");
        project.constraints.retain(|c| !(c.kind == "equation" && c.vars.iter().all(atom_term)));
        let rows = hydrate_constraints(project)?;
        project.constraints.extend(rows);
    }
    Ok(n)
}

/// A histogram scale at its floor has nowhere to go: every stage that would lower it is refused.
/// The size of the largest phase scale moves into it, which keeps the pattern and the ratios. Where
/// that is no way out, because an equation binds the phase scales or the pattern itself is that
/// weak, the histogram scale starts from 1000 and the phase scales stay as they are.
fn lift_scale(project: &mut Project) {
    if project.histogram.scale >= 1e-10 {
        return;
    }
    let largest = project.phases.iter().map(|ph| ph.scale).fold(0.0, f64::max);
    let scale = project.histogram.scale.max(SCALE_FLOOR) * largest;
    let names: Vec<String> = (0..project.phases.len()).map(|p| ParamId::PhaseScale(p).name()).collect();
    let bound = project.constraints.iter().any(|c| c.kind == "equation" && c.vars.iter().any(|v| names.contains(v)));
    if bound || scale < 1e-10 {
        project.histogram.scale = 1000.0;
        return;
    }
    project.histogram.scale = scale;
    project.phases.iter_mut().for_each(|ph| ph.scale = (ph.scale / largest).max(SCALE_FLOOR));
}

/// What the structure stages need beside the engine.
struct Structure {
    riding: Riding,
    /// Phases with guests, and water phases without, that take part.
    guests: Vec<usize>,
    water_only: Vec<usize>,
    names: Vec<String>,
    /// Phases whose guest Uiso is tied across their cages.
    tied: BTreeSet<usize>,
    /// What the recoveries did, for the result.
    notes: Vec<String>,
    /// Origin and orientation of the guest molecules are refined.
    orientation: bool,
}

fn is_water(project: &Project, p: usize) -> bool {
    host(project, p).is_ok_and(|(o, _)| !o.is_empty())
}

fn preflight(e: &mut Engine, rec: &mut Checked) -> Result<Riding, String> {
    let converted = isotropic_atoms(&mut e.project)?;
    if converted > 0 {
        rec.notes.push(format!("{converted} anisotropic atoms converted to Uiso = mean U"));
    }
    for (p, ph) in e.project.phases.iter().enumerate() {
        for (cage, members) in shared_cages(&e.project, p)? {
            let names: Vec<&str> = members.iter().map(|&(k, _)| guest_name(&e.project.cages[k])).collect();
            let full = members.iter().any(|&(k, _)| e.project.cages[k].full);
            rec.notes.push(format!(
                "{} share the cage {cage} of {}; {}",
                names.join(" and "),
                ph.name,
                if full { "their occupancies add up to one" } else { "their sum is free and may not pass one" }
            ));
        }
        let (o, h) = host(&e.project, p)?;
        let count = |idx: &[usize]| idx.iter().map(|&i| ph.atoms[i].mult as f64 * ph.atoms[i].occ).sum::<f64>();
        if !h.is_empty() && (count(&h) - 2.0 * count(&o)).abs() > 1e-3 * count(&o).max(1.0) {
            rec.warnings.push(format!("host water of {}: {:.2} H for {:.2} O per cell, not two to one", ph.name, count(&h), count(&o)));
        }
        if !ph.bodies.is_empty() {
            rec.notes.push(format!("rigid bodies of {} keep their position and orientation", ph.name));
        }
    }
    e.host = Some(HostReference::of(&e.project)?);
    let riding = Riding::of(&e.project)?;
    if !riding.unpaired.is_empty() {
        rec.warnings.push(format!("{} host hydrogens have no oxygen within 1.3 Å and stay where they are", riding.unpaired.len()));
    }
    rec.notes.push("host hydrogens follow their oxygen by its shift; the lab script rebuilds them from the oxygen network".into());
    Ok(riding)
}

/// A guest stage of phase `g`: `F` occupancy, `U` displacement, `FU` both.
fn guest_blocks(g: usize, f: &str, cage: Option<&str>) -> Vec<String> {
    let at = |base: &str| match cage {
        Some(c) => format!("{base}@{g}/{c}"),
        None => format!("{base}@{g}"),
    };
    match f {
        "F" => vec![at("guest_occ")],
        "U" => vec![at("guest_uiso")],
        _ => vec![at("guest_occ"), at("guest_uiso")],
    }
}

/// The guest molecules of phase `g` whose rigid body can be moved or turned: a name for the stage
/// label and the blocks of its origin and orientation.
fn orientation_targets(project: &Project, g: usize) -> Result<Vec<(String, Vec<String>)>, String> {
    let phase = &project.phases[g].name;
    let groups: Vec<_> = project.cages.iter().filter(|c| c.phase == *phase).collect();
    let mut out = Vec::new();
    for c in &groups {
        let target = match &c.guest {
            Some(n) => format!("{}/{n}", c.cage),
            None => c.cage.clone(),
        };
        let blocks = vec![format!("guest_origin@{g}/{target}"), format!("guest_rot@{g}/{target}")];
        if vary_list(project, &blocks)?.is_empty() {
            continue;
        }
        // One guest in two cages is told apart by the cage.
        let twice = groups.iter().filter(|o| guest_name(o) == guest_name(c)).count() > 1;
        out.push((if twice { format!("{}_{}", guest_name(c), c.cage) } else { guest_name(c).to_string() }, blocks));
    }
    Ok(out)
}

/// When the phase-wide guest block does not settle and the phase has several cages, each cage on
/// its own, so that one guest that runs away does not hold the others.
fn per_cage(e: &mut Engine, label: &str, g: usize, f: &str, res: Outcome) -> Result<Outcome, String> {
    // A cage that several guests share is taken one guest at a time, as `LC/N2`.
    let shared = shared_cages(&e.project, g)?;
    let mut cages: Vec<String> = Vec::new();
    for (k, _) in groups(&e.project, g)? {
        let group = &e.project.cages[k];
        let split = group.guest.is_some() && shared.iter().any(|(c, _)| *c == group.cage);
        let target = if split { format!("{}/{}", group.cage, guest_name(group)) } else { group.cage.clone() };
        // A full cage has no occupancy to refine: it gets no stage of its own for that.
        let moves = !e.vary(&guest_blocks(g, f, Some(&target)))?.is_empty();
        if moves && !cages.contains(&target) {
            cages.push(target);
        }
    }
    if res.strict || res.skipped || cages.len() < 2 || e.cancelled {
        return Ok(res);
    }
    e.held.retain(|h| !h.stage.starts_with(label));
    let mut out: Option<Outcome> = None;
    for c in &cages {
        let st = e.rietveld_stage(&format!("{label}@{c}"), &guest_blocks(g, f, Some(c)))?;
        if out.as_ref().is_none_or(|_| !st.strict) {
            out = Some(st);
        }
    }
    Ok(out.expect("at least two cages"))
}

/// One Uiso for the same guest in all its cages: every such atom is set to the median of the
/// valid heavy-atom values (hydrogens at 1.5 times), and the cages are tied by an equation.
fn tie_guest_uiso(project: &mut Project, p: usize) -> Result<bool, String> {
    let max = project.limits.guest_uiso.max.unwrap_or(0.2);
    let mut species: BTreeMap<Vec<String>, Vec<Vec<usize>>> = BTreeMap::new();
    for (k, idx) in groups(project, p)? {
        // One species: the guest's name when the groups carry one, the same atoms otherwise.
        let mut key: Vec<String> = match &project.cages[k].guest {
            Some(name) => vec![format!("guest {name}")],
            None => idx.iter().map(|&i| project.phases[p].atoms[i].element.clone()).collect(),
        };
        key.sort();
        species.entry(key).or_default().push(idx);
    }
    let mut tied = false;
    for cages in species.values().filter(|c| c.len() >= 2) {
        let atoms = &project.phases[p].atoms;
        let heavy = |idx: &[usize]| idx.iter().copied().find(|&i| atoms[i].adp == "I" && !is_h(&atoms[i].element));
        let seeds: Vec<f64> = cages.iter().flatten().filter(|&&i| !is_h(&atoms[i].element)).filter_map(|&i| atoms[i].uiso).filter(|u| *u > 0.0 && *u <= max).collect();
        let (Some(seed), Some(first)) = (median(&seeds), heavy(&cages[0])) else { continue };
        let others: Vec<usize> = cages[1..].iter().filter_map(|c| heavy(c)).collect();
        for &i in cages.iter().flatten() {
            let a = &mut project.phases[p].atoms[i];
            if a.adp == "I" {
                a.uiso = Some(seed * if is_h(&a.element) { H_GUEST_U } else { 1.0 });
            }
        }
        for other in others {
            let vars = vec![ParamId::Uiso(p, first).name(), ParamId::Uiso(p, other).name()];
            if project.constraints.iter().any(|c| c.kind == "equation" && c.vars == vars) {
                tied = true;
                continue;
            }
            project.constraints.push(Constraint {
                kind: "equation".into(),
                vars,
                mults: vec![1.0, -1.0],
                total: Some(0.0),
            });
            tied = true;
        }
    }
    Ok(tied)
}

/// Sentences for the cages whose guest Uiso a fit put above its limit and that ended held at a
/// value inside it, or tied across the cages: their occupancy makes up for the displacement the
/// limit kept out. `over` is the engine's record (phase, atom, largest value asked).
fn uiso_ceiling_warnings(project: &Project, over: &[(usize, usize, f64)], held: &[Held], tied: &BTreeSet<usize>) -> Vec<String> {
    let Some(max) = project.limits.guest_uiso.max else { return Vec::new() };
    let mut out = Vec::new();
    for (p, ph) in project.phases.iter().enumerate() {
        let of_phase = |b: &String| b.strip_prefix("guest_uiso@").is_some_and(|rest| rest.split('/').next().and_then(|q| q.parse().ok()) == Some(p));
        let loop_key = format!("{}:guest_", ph.name);
        let ended_held = held.iter().any(|h| match h.code.as_str() {
            "guest_uiso_max" => h.blocks.iter().any(of_phase),
            "not_adopted" => h.blocks.iter().any(|b| b.strip_prefix(&loop_key).is_some_and(|f| f.contains('U'))),
            _ => false,
        });
        if !(ended_held || tied.contains(&p)) {
            continue;
        }
        let cages: Vec<&crate::refine::model::CageGroup> = project.cages.iter().filter(|g| g.phase == ph.name).collect();
        let mut named: Vec<&str> = Vec::new();
        for &(_, i, asked) in over.iter().filter(|(q, i, _)| *q == p && *i < ph.atoms.len()) {
            let a = &ph.atoms[i];
            let Some(g) = cages.iter().find(|g| g.atoms.contains(&a.label)) else { continue };
            if named.contains(&g.cage.as_str()) {
                continue;
            }
            named.push(&g.cage);
            out.push(format!(
                "cage occupancy of {}/{} ({}) is unreliable: a fit put the guest Uiso of {} at {asked:.3} Å², above its limit of {max} Å², so Uiso stayed at {:.3} Å² and the occupancy makes up for it; if so large a displacement is physical in this cage, raise the limit (limits.guest_uiso.max) and run again",
                ph.name,
                g.cage,
                guest_name(g),
                a.label,
                a.uiso.unwrap_or(f64::NAN)
            ));
        }
        let others: Vec<&str> = cages.iter().map(|g| g.cage.as_str()).filter(|c| !named.contains(c)).collect::<BTreeSet<_>>().into_iter().collect();
        if tied.contains(&p) && !named.is_empty() && !others.is_empty() {
            out.push(format!(
                "guest Uiso of {} is tied across its cages after a fit put it above its limit of {max} Å² in {}: the cage occupancy of {}/{} is unreliable as well",
                ph.name,
                named.join(", "),
                ph.name,
                others.join(&format!(", {}/", ph.name))
            ));
        }
    }
    out
}

/// The sentence for standard uncertainties that are less than the joint Hessian at the end would
/// give: it could not be evaluated, so the σ of the last stage stand in, or it leaves values
/// undetermined (σ from the pseudo-inverse of a singular direction, or 0 for a value without effect).
fn sigma_warning(report: &Result<Fit, String>) -> Option<String> {
    match report {
        Ok(f) => {
            let lost: Vec<&str> = f.singular.iter().chain(&f.no_effect).map(String::as_str).collect();
            (!lost.is_empty()).then(|| {
                format!(
                    "the joint Hessian of the standard uncertainties does not determine {}: their σ are not meaningful and the σ of the other values may be underestimated",
                    lost.join(", ")
                )
            })
        }
        Err(why) => Some(format!(
            "the joint Hessian of the standard uncertainties could not be evaluated ({why}): the σ shown are those of the last stage alone, so values it did not refine have none and the others may be underestimated"
        )),
    }
}

fn guest_stage(e: &mut Engine, s: &mut Structure, label: &str, g: usize, f: &str) -> Result<Outcome, String> {
    if f != "U" {
        let res = e.rietveld_stage(label, &guest_blocks(g, f, None))?;
        return per_cage(e, label, g, f, res);
    }
    let checkpoint = e.project.clone();
    let res = e.rietveld_stage(label, &guest_blocks(g, "U", None))?;
    if res.strict || res.skipped || s.tied.contains(&g) || e.cancelled {
        return Ok(res);
    }
    let res = per_cage(e, label, g, "U", res)?;
    if res.strict || e.cancelled {
        return Ok(res);
    }
    let mut tied = checkpoint.clone();
    if !tie_guest_uiso(&mut tied, g)? {
        return Ok(res);
    }
    // The tied start holds seeded values no gate has seen: it replaces the accepted per-cage
    // result only when the tied stage is accepted.
    let before = (std::mem::replace(&mut e.project, tied), e.held.clone());
    let (held_uiso, notes) = (e.held_uiso.len(), e.notes.len());
    e.held.retain(|h| !h.stage.starts_with(label));
    let out = e.rietveld_stage(&format!("{label}_cages_tied"), &guest_blocks(g, "U", None))?;
    if out.accepted {
        s.tied.insert(g);
    } else if !e.cancelled {
        let refused: Vec<_> = e.held.iter().filter(|h| h.stage.ends_with("_cages_tied")).cloned().collect();
        (e.project, e.held) = before;
        e.held.extend(refused);
        // A Uiso held at a seeded value goes with the seeded start.
        e.held_uiso.truncate(held_uiso);
        e.notes.truncate(notes);
    }
    Ok(out)
}

/// Ice whose O Uiso will not stay positive takes the median of the hydrates' host O, is tried
/// once more, and is fixed there when that fails. Returns whether it ended fixed.
fn ice_uiso(e: &mut Engine, s: &mut Structure, w: usize) -> Result<bool, String> {
    let name = s.names[w].clone();
    let res = e.rietveld_stage(&format!("{name}_host_U"), &one(format!("host_u@{w}")))?;
    let negative = res.error.as_ref().is_some_and(|r| r.code == "uiso_negative");
    if (res.accepted || res.skipped) && !negative {
        return Ok(false);
    }
    let mut seeds = Vec::new();
    for &g in &s.guests {
        let (o, _) = host(&e.project, g)?;
        seeds.extend(o.iter().filter_map(|&i| e.project.phases[g].atoms[i].uiso).filter(|u| *u > 0.0));
    }
    let Some(seed) = median(&seeds) else {
        s.notes.push(format!("Uiso of {name} could not be refined and no hydrate host O gives a value: left as it is"));
        return Ok(true);
    };
    let reseed = |p: &mut Project| -> Result<(), String> {
        let (o, h) = host(p, w)?;
        for (idx, factor) in [(o, 1.0), (h, H_HOST_U)] {
            for i in idx {
                if p.phases[w].atoms[i].adp == "I" {
                    p.phases[w].atoms[i].uiso = Some(seed * factor);
                }
            }
        }
        Ok(())
    };
    reseed(&mut e.project)?;
    let retry = e.stage(&format!("{name}_host_U_reseed_retry"), &one(format!("host_u@{w}")), StageOpts { structural: true, ..StageOpts::default() })?;
    let fixed = !retry.accepted;
    if fixed {
        reseed(&mut e.project)?;
        e.held.retain(|h| !h.stage.starts_with(&format!("{name}_host_U")));
    }
    s.notes.push(format!("Uiso of {name} started again from the hydrates' host O ({seed:.4} Å²){}", if fixed { " and fixed there" } else { "" }));
    Ok(fixed)
}

fn structure_blocks(e: &mut Engine, s: &mut Structure, minor: &BTreeSet<usize>) -> Result<(), String> {
    let n = e.project.phases.len();
    let names = s.names.clone();
    let guests = s.guests.clone();
    for &g in &guests {
        e.rietveld_stage(&format!("S01_{}_guest_F", names[g]), &guest_blocks(g, "F", None))?;
    }
    let host_pass = |e: &mut Engine, tag: &str| -> Result<(), String> {
        let water: Vec<usize> = guests.iter().copied().filter(|&g| is_water(&e.project, g)).collect();
        for g in water {
            for (f, block) in [("X", "host_x"), ("U", "host_u"), ("XU", "host_o")] {
                e.rietveld_stage(&format!("{tag}_{}_host_{f}", names[g]), &one(format!("{block}@{g}")))?;
            }
        }
        Ok(())
    };
    host_pass(e, "S02")?;
    s.riding.follow(&mut e.project)?;
    for &g in &guests {
        for f in ["U", "F", "FU"] {
            guest_stage(e, s, &format!("S04_{}_guest_{f}", names[g]), g, f)?;
        }
    }
    host_pass(e, "S05")?;
    s.riding.follow(&mut e.project)?;
    for &w in &s.water_only.clone() {
        e.rietveld_stage(&format!("S07_{}_host_X", names[w]), &one(format!("host_x@{w}")))?;
        let fixed = ice_uiso(e, s, w)?;
        let (f, block) = if fixed { ("X", "host_x") } else { ("XU", "host_o") };
        e.rietveld_stage(&format!("S07_{}_host_{f}_final", names[w]), &one(format!("{block}@{w}")))?;
    }
    if !s.water_only.is_empty() {
        s.riding.follow(&mut e.project)?;
    }
    if s.orientation {
        for &g in &guests {
            for (who, blocks) in orientation_targets(&e.project, g)? {
                e.rietveld_stage(&format!("S07b_{}_{who}_orientation", names[g]), &blocks)?;
            }
        }
    }
    let cells: Vec<String> = (0..n).filter(|p| !minor.contains(p)).map(|p| format!("cells@{p}")).collect();
    e.rietveld_stage("S09_cells", &cells)?;
    // Not in the lab script: the zero shift and the sample broadening were set against extracted
    // intensities, which give way to a misplaced or misshapen peak. Against the structure they
    // are confirmed once more; on the simulated sI pattern this takes Rwp from 5.52 to the fit
    // of a joint refinement.
    e.rietveld_stage("S10_position", &one("Zero"))?;
    e.rietveld_stage("S10_cells", &cells)?;
    // Zero and cell shift the peaks together; one after the other they creep along that valley.
    let mut both = one("Zero");
    both.extend(cells.iter().cloned());
    e.rietveld_stage("S10_position_cells", &both)?;
    for p in (0..n).filter(|p| !minor.contains(p)) {
        e.rietveld_stage(&format!("S10_{}_microstrain", names[p]), &one(format!("mustrain@{p}")))?;
        e.rietveld_stage(&format!("S10_{}_LGmix", names[p]), &one(format!("lgmix@{p}")))?;
    }
    Ok(())
}

/// Whether a held entry belongs to the stage `label`: the stage itself or one of its recovery
/// stages (`<label>_scales_fixed`, `<label>_split1`, …).
fn of_stage(stage: &str, label: &str) -> bool {
    stage.strip_prefix(label).is_some_and(|rest| rest.is_empty() || rest.starts_with('_'))
}

/// Whether the held entry of `stage` is over once the loop has settled the block with label tail
/// `tail` (`_<phase>_guest_F`, `_<phase>_host_XU`, …): entries of that block from earlier loops
/// (`L<nn>…`) and from the stages before the loop (`S<nn>…`), with their recovery suffixes. An
/// entry of one cage (`…@LC`) is another block and stays, and so does a scale stage that follows
/// the block (`…_hist_scale`, `…_phase_scales`): the scales are confirmed at the end of each loop.
/// The number may carry a letter (`S07b_<phase>_<guest>_orientation`).
fn settled_over(stage: &str, tail: &str) -> bool {
    let numbered = |p: char| stage.starts_with(p) && stage.as_bytes().get(1..3).is_some_and(|d| d.iter().all(u8::is_ascii_digit));
    let rest = stage.get(3..).map(|r| r.strip_prefix(|c: char| c.is_ascii_lowercase()).unwrap_or(r)).and_then(|r| r.strip_prefix(tail));
    (numbered('L') || numbered('S')) && rest.is_some_and(|r| r.is_empty() || (r.starts_with('_') && !r.ends_with("_hist_scale") && !r.ends_with("_phase_scales")))
}

/// The alternating loop: guest displacement and occupancy, host, hydrogens, scales; until two
/// loops in a row change nothing, Rwp stops moving, or the limit of loops.
fn global_loop(e: &mut Engine, s: &mut Structure, o: &Options, rec: &mut Checked) -> Result<(), String> {
    let mut tracker = Tracker::new(vec![]);
    let mut misses: BTreeMap<String, usize> = BTreeMap::new();
    let mut skipped: BTreeSet<String> = BTreeSet::new();
    let mut rwps: Vec<f64> = Vec::new();
    let names = s.names.clone();
    let guests = s.guests.clone();
    for k in 1..=o.max_loops {
        e.step("loop", 4, 4);
        if e.cancelled {
            return Ok(());
        }
        rec.loops = k;
        // Key, phase, kind, and for an orientation the molecule's name and blocks.
        let mut blocks: Vec<(String, usize, &str, Option<(String, Vec<String>)>)> = Vec::new();
        for &g in &guests {
            blocks.extend(["U", "F", "FU"].map(|f| (format!("{}:guest_{f}", names[g]), g, f, None)));
            if is_water(&e.project, g) {
                blocks.push((format!("{}:host_XU", names[g]), g, "host", None));
            }
            if s.orientation {
                for target in orientation_targets(&e.project, g)? {
                    blocks.push((format!("{}:{}_orientation", names[g], target.0), g, "orientation", Some(target)));
                }
            }
        }
        for (key, g, f, molecule) in blocks {
            if skipped.contains(&key) || e.cancelled {
                continue;
            }
            let tail = match (&molecule, f) {
                (Some((who, _)), _) => format!("_{}_{who}_orientation", names[g]),
                (None, "host") => format!("_{}_host_XU", names[g]),
                (None, f) => format!("_{}_guest_{f}", names[g]),
            };
            let label = format!("L{k:02}{tail}");
            let res = match (&molecule, f) {
                (Some((_, blocks)), _) => e.rietveld_stage(&label, blocks)?,
                (None, "host") => e.rietveld_stage(&label, &one(format!("host_o@{g}")))?,
                (None, f) => guest_stage(e, s, &label, g, f)?,
            };
            if res.strict && !e.cancelled {
                e.held.retain(|h| !settled_over(&h.stage, &tail));
            }
            let miss = misses.entry(key.clone()).or_insert(0);
            *miss = if res.strict { 0 } else { *miss + 1 };
            if *miss >= o.skip_after {
                e.held.push(Held { stage: format!("global_loop:{key}"), blocks: vec![key.clone()], code: "not_adopted".into(), reason: format!("not adopted in {} consecutive loops; held at its last valid value", o.skip_after) });
                skipped.insert(key);
            }
        }
        s.riding.follow(&mut e.project)?;
        e.stage(&format!("L{k:02}_scale_confirm"), &e.scale_blocks.clone(), StageOpts { structural: true, ..StageOpts::default() })?;
        if e.cancelled {
            return Ok(());
        }
        let Some(fit) = e.last.as_ref() else { break };
        rwps.push(fit.rwp);
        let done = tracker.push(State { project: e.project.clone(), rwp: fit.rwp, convergence: convergence_class(fit.converged, fit.max_shift_esd) });
        if done {
            rec.loop_end = "stable".into();
            return Ok(());
        }
        let m = rwps.len();
        if m >= 3 && (rwps[m - 1] - rwps[m - 2]).abs().max((rwps[m - 2] - rwps[m - 3]).abs()) < o.rwp_plateau {
            rec.loop_end = "plateau".into();
            // A large structure has hundreds of values still moving; the first few name the kind.
            const NAMED: usize = 6;
            let moving = &tracker.last_reasons;
            let more = if moving.len() > NAMED { format!(" and {} more", moving.len() - NAMED) } else { String::new() };
            let reason = format!("Rwp moved less than {} percentage points over two loops before every value settled ({}{more})", o.rwp_plateau, moving.iter().take(NAMED).cloned().collect::<Vec<_>>().join(", "));
            e.held.push(Held { stage: "global_loop".into(), blocks: vec![], code: "plateau".into(), reason });
            return Ok(());
        }
    }
    rec.loop_end = "limit".into();
    e.held.push(Held { stage: "global_loop".into(), blocks: vec![], code: "loop_limit".into(), reason: format!("two consecutive stable loops not reached in {}", o.max_loops) });
    Ok(())
}

impl Checked {
    fn empty(purpose: Purpose, profile_source: ProfileSource) -> Self {
        Checked {
            purpose,
            status: Status::NeedsReview,
            held: Vec::new(),
            warnings: Vec::new(),
            notes: Vec::new(),
            profile_source,
            fixed: Vec::new(),
            background: BackgroundCheck::default(),
            unexplained: Vec::new(),
            scale_start: None,
            width_seed: None,
            shares: Vec::new(),
            minor_profile: Vec::new(),
            minor_structure: Vec::new(),
            loops: 0,
            loop_end: String::new(),
        }
    }
}

/// Run a checked routine on `project`, which must carry its hydrate constraints and cage groups.
/// On return `project` holds the last accepted values; on an error it is unchanged.
pub fn run_routine(
    project: &mut Project,
    obs: &Observed,
    purpose: Purpose,
    o: &Options,
    progress: &mut dyn FnMut(&Progress) -> bool,
) -> Result<(Run, Checked), String> {
    check_groups(project)?;
    check_shared(project)?;
    if purpose == Purpose::Irf {
        crate::refine::irf::check_standard(project, o)?;
    }
    if let (true, Some(ph)) = (!matches!(purpose, Purpose::Identify | Purpose::Irf), project.phases.iter().find(|ph| ph.atoms.is_empty())) {
        return Err(format!("phase {} has no atoms: fractions need atoms in every phase; a phase without atoms can only be fitted by Le Bail", ph.name));
    }
    let h = &project.histogram;
    if h.instrument.tof.is_some() {
        return Err("the checked routines need a constant-wavelength pattern".into());
    }
    if project.phases.is_empty() {
        return Err("the routine needs at least one phase".into());
    }
    // The staged recipe refines the instrument widths and can leave them negative. Such widths are
    // no calibration to hold: they are taken from the sample instead, and the result says so.
    let unusable = if purpose != Purpose::Irf && h.profile_source == ProfileSource::Instrument { widths_positive(project).err() } else { None };
    let mut start = project.clone();
    if unusable.is_some() {
        start.histogram.profile_source = ProfileSource::SampleDerived;
    }
    if purpose != Purpose::Irf {
        lift_scale(&mut start);
    }
    let sample = start.histogram.profile_source == ProfileSource::SampleDerived && purpose != Purpose::Irf;
    let mut rec = Checked::empty(purpose, start.histogram.profile_source);
    if let Some(why) = unusable {
        rec.notes.push(format!("the instrument widths were not physical, so they were taken from this sample instead; to use a calibration, load its instrument file ({})", why.message));
    }
    if matches!(purpose, Purpose::Quantify | Purpose::Structure) {
        for g in &start.cages {
            rec.warnings.extend(crate::refine::guests::contact_message(&start, &g.phase, guest_name(g), &g.cage, &g.atoms)?);
        }
    }
    let step = crate::refine::background::step_of(&obs.x);
    if sample {
        start_sample_profile(&mut start, step);
        rec.notes.push("no instrument calibration: U, V, W, X and Y were refined on this sample and hold its own broadening; the profile is not transferable".into());
    }
    let declared = start.histogram.background.peaks.clone();
    let first = initial(&obs.x, &obs.y, o.background_terms, o.log_lambda, 0.01, &declared, start.histogram.instrument.shl)?;
    start.histogram.background = first.background;
    let dropped = first.dropped.len();
    {
        let mut fwd = crate::refine::forward::Forward::new(&start, obs.x.clone())?;
        rec.background.initial = fwd.calc(&start)?.ybkg;
    }
    if dropped > 0 {
        rec.notes.push(format!("{dropped} declared background peak(s) left out: their fitted intensity was not positive"));
    }
    let mut e = Engine::new(&start, obs, o.max_cycles, progress);
    e.full_cage_at_one = o.full_cage_at_one;
    e.hold_guest_uiso = o.hold_guest_uiso;
    let parts = match purpose {
        Purpose::Identify => 1,
        Purpose::Quantify => 2,
        Purpose::Structure => 4,
        Purpose::Irf => 1,
    };
    let minor = if purpose == Purpose::Irf {
        e.step("standard", 1, parts);
        crate::refine::irf::run_standard(&mut e, o, &declared, &mut rec)?;
        BTreeSet::new()
    } else {
        e.step("lebail", 1, parts);
        sample_lebail(&mut e, o, &declared, &mut rec)?
    };
    let mut recovery_notes = Vec::new();
    let mut tied_phases = BTreeSet::new();
    match purpose {
        Purpose::Identify => rec.unexplained = unexplained(&mut e)?,
        Purpose::Irf => {}
        Purpose::Quantify => {
            e.step("scales", 2, parts);
            // With a profile taken from the sample no phase was set aside as minor; a phase with a
            // few percent of the intensity still cannot carry a width of its own.
            let mut trace = minor.clone();
            if e.project.histogram.profile_source == ProfileSource::SampleDerived && e.project.phases.len() > 1 {
                if let Some(lebail) = e.lebail.as_mut() {
                    let shares = lebail.shares(&e.project)?;
                    trace.extend((0..shares.len()).filter(|&p| shares[p] < o.minor_phase_share));
                }
            }
            rietveld_init(&mut e, &mut rec)?;
            // Where two phases overlap, extracted intensities fit almost any peak width: the sample
            // broadening of the Le Bail part can be far off, and with it the fractions. Against the
            // structures the widths are held by the intensities, so they are refined once more.
            if e.project.phases.len() > 1 {
                let names: Vec<String> = e.project.phases.iter().map(|ph| ph.name.clone()).collect();
                let before = e.last.as_ref().map(|f| f.rwp);
                for round in 1..=2 {
                    for p in (0..names.len()).filter(|p| !trace.contains(p)) {
                        for (kind, block) in [("microstrain", "mustrain"), ("size", "size")] {
                            let label = format!("R03_{round}_{}_{kind}", names[p]);
                            e.rietveld_stage(&label, &one(format!("{block}@{p}")))?;
                            let held_now = e.held.iter().any(|h| of_stage(&h.stage, &label));
                            if !held_now {
                                // Settled in this round: what the round before held of it is over.
                                let earlier = format!("R03_{}_{}_{kind}", round - 1, names[p]);
                                e.held.retain(|h| !of_stage(&h.stage, &earlier));
                            } else if kind == "size" {
                                // As in the Le Bail part: a size the pattern cannot tell is an
                                // answer, not a block to review. The stage went back to its start.
                                e.held.retain(|h| !of_stage(&h.stage, &label));
                                let note = format!("crystallite size of {} cannot be told against the structures: kept at its last accepted value", names[p]);
                                if !rec.notes.contains(&note) {
                                    rec.notes.push(note);
                                }
                            }
                        }
                    }
                }
                if let (Some(a), Some(b)) = (before, e.last.as_ref().map(|f| f.rwp)) {
                    rec.notes.push(format!("size and microstrain refined once more against the structures: Rwp {a:.3} to {b:.3}"));
                }
            }
        }
        Purpose::Structure if e.cancelled => {}
        Purpose::Structure => {
            e.step("scales", 2, parts);
            rietveld_init(&mut e, &mut rec)?;
            let riding = preflight(&mut e, &mut rec)?;
            let n = e.project.phases.len();
            let fractions = weight_fractions(&e.project, None)?;
            let small: BTreeSet<usize> = if n > 1 { (0..n).filter(|&p| fractions[p].fraction < o.min_weight_fraction).collect() } else { BTreeSet::new() };
            let has_groups = |p: usize| e.project.cages.iter().any(|g| g.phase == e.project.phases[p].name);
            let mut s = Structure {
                riding,
                guests: (0..n).filter(|&p| has_groups(p) && !small.contains(&p)).collect(),
                water_only: (0..n).filter(|&p| !has_groups(p) && !small.contains(&p) && is_water(&e.project, p)).collect(),
                names: e.project.phases.iter().map(|ph| ph.name.clone()).collect(),
                tied: BTreeSet::new(),
                notes: Vec::new(),
                orientation: o.refine_orientation,
            };
            if o.refine_orientation {
                let kept = " keep their position and orientation";
                for note in rec.notes.iter_mut().filter(|n| n.ends_with(kept)) {
                    let bodies = note.strip_suffix(kept).expect("filtered on it").to_string();
                    *note = format!("{bodies}: origin and orientation of the guest molecules are refined; no atom may move more than {} Å from its start or come within {} Å of a host O ({} Å for a hydrogen on O or N)", e.project.limits.guest_shift_max, crate::refine::gates::CONTACT_HEAVY, crate::refine::gates::CONTACT_H);
                }
            }
            rec.minor_structure = small.iter().map(|&p| s.names[p].clone()).collect();
            let fixed_cells: BTreeSet<usize> = small.union(&minor).copied().collect();
            e.step("structure", 3, parts);
            structure_blocks(&mut e, &mut s, &fixed_cells)?;
            if o.refine_background && !e.cancelled {
                let before = e.last.as_ref().map(|f| f.rwp);
                let out = e.rietveld_stage("S09_background", &one("background"))?;
                if let (true, Some(a), Some(b)) = (out.accepted, before, out.rwp) {
                    rec.notes.push(format!("background terms refined with the scales against the structure model: Rwp {a:.3} to {b:.3}"));
                }
            }
            global_loop(&mut e, &mut s, o, &mut rec)?;
            if !s.tied.is_empty() {
                rec.notes.push(format!("guest Uiso tied across the cages of {}", s.tied.iter().map(|&p| s.names[p].clone()).collect::<Vec<_>>().join(", ")));
            }
            recovery_notes = s.notes;
            tied_phases = s.tied;
        }
    }
    rec.notes.extend(recovery_notes);
    rec.notes.extend(e.notes.iter().cloned());
    let cancelled = e.cancelled;
    // A run against the structures that accepted none of their fits would show the Le Bail fit.
    if !cancelled && matches!(purpose, Purpose::Quantify | Purpose::Structure) && e.structural_accepted == 0 {
        if let Some(why) = e.refusal() {
            return Err(why);
        }
    }
    let last = match e.last.clone() {
        Some(fit) => fit,
        None if cancelled => return Err("cancelled before the first stage".into()),
        None => return Err(e.refusal().unwrap_or_else(|| "nothing could be refined".into())),
    };
    let settled = convergence_class(last.converged, last.max_shift_esd) == Convergence::Strict;
    // A stopped run returns the project of its last accepted call, so that the fit belongs to it.
    let mut fitted = if cancelled { e.at_last.clone().unwrap_or_else(|| e.project.clone()) } else { e.project.clone() };
    if o.refine_orientation {
        fitted.phases.iter_mut().flat_map(|ph| &mut ph.bodies).for_each(|b| b.fold_rotation());
        // A molecule that moved may have left or reached a special position. The fit kept each
        // atom's site count; a run that was stopped keeps it too, so that its fit stays its own.
        if !cancelled {
            let changed = crate::refine::guests::recount(&mut fitted)?;
            if !changed.is_empty() {
                rec.notes.push(format!("site counts recounted after the molecules moved, occupancies scaled to keep θ: {}", changed.join(", ")));
            }
        }
    }
    if purpose == Purpose::Irf && !cancelled {
        rec.notes.extend(crate::refine::irf::cell_to_wavelength(&mut fitted, project.phases[0].cell));
        // A width stage that was held left widths of before it: such a profile is a result to look
        // at, not a calibration to carry to a sample.
        let width_held: Vec<&str> = e.held.iter().map(|h| h.stage.as_str()).filter(|s| ["I04", "I05", "I06", "I07"].iter().any(|k| s.starts_with(k))).collect();
        if width_held.is_empty() {
            let note = crate::refine::irf::calibrated_note(&fitted.phases[0].name, o.calibration_date.as_deref());
            fitted.histogram.profile_source = ProfileSource::Standard;
            fitted.histogram.calibration = Some(note.clone());
            rec.profile_source = ProfileSource::Standard;
            rec.notes.push(note);
        } else {
            rec.notes.push(format!("not marked as calibrated: {} held", width_held.join(", ")));
        }
    }
    let (stages, held) = (std::mem::take(&mut e.stages), std::mem::take(&mut e.held));
    let lebail = e.lebail.take();
    let held_uiso = std::mem::take(&mut e.held_uiso);
    let over_limit = std::mem::take(&mut e.over_limit);
    drop(e);

    // σ of everything the routine refined, from one evaluation of the joint Hessian at the end.
    let mut fit = last;
    if purpose == Purpose::Structure && !cancelled {
        let mut blocks: Vec<String> = if fitted.phases.len() > 1 { vec!["hist_scale".into(), "phase_scales".into()] } else { vec!["hist_scale".into()] };
        blocks.extend(["cells", "guest_occ", "guest_uiso", "host_o"].map(String::from));
        if o.refine_orientation {
            blocks.extend(["guest_origin", "guest_rot"].map(String::from));
        }
        // A held Uiso is no refined value: it gets no σ and takes none from the others.
        let report = vary_list(&fitted, &blocks).and_then(|mut vary| {
            without_held(&mut vary, &held_uiso);
            refine(&mut fitted.clone(), obs, &vary, &Controls { max_cyc: 0, ..Controls::default() }, &mut |_| true)
        });
        rec.warnings.extend(sigma_warning(&report));
        if let Ok(f) = report {
            fit = f;
        }
    }
    // The final background against the final model.
    let mut model = match lebail {
        Some(lb) => lb,
        None => LeBail::start(&fitted, obs)?,
    };
    let parts = model.parts(&fitted)?;
    let sigma: Vec<f64> = obs.w.iter().map(|w| 1.0 / w.sqrt()).collect();
    let mask = bragg_mask(&obs.x, &parts.positions, &parts.fwhm, o.background_mask_fwhm);
    rec.background.diagnostics = diagnostics(&obs.x, &obs.y, &sigma, &parts.background, &parts.bragg, &mask, &parts.positions);
    rec.warnings.extend(rec.background.diagnostics.flags.clone());
    rec.warnings.extend(limit_warnings(&fitted));
    rec.warnings.extend(uiso_ceiling_warnings(&fitted, &over_limit, &held, &tied_phases));
    if matches!(purpose, Purpose::Quantify | Purpose::Structure) {
        rec.warnings.extend(given_outside(&fitted));
    }
    let mut occ = occupancy(&fitted, Some(&fit))?;
    // The joint Hessian above counts every guest; the phases left out of the structure stages kept
    // the occupancies they started with.
    occ.not_refined(&rec.minor_structure);
    rec.warnings.extend(occ.warnings.clone());
    let i = &fitted.histogram.instrument;
    rec.fixed = [("U", i.u), ("V", i.v), ("W", i.w), ("X", i.x), ("Y", i.y)].map(|(k, v)| (k.to_string(), v)).to_vec();
    rec.held = held;
    rec.status = if rec.held.is_empty() && rec.warnings.is_empty() && settled && !cancelled && !occ.any_above_one() { Status::StableCandidate } else { Status::NeedsReview };
    let fractions = if matches!(purpose, Purpose::Identify | Purpose::Irf) { Vec::new() } else { weight_fractions(&fitted, Some(&fit))? };
    let converged = rec.status == Status::StableCandidate;
    *project = fitted;
    Ok((Run { stages, fit, occupancy: occ, weight_fractions: fractions, converged, cancelled }, rec))
}

#[cfg(test)]
mod tests {
    use super::{of_stage, settled_over, sigma_warning, uiso_ceiling_warnings};
    use crate::refine::engine::Held;
    use crate::refine::lsq::Fit;
    use crate::refine::model::Project;
    use std::collections::BTreeSet;

    fn fit(singular: &[&str], no_effect: &[&str]) -> Fit {
        Fit {
            names: vec![":0:Scale".into()],
            values: vec![1.0],
            sigma: vec![0.1],
            covariance: vec![vec![0.01]],
            dependent: vec![],
            warnings: vec![],
            no_effect: no_effect.iter().map(|s| s.to_string()).collect(),
            singular: singular.iter().map(|s| s.to_string()).collect(),
            cycles: vec![],
            chisq: 1.0,
            rwp: 5.0,
            rp: 5.0,
            gof: 1.0,
            converged: true,
            aborted: false,
            cancelled: false,
            nobs: 10,
            ycalc: vec![],
            max_shift_esd: 0.0,
        }
    }

    /// σ that may be too small are said: the joint Hessian failed, or it leaves values open.
    #[test]
    fn a_hessian_that_fails_or_leaves_values_open_is_a_warning() {
        assert_eq!(sigma_warning(&Ok(fit(&[], &[]))), None);
        let w = sigma_warning(&Ok(fit(&["0::AUiso:3"], &["0::Afrac:4"]))).unwrap();
        assert!(w.contains("0::AUiso:3, 0::Afrac:4") && w.contains("may be underestimated"), "{w}");
        let w = sigma_warning(&Err("singular matrix".into())).unwrap();
        assert!(w.contains("singular matrix") && w.contains("last stage alone") && w.contains("may be underestimated"), "{w}");
    }

    /// The warning names the cage whose Uiso a fit put above the limit, only when that ended held
    /// or tied, and the other cages of a tie.
    #[test]
    fn a_uiso_over_its_limit_is_named_with_its_cage_when_it_ended_held_or_tied() {
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/golden/refine/syn_si_ch4/start.json");
        let p = Project::from_json(&std::fs::read_to_string(path).unwrap()).unwrap();
        let large = p.phases[0].atoms.iter().position(|a| a.label == "LMC").unwrap();
        let over = [(0, large, 0.31)];
        let held = |code: &str, block: &str| vec![Held { stage: "S04".into(), blocks: vec!["hist_scale".into(), block.into()], code: code.into(), reason: String::new() }];
        let none = BTreeSet::new();
        // Refined inside the limit later on: nothing to say.
        assert!(uiso_ceiling_warnings(&p, &over, &[], &none).is_empty());
        assert!(uiso_ceiling_warnings(&p, &over, &held("uiso_negative", "guest_uiso@0"), &none).is_empty());
        assert!(uiso_ceiling_warnings(&p, &over, &held("guest_uiso_max", "guest_uiso@1/LC"), &none).is_empty(), "another phase");
        assert!(uiso_ceiling_warnings(&p, &[], &held("guest_uiso_max", "guest_uiso@0"), &none).is_empty());
        for held in [held("guest_uiso_max", "guest_uiso@0"), held("guest_uiso_max", "guest_uiso@0/LC"), held("not_adopted", "sI-CH4:guest_FU")] {
            let w = uiso_ceiling_warnings(&p, &over, &held, &none);
            assert_eq!(w.len(), 1, "{w:?}");
            assert!(w[0].contains("cage occupancy of sI-CH4/LC") && w[0].contains("LMC at 0.310 Å²") && w[0].contains("limit of 0.2 Å²") && w[0].contains("unreliable"), "{}", w[0]);
        }
        let w = uiso_ceiling_warnings(&p, &over, &[], &BTreeSet::from([0]));
        assert!(w.len() == 2 && w[1].contains("tied across its cages") && w[1].contains("sI-CH4/SC"), "{w:?}");
        // Without a limit there is no ceiling.
        let mut free = p.clone();
        free.limits.guest_uiso.max = None;
        assert!(uiso_ceiling_warnings(&free, &over, &held("guest_uiso_max", "guest_uiso@0"), &none).is_empty());
    }

    /// A held entry is counted to its stage by the whole label, never by a longer phase name.
    #[test]
    fn a_held_entry_belongs_to_its_stage_and_its_recovery_stages() {
        assert!(of_stage("R03_1_sI_size", "R03_1_sI_size") && of_stage("R03_1_sI_size_scales_fixed", "R03_1_sI_size"));
        assert!(!of_stage("R03_1_sI-CH4_size", "R03_1_sI_size") && !of_stage("R03_2_sI_size", "R03_1_sI_size") && !of_stage("R03_1_sI_sizes", "R03_1_sI_size"));
    }

    /// A block the loop settles takes its held entries with it, those from before the loop too;
    /// another block, one cage of it, or a stage outside the numbered ones does not go.
    #[test]
    fn a_settled_block_ends_its_held_entries() {
        let tail = "_sI_guest_F";
        for gone in ["L01_sI_guest_F", "L02_sI_guest_F_scales_fixed", "S01_sI_guest_F_scales_fixed", "S04_sI_guest_F_scales_fixed_rejoin"] {
            assert!(settled_over(gone, tail), "{gone}");
        }
        for stays in ["S04_sI_guest_FU_scales_fixed", "S04_sI_guest_F@LC_scales_fixed", "L01_sI_guest_F@LC_scales_fixed", "S01_Ih_guest_F", "P_sI_microstrain", "global_loop:sI:guest_F", "L01_sI_guest_F_hist_scale", "L01_sI_guest_F_phase_scales"] {
            assert!(!settled_over(stays, tail), "{stays}");
        }
        // The orientation stage before the loop carries a letter after its number.
        assert!(settled_over("S07b_sI_CH4_orientation", "_sI_CH4_orientation") && !settled_over("S07b_sI_CH4_orientation", "_sI_CO2_orientation"));
        assert!(settled_over("S07_sI_host_XU_final", "_sI_host_XU") && !settled_over("S07_sI_host_X", "_sI_host_XU"));
    }
}
