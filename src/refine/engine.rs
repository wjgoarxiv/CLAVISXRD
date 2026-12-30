// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo
// The stage transaction, its split-and-rejoin recovery and the scale policy of a Rietveld stage
// follow the lab's GSAS-II driver script 0.2.0 (`engine.py`; J. Mok and co-workers).

//! Stage runner of the checked routines. Every least-squares call is a transaction: keep a
//! checkpoint, refine, judge the result at the gates, and keep it or go back. A stage repeats
//! until two consecutive calls change nothing; a stage that cannot settle is split into its
//! blocks, and a block that still fails is held and named in the result.

use serde::Serialize;

use crate::refine::background::{update, Diagnostics, Pattern, UpdateOpts, OVER_SUBTRACTION};
use crate::refine::cages::{guests, is_h};
use crate::refine::constraints::ConstraintMap;
use crate::refine::gates::{convergence_class, theta_limit, uiso_floor, validate, Check, HostReference, Reject, State, Tracker};
use crate::refine::lebail::LeBail;
use crate::refine::lsq::{refine, Controls, Cycle, Fit, Observed};
use crate::refine::model::{BackgroundPeak, Project};
use crate::refine::params::{Inst, ParamId};
use crate::refine::profile_source::check_combination;
use crate::refine::recipe::{vary_list, Progress, StageCheck, StageRow};

/// A block that could not be refined to a settled, physical result; its values are the last
/// accepted ones.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Held {
    pub stage: String,
    pub blocks: Vec<String>,
    /// Gate code, or `unstable` when the stage never settled.
    pub code: String,
    pub reason: String,
}

#[derive(Debug, Clone, Copy)]
pub struct StageOpts {
    /// Most least-squares calls of the stage.
    pub repeats: usize,
    /// Repeat until two consecutive calls change nothing.
    pub require_stability: bool,
    /// Split a stage of several blocks that does not settle, then run it once more whole.
    pub recover: bool,
    /// Apply the atom gates.
    pub structural: bool,
    /// Profile stage: Rwp has to hold to 0.001 instead of 0.002 percentage points.
    pub profile: bool,
    /// The phase is a standard: its many sharp peaks over a wide range tell the width terms
    /// apart, so terms that are forbidden together on a sample may be refined in one call.
    pub standard: bool,
}

impl Default for StageOpts {
    fn default() -> Self {
        StageOpts { repeats: 12, require_stability: true, recover: true, structural: false, profile: false, standard: false }
    }
}

/// A guest Uiso that a fit put just below zero.
struct NearZero {
    phase: usize,
    atom: usize,
    asked: f64,
    sigma: f64,
    /// The refined value it is, or follows through a constraint: index into `Fit::names`.
    param: usize,
    own: bool,
}

/// What a refused fit leaves to try the stage again without: the cages it put just above 1
/// (group, θ, σ) and the guest Uiso it put just below zero.
#[derive(Default)]
struct Relief {
    cages: Vec<(usize, f64, f64)>,
    uiso: Vec<NearZero>,
}

/// How a stage ended.
#[derive(Debug, Clone, Default)]
pub struct Outcome {
    pub accepted: bool,
    pub strict: bool,
    pub error: Option<Reject>,
    /// Nothing in the blocks can be refined in this project; no call was made.
    pub skipped: bool,
    pub rwp: Option<f64>,
}

pub struct Engine<'a, 'b> {
    pub project: Project,
    pub obs: &'a Observed,
    pub controls: Controls,
    /// Present while intensities are extracted instead of calculated from the structures.
    pub lebail: Option<LeBail>,
    pub held: Vec<Held>,
    pub stages: Vec<StageRow>,
    /// The last accepted call.
    pub last: Option<Fit>,
    /// The project as that call left it. Steps between stages (a scale start, a reseeded Uiso)
    /// change the project without a fit; a run stopped right after one goes back to this.
    pub at_last: Option<Project>,
    pub cancelled: bool,
    /// Cells of the input model, for the drift gate.
    pub start_cells: Vec<[f64; 6]>,
    /// The project as the run was given it, for the atom gates.
    start: Project,
    /// Accepted calls that applied the atom gates: fits against the structures.
    pub structural_accepted: usize,
    /// Refused calls by gate code: against the structures or not, how many, and the first message.
    refused: Vec<(bool, Reject, usize)>,
    /// Host O sites at the start of the structure stages.
    pub host: Option<HostReference>,
    /// Scale blocks a structure stage is tried with: the histogram scale and, in a project of
    /// several phases whose scales sum to 1, the phase scales.
    pub scale_blocks: Vec<String>,
    /// Fix a cage at 1 and run the stage again when a fit asks it above 1 within 3 σ.
    pub full_cage_at_one: bool,
    /// Hold a guest Uiso and run the stage again when a fit puts it below zero within 3 σ.
    pub hold_guest_uiso: bool,
    /// The guest Uiso held for the rest of this run: phase and atom.
    pub(super) held_uiso: Vec<(usize, usize)>,
    /// What the engine did on its own account (a cage fixed at 1, a Uiso held), for the result.
    pub notes: Vec<String>,
    /// Guest Uiso a refused fit put above their limit: phase, atom and the largest value asked, Å².
    pub(super) over_limit: Vec<(usize, usize, f64)>,
    progress: &'a mut (dyn FnMut(&Progress) -> bool + 'b),
}

/// Takes the Uiso of the held atoms (phase, atom) out of a list of values to refine.
pub(super) fn without_held(vary: &mut Vec<ParamId>, held: &[(usize, usize)]) {
    vary.retain(|v| !matches!(v, ParamId::Uiso(p, i) if held.contains(&(*p, *i))));
}

impl<'a, 'b> Engine<'a, 'b> {
    pub fn new(project: &Project, obs: &'a Observed, max_cycles: usize, progress: &'a mut (dyn FnMut(&Progress) -> bool + 'b)) -> Self {
        Engine {
            project: project.clone(),
            obs,
            controls: Controls { max_cyc: max_cycles, ..Controls::default() },
            lebail: None,
            held: Vec::new(),
            stages: Vec::new(),
            last: None,
            at_last: None,
            cancelled: false,
            start_cells: project.phases.iter().map(|ph| ph.cell).collect(),
            start: project.clone(),
            structural_accepted: 0,
            refused: Vec::new(),
            host: None,
            scale_blocks: match project.phases.len() {
                0 | 1 => vec!["hist_scale".into()],
                _ => vec!["hist_scale".into(), "phase_scales".into()],
            },
            full_cage_at_one: false,
            hold_guest_uiso: false,
            held_uiso: Vec::new(),
            notes: Vec::new(),
            over_limit: Vec::new(),
            progress,
        }
    }

    /// The cages of one guest that `fit` put above 1 with 1 inside 3 σ: index of the group, θ, σ.
    /// Empty when any cage lies further above 1, so that such a fit stays refused as a whole.
    fn cages_near_full(&self, fit: &Fit) -> Vec<(usize, f64, f64)> {
        let mut near = Vec::new();
        for (n, g) in self.project.cages.iter().enumerate() {
            let Some(p) = self.project.phases.iter().position(|ph| ph.name == g.phase) else { continue };
            let Some(i) = self.project.phases[p].atoms.iter().position(|a| g.atoms.first() == Some(&a.label)) else { continue };
            let a = &self.project.phases[p].atoms[i];
            let per = a.mult as f64 / g.cages_per_cell;
            let theta = per * a.occ;
            if theta <= theta_limit(Some(&self.start), &[g]) {
                continue;
            }
            let alone = !self.project.cages.iter().any(|o| !std::ptr::eq(o, g) && o.phase == g.phase && o.cage == g.cage);
            let id = crate::refine::params::ParamId::Frac(p, i).name();
            let sigma = fit.names.iter().position(|v| *v == id).map(|k| fit.sigma[k]).or_else(|| fit.dependent.iter().find(|d| d.name == id).map(|d| d.sigma)).map(|s| per * s);
            match sigma {
                // `per` below 1 would need an atom occupancy above 1 to reach θ = 1.
                Some(s) if alone && per >= 1.0 && s.is_finite() && s > 0.0 && theta - 1.0 <= 3.0 * s => near.push((n, theta, s)),
                _ => return Vec::new(),
            }
        }
        near
    }

    /// The values of `blocks` without the guest Uiso this run holds.
    pub(super) fn vary(&self, blocks: &[String]) -> Result<Vec<ParamId>, String> {
        let mut vary = vary_list(&self.project, blocks)?;
        without_held(&mut vary, &self.held_uiso);
        Ok(vary)
    }

    /// The guest atoms whose isotropic Uiso `fit` put below zero with zero inside 3 σ. Empty when
    /// any negative Uiso is further below, has no σ, belongs to the host or is held already, so
    /// that such a fit stays refused as a whole.
    fn uiso_near_zero(&self, fit: &Fit) -> Vec<NearZero> {
        let mut near = Vec::new();
        for (p, ph) in self.project.phases.iter().enumerate() {
            let Ok(guest) = guests(&self.project, p) else { return Vec::new() };
            for (i, a) in ph.atoms.iter().enumerate() {
                let Some(asked) = a.uiso.filter(|u| a.adp == "I" && !(*u >= uiso_floor(Some(&self.start), p, i))) else { continue };
                let id = ParamId::Uiso(p, i).name();
                let (sigma, param, own) = match fit.names.iter().position(|v| *v == id) {
                    Some(k) => (fit.sigma[k], k, true),
                    None => match fit.dependent.iter().find(|d| d.name == id).and_then(|d| Some((d.sigma, d.gradient.first()?.0, false))) {
                        Some(tied) => tied,
                        None => return Vec::new(),
                    },
                };
                if !(guest.contains(&i) && !self.held_uiso.contains(&(p, i)) && asked.is_finite() && sigma.is_finite() && sigma > 0.0 && -asked <= 3.0 * sigma) {
                    return Vec::new();
                }
                near.push(NearZero { phase: p, atom: i, asked, sigma, param, own });
            }
        }
        near
    }

    /// Take the Uiso of an atom, back at its value from before the stage, out of every later
    /// stage of this run. `note` is the number of Uiso tied to it, or `None` for an atom whose
    /// Uiso follows another one that has the note.
    fn hold_uiso(&mut self, n: &NearZero, note: Option<usize>) {
        self.held_uiso.push((n.phase, n.atom));
        let Some(tied) = note else { return };
        let (ph, a) = (&self.project.phases[n.phase], &self.project.phases[n.phase].atoms[n.atom]);
        let with = if tied > 0 { format!(", with the {tied} Uiso tied to it") } else { String::new() };
        self.notes.push(format!("Uiso of {} in {} held at {:.4}{with}: the fit asked for {:.4} ± {:.4}", a.label, ph.name, a.uiso.unwrap_or(f64::NAN), n.asked, n.sigma));
    }

    /// Put the atoms of cage group `n` at θ = 1 and mark the cage as filled, which takes its
    /// occupancy out of every later vary list.
    fn fix_at_one(&mut self, n: usize, asked: f64, sigma: f64) {
        let g = self.project.cages[n].clone();
        let Some(ph) = self.project.phases.iter_mut().find(|ph| ph.name == g.phase) else { return };
        let Some(first) = ph.atoms.iter().find(|a| g.atoms.first() == Some(&a.label)) else { return };
        let now = first.mult as f64 * first.occ / g.cages_per_cell;
        if now > 0.0 {
            ph.atoms.iter_mut().filter(|a| g.atoms.contains(&a.label)).for_each(|a| a.occ /= now);
        }
        self.project.cages[n].full = true;
        self.notes.push(format!("θ of {} in {} fixed at 1: the fit asked for {asked:.3} ± {sigma:.3}", g.cage, g.phase));
    }

    /// Remember the guest Uiso that the fit just refused moved above their limit; `before` is the
    /// project that fit started from.
    fn note_over_limit(&mut self, before: &Project) {
        let Some(max) = self.project.limits.guest_uiso.max else { return };
        for (p, ph) in self.project.phases.iter().enumerate() {
            for i in guests(&self.project, p).unwrap_or_default() {
                let a = &ph.atoms[i];
                let was = before.phases.get(p).and_then(|b| b.atoms.get(i)).and_then(|b| b.uiso);
                let Some(u) = a.uiso.filter(|u| a.adp == "I" && !is_h(&a.element) && *u > max && was != Some(*u)) else { continue };
                match self.over_limit.iter_mut().find(|(q, j, _)| (*q, *j) == (p, i)) {
                    Some(seen) => seen.2 = seen.2.max(u),
                    None => self.over_limit.push((p, i, u)),
                }
            }
        }
    }

    /// Tell the caller something happened; a false answer stops the run at the next boundary.
    fn report(&mut self, row: StageRow) {
        self.cancelled |= !(self.progress)(&Progress::Stage(&row));
        self.stages.push(row);
    }

    /// Tell the caller that part `index` of `of` begins.
    pub fn step(&mut self, name: &str, index: usize, of: usize) {
        let accepted = self.last.as_ref().zip(self.at_last.as_ref()).map(|(fit, project)| crate::refine::recipe::Accepted { project, fit, stages: &self.stages });
        self.cancelled |= !(self.progress)(&Progress::Step { name, index, of, accepted });
    }

    /// Why no call was accepted: the gate that refused most of them and what it said first. Of the
    /// fits against the structures when there were any, of all calls otherwise.
    pub fn refusal(&self) -> Option<String> {
        let structural = self.refused.iter().any(|(s, ..)| *s);
        let of_kind = || self.refused.iter().filter(|(s, ..)| *s == structural);
        let all: usize = of_kind().map(|(_, _, n)| n).sum();
        // The first of the most frequent ones: later refusals often follow from it.
        let (_, r, n) = of_kind().rev().max_by_key(|(_, _, n)| *n)?;
        let what = if structural { "no fit against the structures was accepted" } else { "no fit was accepted" };
        let way_out = match r.code.as_str() {
            "profile_widths" => ". Load a calibrated instrument profile, or set the profile source to sample-derived, which refines the widths on this pattern",
            _ => "",
        };
        Some(format!("{what}: {n} of {all} refused at {} ({}){way_out}", r.code, r.message))
    }

    /// Rwp of the model as it stands, in the mode the engine is in.
    pub fn rwp(&mut self) -> Result<f64, String> {
        match &mut self.lebail {
            Some(lb) => lb.agreement(&self.project, self.obs).map(|a| a.rwp),
            None => {
                let mut fwd = crate::refine::forward::Forward::new(&self.project, self.obs.x.clone())?;
                crate::refine::lsq::agreement(&mut fwd, &self.project, self.obs).map(|a| a.rwp)
            }
        }
    }

    /// One stage as a transaction. A stage that cannot run in this project (nothing to refine)
    /// is skipped; a block name that does not exist is an error.
    pub fn stage(&mut self, label: &str, blocks: &[String], o: StageOpts) -> Result<Outcome, String> {
        let mut vary = self.vary(blocks).map_err(|e| format!("stage {label}: {e}"))?;
        let refinable = !vary.is_empty() && !ConstraintMap::new(&self.project, &vary).map_err(|e| format!("stage {label}: {e}"))?.independent.is_empty();
        if !refinable || self.cancelled {
            return Ok(Outcome { skipped: true, strict: true, ..Outcome::default() });
        }
        if !o.standard {
            check_combination(blocks).map_err(|e| format!("stage {label}: {e}"))?;
        }
        let mut tracker = Tracker::new(blocks.iter().filter_map(|b| Inst::from_key(b)).collect());
        if o.profile {
            tracker.tol.rwp = 0.001;
        }
        let (mut accepted, mut error, mut attempts) = (false, None, 0);
        let mut kept: Option<Fit> = None;
        let mut left = o.repeats.max(1);
        // The state before a cage was fixed at 1, until a fit with the cage fixed is accepted.
        let mut unfixed: Option<(Project, Option<LeBail>, usize, usize)> = None;
        while left > 0 {
            left -= 1;
            let before = (self.project.clone(), self.lebail.clone());
            attempts += 1;
            let progress = &mut *self.progress;
            let mut stopped = false;
            let mut on_cycle = |cycle: &Cycle| {
                let go = progress(&Progress::Cycle { stage: label, cycle });
                stopped |= !go;
                go
            };
            let result = match &mut self.lebail {
                Some(lb) => lb.refine(&mut self.project, self.obs, &vary, &self.controls, &mut on_cycle),
                None => refine(&mut self.project, self.obs, &vary, &self.controls, &mut on_cycle),
            };
            let verdict = match result {
                Err(message) => Err((Reject { code: "failed".into(), message }, Relief::default())),
                Ok(fit) => {
                    let check = Check {
                        limits: &self.project.limits,
                        start_cells: &self.start_cells,
                        start: Some(&self.start),
                        host: self.host.as_ref(),
                        blocks,
                        structural: o.structural,
                    };
                    match validate(&self.project, &fit, &check) {
                        Ok(()) => Ok(fit),
                        Err(r) => {
                            if r.code == "guest_uiso_max" {
                                self.note_over_limit(&before.0);
                            }
                            let relief = match r.code.as_str() {
                                "cage_theta" | "occupancy" if self.full_cage_at_one => Relief { cages: self.cages_near_full(&fit), ..Relief::default() },
                                "uiso_negative" if self.hold_guest_uiso => Relief { uiso: self.uiso_near_zero(&fit), ..Relief::default() },
                                _ => Relief::default(),
                            };
                            Err((r, relief))
                        }
                    }
                }
            };
            match verdict {
                Ok(fit) => {
                    accepted = true;
                    self.structural_accepted += usize::from(o.structural);
                    let convergence = convergence_class(fit.converged, fit.max_shift_esd);
                    let settled = tracker.push(State { project: self.project.clone(), rwp: fit.rwp, convergence });
                    self.cancelled |= fit.cancelled || stopped;
                    kept = Some(fit);
                    unfixed = None;
                    if settled || !o.require_stability || self.cancelled {
                        break;
                    }
                }
                Err((r, relief)) => {
                    (self.project, self.lebail) = before;
                    if relief.cages.is_empty() && relief.uiso.is_empty() {
                        // Refused with a value fixed for this stage: the fix goes with it.
                        if let Some((project, lebail, notes, held)) = unfixed.take() {
                            (self.project, self.lebail) = (project, lebail);
                            self.notes.truncate(notes);
                            self.held_uiso.truncate(held);
                        }
                        match self.refused.iter_mut().find(|(s, seen, _)| *s == o.structural && seen.code == r.code) {
                            Some((_, _, n)) => *n += 1,
                            None => self.refused.push((o.structural, r.clone(), 1)),
                        }
                        error = Some(r);
                        break;
                    }
                    // As far as the data can tell the cage is full, or the displacement cannot be
                    // placed: the stage runs again without that value.
                    unfixed.get_or_insert_with(|| (self.project.clone(), self.lebail.clone(), self.notes.len(), self.held_uiso.len()));
                    for (n, theta, sigma) in relief.cages {
                        self.fix_at_one(n, theta, sigma);
                    }
                    for (k, n) in relief.uiso.iter().enumerate() {
                        // One note for the Uiso that follow one refined value: on the atom that
                        // has it as its own, or else on the first of them.
                        let group = || relief.uiso.iter().enumerate().filter(|(_, m)| m.param == n.param);
                        let first = group().find(|(_, m)| m.own).or_else(|| group().next()).map(|(j, _)| j);
                        self.hold_uiso(n, (first == Some(k)).then(|| group().count() - 1));
                    }
                    vary = self.vary(blocks).map_err(|e| format!("stage {label}: {e}"))?;
                    if vary.is_empty() || ConstraintMap::new(&self.project, &vary).map_err(|e| format!("stage {label}: {e}"))?.independent.is_empty() {
                        // Nothing is left to refine: the value stays as fixed, as the note says.
                        if kept.is_some() {
                            break;
                        }
                        if self.at_last.is_some() {
                            self.at_last = Some(self.project.clone());
                        }
                        return Ok(Outcome { skipped: true, strict: true, ..Outcome::default() });
                    }
                    left += 1;
                }
            }
        }
        let strict = accepted && error.is_none() && (!o.require_stability || tracker.hits >= tracker.required);
        let check = Some(StageCheck { accepted, strict, attempts, error: error.clone() });
        let row = match &kept {
            Some(f) => StageRow {
                stage: label.into(),
                blocks: blocks.to_vec(),
                vary: f.names.clone(),
                rwp: f.rwp,
                gof: f.gof,
                chisq: f.chisq,
                cycles: f.cycles.len(),
                converged: f.converged,
                aborted: f.aborted,
                no_effect: f.no_effect.clone(),
                singular: f.singular.clone(),
                scan: Vec::new(),
                check,
            },
            None => StageRow {
                stage: label.into(),
                blocks: blocks.to_vec(),
                vary: vary.iter().map(|v| v.name()).collect(),
                rwp: f64::NAN,
                gof: f64::NAN,
                chisq: f64::NAN,
                cycles: 0,
                converged: false,
                aborted: false,
                no_effect: Vec::new(),
                singular: Vec::new(),
                scan: Vec::new(),
                check,
            },
        };
        let rwp = kept.as_ref().map(|f| f.rwp);
        let was_kept = kept.is_some();
        if let Some(f) = kept {
            self.last = Some(f);
            self.at_last = Some(self.project.clone());
        }
        self.report(row);
        if let (true, Some(fit), Some(project)) = (was_kept, &self.last, &self.at_last) {
            self.cancelled |= !(self.progress)(&Progress::Kept(crate::refine::recipe::Accepted { project, fit, stages: &self.stages }));
        }
        let out = Outcome { accepted, strict, error, skipped: false, rwp };
        if !o.require_stability || out.strict || self.cancelled {
            return Ok(out);
        }
        if o.recover && blocks.len() > 1 {
            let single = StageOpts { recover: false, ..o };
            for (j, b) in blocks.iter().enumerate() {
                self.stage(&format!("{label}_split{}", j + 1), std::slice::from_ref(b), single)?;
            }
            let rejoin = self.stage(&format!("{label}_rejoin"), blocks, single)?;
            if rejoin.strict {
                // The blocks settled together after all: what the single blocks left held is over.
                let split = format!("{label}_split");
                self.held.retain(|h| !h.stage.starts_with(&split));
                return Ok(rejoin);
            }
            return Ok(out);
        }
        let (code, reason) = match &out.error {
            Some(r) => (r.code.clone(), r.message.clone()),
            None => ("unstable".to_string(), format!("did not settle in {attempts} calls ({})", tracker.last_reasons.join(", "))),
        };
        self.held.push(Held { stage: label.into(), blocks: blocks.to_vec(), code, reason });
        Ok(out)
    }

    /// A structure stage with the scales: first jointly with the histogram and phase scales; when
    /// that does not settle, the blocks with the scales fixed and then the scales alone.
    pub fn rietveld_stage(&mut self, label: &str, blocks: &[String]) -> Result<Outcome, String> {
        let structural = StageOpts { structural: true, ..StageOpts::default() };
        let scales = self.scale_blocks.clone();
        let mut joint = scales.clone();
        joint.extend(blocks.iter().cloned());
        let out = self.stage(label, &joint, StageOpts { recover: false, ..structural })?;
        if out.strict || out.skipped || self.cancelled {
            return Ok(out);
        }
        self.held.retain(|h| h.stage != label);
        let rec = self.stage(&format!("{label}_scales_fixed"), blocks, structural)?;
        for b in scales.iter().rev() {
            self.stage(&format!("{label}_{b}"), std::slice::from_ref(b), structural)?;
        }
        Ok(rec)
    }

    /// `cycles` Le Bail extractions with nothing refined. Starts Le Bail mode when it is off.
    pub fn extract(&mut self, label: &str, cycles: usize) -> Result<f64, String> {
        let row = self.extraction(label, cycles)?;
        let rwp = row.rwp;
        self.report(row);
        Ok(rwp)
    }

    /// [`Engine::extract`] without its report: the row is the caller's to judge and to send.
    fn extraction(&mut self, label: &str, cycles: usize) -> Result<StageRow, String> {
        if self.lebail.is_none() {
            self.lebail = Some(LeBail::start(&self.project, self.obs)?);
        }
        let lb = self.lebail.as_mut().expect("set above");
        let a = lb.extract(&self.project, self.obs, cycles)?;
        if !a.rwp.is_finite() {
            return Err(format!("stage {label}: Rwp is not finite"));
        }
        let nobs = self.obs.y.len() as f64;
        Ok(StageRow {
            stage: label.into(),
            blocks: vec!["lebail".into()],
            vary: Vec::new(),
            rwp: a.rwp,
            gof: (a.chisq / nobs).sqrt(),
            chisq: a.chisq,
            cycles,
            converged: true,
            aborted: false,
            no_effect: Vec::new(),
            singular: Vec::new(),
            scan: Vec::new(),
            check: Some(StageCheck { accepted: true, strict: true, attempts: 1, error: None }),
        })
    }

    /// Leave Le Bail mode: the next stages calculate intensities from the structures.
    pub fn end_lebail(&mut self) {
        self.lebail = None;
    }

    /// One Bragg-aware background update from the Le Bail model in use (pass `k`), followed by
    /// `cycles` extractions. It is adopted only when that Le Bail fit improves by `min_gain`
    /// (relative) and the new curve does not rise above the data; otherwise everything is as before.
    pub fn update_background(
        &mut self,
        k: usize,
        declared: &[BackgroundPeak],
        opts: &UpdateOpts,
        min_gain: f64,
        cycles: usize,
    ) -> Result<BackgroundRecord, String> {
        let mut rec = BackgroundRecord { pass: k, ..BackgroundRecord::default() };
        if self.cancelled {
            rec.reverted = Some("stopped".into());
            return Ok(rec);
        }
        let lb = self.lebail.as_mut().ok_or("the background update needs a Le Bail model")?;
        let parts = lb.parts(&self.project)?;
        let sigma: Vec<f64> = self.obs.w.iter().map(|w| 1.0 / w.sqrt()).collect();
        let pattern = Pattern {
            x: &self.obs.x,
            yobs: &self.obs.y,
            sigma: &sigma,
            bragg: &parts.bragg,
            positions: &parts.positions,
            fwhm: &parts.fwhm,
            shl: self.project.histogram.instrument.shl,
        };
        let update = match update(&pattern, &parts.background, declared, opts) {
            Ok(u) => u,
            Err(e) => {
                rec.reverted = Some(e);
                return Ok(rec);
            }
        };
        let rwp0 = lb.extract(&self.project, self.obs, 0)?.rwp;
        let before = (self.project.clone(), self.lebail.clone());
        self.project.histogram.background = update.background.clone();
        // A background the extraction cannot be run with is not adopted; the routine goes on.
        let mut trial = match self.extraction(&format!("lebail_after_bg{k}"), cycles) {
            Ok(row) => row,
            Err(e) => {
                (self.project, self.lebail) = before;
                rec.reverted = Some(e);
                return Ok(rec);
            }
        };
        let rwp1 = trial.rwp;
        rec.rwp_before = Some(rwp0);
        rec.rwp_after = Some(rwp1);
        rec.mean_change = update.mean_change;
        rec.max_change = update.max_change;
        rec.peaks = update.background.peaks.clone();
        let over = update.diagnostics.over_subtraction > OVER_SUBTRACTION;
        rec.diagnostics = update.diagnostics;
        if over || !(rwp1 <= rwp0 * (1.0 - min_gain)) {
            (self.project, self.lebail) = before;
            rec.reverted = Some(if over { "over-subtraction".to_string() } else { format!("Le Bail Rwp gain below {:.1} % (relative)", 100.0 * min_gain) });
            // The trial stays in the log, as what it was: an extraction that was not kept.
            let error = crate::refine::gates::Reject { code: "not_adopted".into(), message: rec.reverted.clone().expect("set above") };
            trial.check = Some(StageCheck { accepted: false, strict: false, attempts: 1, error: Some(error) });
            self.report(trial);
            return Ok(rec);
        }
        self.report(trial);
        rec.accepted = true;
        Ok(rec)
    }
}

/// One background update and what became of it.
#[derive(Debug, Clone, Default, Serialize)]
pub struct BackgroundRecord {
    pub pass: usize,
    pub accepted: bool,
    /// Why it was not adopted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reverted: Option<String>,
    /// Le Bail Rwp with the old and with the new background, percent.
    pub rwp_before: Option<f64>,
    pub rwp_after: Option<f64>,
    pub mean_change: f64,
    pub max_change: f64,
    pub peaks: Vec<BackgroundPeak>,
    pub diagnostics: Diagnostics,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::expdata;
    use std::path::PathBuf;

    fn file(name: &str) -> String {
        std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/golden/refine").join(name)).unwrap()
    }

    fn syn() -> (Project, Observed) {
        let p = Project::from_json(&file("syn_si_ch4/start.json")).unwrap();
        let d = expdata::parse(&file("syn_si_ch4/data.csv")).unwrap();
        let sigma = d.sigma.unwrap();
        (p, Observed::from_sigma(d.two_theta, d.intensity, &sigma))
    }

    fn blocks(names: &[&str]) -> Vec<String> {
        names.iter().map(|s| s.to_string()).collect()
    }

    /// The transaction: a stage that pushes guest Uiso past its limit leaves the project exactly as
    /// it was, and the block is held with the gate's name.
    #[test]
    fn transaction_restores_the_project_when_a_limit_is_passed() {
        let (mut p, obs) = syn();
        // The simulated guest Uiso is 0.05 and the start 0.03: a limit of 0.035 lies between them.
        p.limits.guest_uiso.max = Some(0.035);
        let mut quiet = |_: &Progress| true;
        let mut e = Engine::new(&p, &obs, 20, &mut quiet);
        for b in ["hist_scale", "cells", "guest_occ"] {
            assert!(e.stage(b, &blocks(&[b]), StageOpts { structural: true, ..StageOpts::default() }).unwrap().accepted, "{b}");
        }
        let before = e.project.clone();
        let out = e.stage("guest_uiso", &blocks(&["guest_uiso"]), StageOpts { structural: true, ..StageOpts::default() }).unwrap();
        println!("{:?}", out.error);
        assert!(!out.accepted && !out.strict);
        assert_eq!(out.error.as_ref().unwrap().code, "guest_uiso_max");
        assert_eq!(e.project, before, "restored bit for bit");
        assert_eq!(e.held.len(), 1);
        assert_eq!((e.held[0].stage.as_str(), e.held[0].code.as_str()), ("guest_uiso", "guest_uiso_max"));
        let row = e.stages.last().unwrap();
        assert!(row.rwp.is_nan() && !row.check.as_ref().unwrap().accepted);
        // Without the tight limit the same stage is kept and settles.
        e.project.limits.guest_uiso.max = Some(0.2);
        e.held.clear();
        let out = e.stage("guest_uiso", &blocks(&["guest_uiso"]), StageOpts { structural: true, ..StageOpts::default() }).unwrap();
        let check = e.stages.last().unwrap().check.clone().unwrap();
        println!("attempts {}, Rwp {:?}", check.attempts, out.rwp);
        assert!(out.strict && e.held.is_empty() && check.attempts >= 3, "two stable transitions need three calls");
        assert_ne!(e.project, before);
    }

    /// The fixture's model with its large cage at θ = `theta`, and a pattern simulated from it
    /// with counting noise of the given seed.
    fn large_cage_at(theta: f64, seed: u64) -> (Project, Observed) {
        pattern_of(
            |truth| {
                let now = truth.phases[0].atoms.iter().find(|a| a.label == "LMC").unwrap().occ;
                truth.phases[0].atoms.iter_mut().filter(|a| a.label.starts_with("LM")).for_each(|a| a.occ *= theta / now);
            },
            seed,
        )
    }

    /// The start of the synthetic fixture with the pattern of a sample that differs from it by
    /// `edit`, with counting noise of `seed`.
    fn pattern_of(edit: impl Fn(&mut Project), seed: u64) -> (Project, Observed) {
        let (start, obs) = syn();
        let mut truth = start.clone();
        edit(&mut truth);
        let y = crate::refine::forward::Forward::new(&truth, obs.x.clone()).unwrap().calc(&truth).unwrap().ycalc;
        let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
        let mut uniform = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 11) as f64 / (1u64 << 53) as f64
        };
        let sigma: Vec<f64> = y.iter().map(|v| v.max(1.0).sqrt()).collect();
        let noisy = y.iter().zip(&sigma).map(|(v, s)| v + s * (-2.0 * uniform().max(1e-300).ln()).sqrt() * (std::f64::consts::TAU * uniform()).cos()).collect();
        (start, Observed::from_sigma(obs.x.clone(), noisy, &sigma))
    }

    /// The scale, cell and occupancy stages; what is held and the engine's notes.
    fn occupancy_stages(p: &Project, obs: &Observed, at_one: bool) -> (Project, Vec<String>, Vec<String>) {
        let mut quiet = |_: &Progress| true;
        let mut e = Engine::new(p, obs, 20, &mut quiet);
        e.full_cage_at_one = at_one;
        for b in ["hist_scale", "cells", "guest_occ"] {
            e.stage(b, &blocks(&[b]), StageOpts { structural: true, ..StageOpts::default() }).unwrap();
        }
        (e.project.clone(), e.held.iter().map(|h| h.code.clone()).collect(), e.notes.clone())
    }

    /// What one fit of `stage` left, after the scale and cell stages.
    struct UisoRun {
        project: Project,
        held: Vec<String>,
        notes: Vec<String>,
        /// The project is as it was before `stage`.
        same: bool,
        kept: Vec<(usize, usize)>,
        /// What a later stage of every guest Uiso would refine.
        later: Vec<String>,
    }

    fn uiso_stage(p: &Project, obs: &Observed, stage: &[&str], hold: bool) -> UisoRun {
        let mut quiet = |_: &Progress| true;
        let mut e = Engine::new(p, obs, 20, &mut quiet);
        e.hold_guest_uiso = hold;
        for b in ["hist_scale", "cells"] {
            e.stage(b, &blocks(&[b]), StageOpts { structural: true, ..StageOpts::default() }).unwrap();
        }
        let before = serde_json::to_string(&e.project).unwrap();
        e.stage("u", &blocks(stage), StageOpts { structural: true, recover: false, ..StageOpts::default() }).unwrap();
        UisoRun {
            same: before == serde_json::to_string(&e.project).unwrap(),
            held: e.held.iter().map(|h| h.code.clone()).collect(),
            notes: e.notes.clone(),
            kept: e.held_uiso.clone(),
            later: e.vary(&blocks(&["guest_uiso"])).unwrap().iter().map(|v| v.name()).collect(),
            project: e.project.clone(),
        }
    }

    /// A guest Uiso that the fit puts below zero with zero within 3 σ. Off, the stage is refused
    /// and nothing changes. On, the atom keeps the Uiso of the start with the hydrogens tied to
    /// it, one note says what the fit asked, the rest of the stage is refined, and a later stage
    /// leaves the held Uiso out.
    #[test]
    fn a_guest_uiso_just_below_zero_is_held_at_its_value() {
        let both = ["guest_occ", "guest_uiso"];
        let mut seen = false;
        for seed in 1..16 {
            let (p, obs) = large_cage_at(0.8, seed);
            let off = uiso_stage(&p, &obs, &both, false);
            if off.held != ["uiso_negative"] {
                continue;
            }
            assert!(off.same && off.notes.is_empty() && off.kept.is_empty() && off.later.len() == 10, "off: nothing is held");
            let on = uiso_stage(&p, &obs, &both, true);
            println!("seed {seed}: held {:?}, notes {:?}", on.held, on.notes);
            if !on.held.is_empty() {
                continue;
            }
            // Carbon and four hydrogens of each held molecule, one note for each molecule.
            assert!(!on.kept.is_empty() && on.kept.len() == 5 * on.notes.len(), "{:?} {:?}", on.kept, on.notes);
            assert!(on.notes.iter().all(|n| n.starts_with("Uiso of ") && n.contains(" in sI-CH4 held at 0.0300, with the 4 Uiso tied to it: the fit asked for -")), "{:?}", on.notes);
            for &(ph, i) in &on.kept {
                assert_eq!(on.project.phases[ph].atoms[i].uiso, p.phases[ph].atoms[i].uiso, "the Uiso of the start");
                assert!(!on.later.contains(&ParamId::Uiso(ph, i).name()));
            }
            assert_eq!(on.later.len(), 10 - on.kept.len());
            assert!(!on.same, "the occupancies of the stage are refined");
            seen = true;
            break;
        }
        assert!(seen, "no seed put a guest Uiso just below zero");
    }

    /// The fit with the Uiso held is refused for another value: the hold goes with it, unless an
    /// earlier fit of the same stage was accepted with it.
    #[test]
    fn a_refused_retry_undoes_the_uiso_hold() {
        let both = ["guest_occ", "guest_uiso"];
        let mut seen = false;
        for seed in 1..16 {
            let (p, obs) = large_cage_at(0.5, seed);
            if uiso_stage(&p, &obs, &both, false).held != ["uiso_negative"] {
                continue;
            }
            let on = uiso_stage(&p, &obs, &both, true);
            println!("seed {seed}: held {:?}, notes {:?}, same {}", on.held, on.notes, on.same);
            if on.held.is_empty() {
                continue;
            }
            assert!(on.held.len() == 1 && on.held[0] != "uiso_negative", "the retry is what was refused: {:?}", on.held);
            assert_eq!(on.notes.is_empty(), on.kept.is_empty());
            // No fit of the stage was accepted: nothing of the hold is left.
            if on.same {
                assert!(on.notes.is_empty() && on.later.len() == 10, "{:?}", on.notes);
                seen = true;
            }
        }
        assert!(seen, "no seed led to a refused retry");
    }

    /// A guest Uiso far below zero, and a negative Uiso of the host, stay refused with the option on.
    #[test]
    fn a_uiso_far_below_zero_or_of_the_host_stays_refused() {
        let guest = |u: f64| move |t: &mut Project| t.phases[0].atoms.iter_mut().filter(|a| a.label.starts_with("LM")).for_each(|a| a.uiso = Some(u));
        let host = |u: f64| move |t: &mut Project| t.phases[0].atoms.iter_mut().filter(|a| !a.label.starts_with("LM") && !a.label.starts_with("SM")).for_each(|a| a.uiso = a.uiso.map(|_| u));
        for (what, stage, (p, obs)) in [
            ("guest at -0.3", "guest_uiso@0/LC", pattern_of(guest(-0.3), 1)),
            ("guest at -1", "guest_uiso@0/LC", pattern_of(guest(-1.0), 1)),
            ("host at -0.02", "host_o", pattern_of(host(-0.02), 1)),
        ] {
            let off = uiso_stage(&p, &obs, &[stage], false);
            let on = uiso_stage(&p, &obs, &[stage], true);
            println!("{what}: off {:?}, on {:?} {:?}", off.held, on.held, on.notes);
            assert_eq!(off.held, ["uiso_negative"], "{what}");
            assert_eq!(on.held, ["uiso_negative"], "{what}");
            assert!(on.same && on.notes.is_empty() && on.kept.is_empty(), "{what}");
        }
    }

    /// A cage that is full in the sample is asked a little above 1 by about every second pattern.
    /// Off, that stage is refused; on, the cage is fixed at 1, the note says what the fit asked,
    /// and the other cage is refined as before. A cage asked far above 1 stays refused.
    #[test]
    fn a_full_cage_is_fixed_at_one_only_within_its_sigma() {
        let theta = |p: &Project, label: &str| p.phases[0].atoms.iter().find(|a| a.label == label).unwrap().occ;
        let mut seen = false;
        for seed in 1..12 {
            let (p, obs) = large_cage_at(1.0, seed);
            let (_, held, notes) = occupancy_stages(&p, &obs, false);
            if held.is_empty() {
                continue;
            }
            println!("seed {seed}: held {held:?}");
            assert!(held.iter().all(|c| c == "occupancy" || c == "cage_theta") && notes.is_empty(), "{held:?} {notes:?}");
            let (fixed, held, notes) = occupancy_stages(&p, &obs, true);
            println!("{notes:?}, small cage {:.4}", theta(&fixed, "SMC"));
            assert!(held.is_empty(), "{held:?}");
            assert!(notes.len() == 1 && notes[0].starts_with("θ of LC in sI-CH4 fixed at 1: the fit asked for 1.0"), "{notes:?}");
            assert_eq!(theta(&fixed, "LMC"), 1.0);
            assert!(fixed.cages[1].full && !fixed.cages[0].full);
            // The small cage is still refined (σ about 0.1 on this pattern, with the start's Uiso).
            assert!((theta(&fixed, "SMC") - 0.6).abs() < 0.25 && theta(&fixed, "SMC") != 0.6, "the small cage keeps its own value");
            seen = true;
            break;
        }
        assert!(seen, "no seed put the full cage above 1");
        // Simulated at 1.6, more than 3 σ (σ is about 0.1 here) above 1: refused with the option
        // on, and nothing is fixed.
        let (p, obs) = large_cage_at(1.6, 1);
        let (after, held, notes) = occupancy_stages(&p, &obs, true);
        println!("at 1.6: held {held:?}, notes {notes:?}");
        assert!(!held.is_empty() && held.iter().all(|c| c == "occupancy" || c == "cage_theta"), "{held:?}");
        assert!(notes.is_empty() && !after.cages[1].full);
    }

    /// A stage that is refused again after the cage was fixed leaves nothing of the fix: the
    /// project, the cage's mark and the notes are those from before the stage.
    #[test]
    fn a_refused_retry_undoes_the_cage_fix() {
        // The occupancies with the Uiso of the large cage: what the stage holds, whether the
        // project is as before the stage, the notes, and the cage's mark.
        let run = |p: &Project, obs: &Observed, at_one: bool| {
            let mut quiet = |_: &Progress| true;
            let mut e = Engine::new(p, obs, 20, &mut quiet);
            e.full_cage_at_one = at_one;
            for b in ["hist_scale", "cells"] {
                e.stage(b, &blocks(&[b]), StageOpts { structural: true, ..StageOpts::default() }).unwrap();
            }
            let before = serde_json::to_string(&e.project).unwrap();
            e.stage("large", &blocks(&["guest_occ", "guest_uiso@0/LC"]), StageOpts { structural: true, recover: false, ..StageOpts::default() }).unwrap();
            let codes: Vec<String> = e.held.iter().map(|h| h.code.clone()).collect();
            (codes, before == serde_json::to_string(&e.project).unwrap(), e.notes.clone(), e.project.cages[1].full)
        };
        let mut seen = false;
        for seed in 1..40 {
            let (mut p, obs) = large_cage_at(1.0, seed);
            if run(&p, &obs, false).0 != ["occupancy"] {
                continue;
            }
            // A guest Uiso limit that no fit can meet: the first fit is refused for the cage
            // above 1, as before, and the fit with the cage fixed for its Uiso.
            p.limits.guest_uiso.max = Some(1e-6);
            if run(&p, &obs, false).0 != ["occupancy"] {
                continue;
            }
            let (held, same, notes, full) = run(&p, &obs, true);
            println!("seed {seed}: held {held:?}, notes {notes:?}");
            if held == ["occupancy"] {
                // The cage lies further than 3 σ above 1 in this fit: nothing was tried.
                continue;
            }
            assert_eq!(held, ["guest_uiso_max"], "the fit with the cage fixed is the one refused");
            assert!(same && notes.is_empty() && !full, "the project, the notes and the cage are as before the stage");
            seen = true;
            break;
        }
        assert!(seen, "no seed led to a refused retry");
    }

    /// A stage that refines the occupancy of the fixed cage alone has nothing left after the fix:
    /// the cage stays at 1 with its note, nothing is held, and a stopped run returns that project.
    #[test]
    fn a_stage_left_with_nothing_to_refine_keeps_the_cage_fix() {
        let occ = |p: &Project| p.phases[0].atoms.iter().find(|a| a.label == "LMC").unwrap().occ;
        let mut seen = false;
        for seed in 1..40 {
            let (p, obs) = large_cage_at(1.0, seed);
            for at_one in [false, true] {
                let mut quiet = |_: &Progress| true;
                let mut e = Engine::new(&p, &obs, 20, &mut quiet);
                e.full_cage_at_one = at_one;
                for b in ["hist_scale", "cells"] {
                    e.stage(b, &blocks(&[b]), StageOpts { structural: true, ..StageOpts::default() }).unwrap();
                }
                let out = e.stage("large", &blocks(&["guest_occ@0/LC"]), StageOpts { structural: true, ..StageOpts::default() }).unwrap();
                let held: Vec<String> = e.held.iter().map(|h| h.code.clone()).collect();
                if !at_one {
                    if held != ["occupancy"] {
                        break;
                    }
                    continue;
                }
                println!("seed {seed}: held {held:?}, notes {:?}, skipped {}", e.notes, out.skipped);
                if held == ["occupancy"] {
                    // Further than 3 σ above 1 in this fit: nothing was tried.
                    break;
                }
                assert!(held.is_empty() && out.skipped && e.notes.len() == 1 && e.project.cages[1].full, "{held:?} {:?}", e.notes);
                assert_eq!(occ(&e.project), 1.0);
                assert_eq!(e.at_last.as_ref().map(occ), Some(1.0), "the project of a stopped run has the fix");
                seen = true;
            }
            if seen {
                break;
            }
        }
        assert!(seen, "no seed put the large cage alone above 1 within 3 σ");
    }

    /// A stage of two blocks that cannot settle whole is split; the block that fails alone is
    /// held, the other keeps its result.
    #[test]
    fn transaction_splits_a_stage_and_holds_the_failing_block() {
        let (mut p, obs) = syn();
        p.limits.guest_uiso.max = Some(0.035);
        let mut names = Vec::new();
        let mut log = |e: &Progress| {
            if let Progress::Stage(s) = e {
                names.push(s.stage.clone());
            }
            true
        };
        let mut e = Engine::new(&p, &obs, 20, &mut log);
        e.stage("hist_scale", &blocks(&["hist_scale"]), StageOpts::default()).unwrap();
        e.stage("cells", &blocks(&["cells"]), StageOpts::default()).unwrap();
        let occ_before = e.project.phases[0].atoms.iter().map(|a| a.occ).collect::<Vec<_>>();
        let out = e.stage("guest", &blocks(&["guest_occ", "guest_uiso"]), StageOpts { structural: true, ..StageOpts::default() }).unwrap();
        assert!(!out.strict);
        let held: Vec<&str> = e.held.iter().map(|h| h.stage.as_str()).collect();
        println!("held {held:?}");
        assert!(held.contains(&"guest_split2") && held.contains(&"guest_rejoin") && !held.contains(&"guest_split1"));
        assert_ne!(e.project.phases[0].atoms.iter().map(|a| a.occ).collect::<Vec<_>>(), occ_before, "the occupancy block was kept");
        drop(e);
        assert_eq!(names, ["hist_scale", "cells", "guest", "guest_split1", "guest_split2", "guest_rejoin"]);
    }

    /// Le Bail mode: extraction, a cell stage with the intensities held, and back. The background
    /// is fitted first: with a constant background the extraction feeds the missing slope into the
    /// peak tails and Rwp rises from 15 to 46 % in ten cycles (in GSAS-II as well).
    #[test]
    fn transaction_runs_in_le_bail_mode() {
        let (p, obs) = syn();
        let mut quiet = |_: &Progress| true;
        let mut e = Engine::new(&p, &obs, 20, &mut quiet);
        e.stage("background", &blocks(&["background", "hist_scale"]), StageOpts::default()).unwrap();
        let structure = e.rwp().unwrap();
        let first = e.extract("lebail_1", 1).unwrap();
        e.extract("lebail_10", 10).unwrap();
        let cell = e.stage("cells", &blocks(&["cells"]), StageOpts::default()).unwrap();
        let lebail = e.rwp().unwrap();
        println!("structure {structure:.3}, Le Bail {lebail:.3}, a = {:.5}, cells strict {}", e.project.phases[0].cell[0], cell.strict);
        assert!((first - structure).abs() < 1e-9 && lebail < structure && cell.accepted);
        // The zero shift is still at its start value, so the cell goes most of the way only.
        let a = e.project.phases[0].cell[0];
        assert!(a > p.phases[0].cell[0] + 2e-3 && a < 11.90, "the cell moved from 11.89 towards the simulated 11.90 Å");
        let e2 = e.stage("guest_occ", &blocks(&["guest_occ"]), StageOpts::default()).unwrap();
        assert_eq!(e2.error.unwrap().code, "failed", "structure parameters are refused in Le Bail mode");
        e.end_lebail();
        let back = e.rwp().unwrap();
        println!("structure again {back:.3}");
        assert!(back > lebail + 1e-3 && back < structure, "the structure's intensities again, on the better cell");
    }

    /// The Bragg-aware update is kept only when the Le Bail fit gains by it. From the peak-blind
    /// first estimate the update is adopted and lands nearer the background GSAS-II fitted; the
    /// same update once more gains less than 1 % and leaves everything as it was.
    #[test]
    fn background_update_is_adopted_only_when_the_le_bail_fit_gains() {
        use crate::refine::background::initial;
        use crate::refine::forward::background as chebyshev;
        let (mut p, obs) = syn();
        p.histogram.background = initial(&obs.x, &obs.y, 36, None, 0.01, &[], 0.002).unwrap().background;
        let fitted = Project::from_json(&file("syn_si_ch4/final.json").replace("\"case\"", "\"name\"")).unwrap();
        let reference = chebyshev(&fitted.histogram.background.coeffs, &obs.x);
        let off = |q: &Project| -> f64 {
            let b = chebyshev(&q.histogram.background.coeffs, &obs.x);
            (b.iter().zip(&reference).map(|(a, t)| (a - t).powi(2)).sum::<f64>() / b.len() as f64).sqrt()
        };
        let mut quiet = |_: &Progress| true;
        let mut e = Engine::new(&p, &obs, 20, &mut quiet);
        e.stage("hist_scale", &blocks(&["hist_scale"]), StageOpts::default()).unwrap();
        e.extract("lebail", 10).unwrap();
        let start = e.project.clone();
        let first = e.update_background(1, &[], &UpdateOpts::default(), 0.01, 10).unwrap();
        println!("pass 1: accepted {}, Rwp {:?} -> {:?}, rms from GSAS-II's background {:.2} -> {:.2}", first.accepted, first.rwp_before, first.rwp_after, off(&start), off(&e.project));
        assert!(first.accepted && first.rwp_after.unwrap() < first.rwp_before.unwrap() * 0.99);
        assert!(off(&e.project) < off(&start));
        assert!(first.diagnostics.over_subtraction <= 0.01);
        let before = (e.project.clone(), e.stages.len());
        let second = e.update_background(2, &[], &UpdateOpts::default(), 0.01, 10).unwrap();
        println!("pass 2: accepted {} ({:?}), Rwp {:?} -> {:?}", second.accepted, second.reverted, second.rwp_before, second.rwp_after);
        assert!(!second.accepted && second.reverted.unwrap().contains("gain below"));
        assert_eq!(e.project, before.0, "not adopted: unchanged");
        assert_eq!(e.stages.len(), before.1 + 1, "the trial extraction is in the log");
        let (kept, trial) = (&e.stages[before.1 - 1], e.stages.last().unwrap());
        assert_eq!((kept.stage.as_str(), kept.check.as_ref().unwrap().accepted), ("lebail_after_bg1", true));
        let check = trial.check.as_ref().unwrap();
        assert_eq!((trial.stage.as_str(), check.accepted), ("lebail_after_bg2", false), "a reverted trial is not logged as accepted");
        assert!(check.error.as_ref().unwrap().message.contains("gain below"));
    }

    /// The run stops at the next boundary when the callback says so, with the accepted values kept.
    #[test]
    fn transaction_stops_when_cancelled() {
        let (p, obs) = syn();
        let mut seen = 0;
        let mut stop = |e: &Progress| {
            seen += matches!(e, Progress::Stage(_)) as usize;
            seen < 1
        };
        let mut e = Engine::new(&p, &obs, 20, &mut stop);
        assert!(e.stage("hist_scale", &blocks(&["hist_scale"]), StageOpts::default()).unwrap().accepted);
        assert!(e.cancelled);
        assert!(e.stage("cells", &blocks(&["cells"]), StageOpts::default()).unwrap().skipped);
        assert_ne!(e.project.histogram.scale, p.histogram.scale);
        assert_eq!(e.stages.len(), 1);
    }
}
