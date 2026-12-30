// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo
// Convergence classes, the change-based stability rule and the acceptance gates follow
// the lab's GSAS-II driver script 0.2.0 (`gates.py`, `engine.py` validate, `physics.py`; J. Mok and co-workers).

//! Acceptance gates of the checked routines. A least-squares call is kept only when its result is
//! physical; a stage counts as settled only after two consecutive calls that changed nothing.

use crate::cell::Cell;
use crate::refine::cages::{atomic_number, guest_name, guests, host, is_h};
use crate::refine::forward::SCALE_FLOOR;
use crate::refine::lsq::Fit;
use crate::refine::model::{CageGroup, Limit, Limits, Project};
use crate::refine::params::{Inst, ParamId};
use crate::symmetry::{expand_site, space_group};

/// A guest atom never comes closer than this to a host oxygen, Å.
pub const CONTACT_HEAVY: f64 = 2.0;
/// A hydrogen bonded to O or N may come nearer: in a hydrogen bond O–H···O it sits about 1.8 Å
/// from the accepting oxygen. A hydrogen on carbon keeps the limit of a heavy atom.
pub const CONTACT_H: f64 = 1.5;
const POLAR_BOND: f64 = 1.3;

/// The nearest each atom of a molecule may come to a host oxygen (Å), from the elements and the
/// positions (Å) of its atoms.
pub fn contact_limits(elements: &[&str], xyz: &[[f64; 3]]) -> Vec<f64> {
    let apart = |i: usize, j: usize| (0..3).map(|k| (xyz[i][k] - xyz[j][k]).powi(2)).sum::<f64>().sqrt();
    (0..elements.len())
        .map(|i| {
            let partner = (0..elements.len().min(xyz.len())).filter(|&j| j != i && i < xyz.len()).min_by(|&a, &b| apart(i, a).total_cmp(&apart(i, b)));
            match partner {
                Some(j) if is_h(elements[i]) && matches!(atomic_number(elements[j]), Some(7 | 8)) && apart(i, j) < POLAR_BOND => CONTACT_H,
                _ => CONTACT_HEAVY,
            }
        })
        .collect()
}

pub const STRICT_SHIFT: f64 = 0.1;
pub const ACCEPTABLE_SHIFT: f64 = 1.0;
pub const JOINT_SCALE_CORR: f64 = 0.98;
/// Largest drift of a cell length from the input cell.
pub const CELL_DRIFT: f64 = 0.05;
const THETA_SLACK: f64 = 1e-6;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Convergence {
    /// Converged with the largest shift below 0.1 σ.
    Strict,
    /// Largest shift below 1 σ.
    Acceptable,
    NotConverged,
}

pub fn convergence_class(converged: bool, max_shift_esd: f64) -> Convergence {
    let s = max_shift_esd.abs();
    if !s.is_finite() {
        Convergence::NotConverged
    } else if converged && s < STRICT_SHIFT {
        Convergence::Strict
    } else if s < ACCEPTABLE_SHIFT {
        Convergence::Acceptable
    } else {
        Convergence::NotConverged
    }
}

/// How little two consecutive accepted states may differ to count as the same.
#[derive(Debug, Clone, Copy)]
pub struct Tolerance {
    /// Percentage points.
    pub rwp: f64,
    /// Å.
    pub cell: f64,
    /// Occupancy and Uiso.
    pub atom: f64,
    pub xyz: f64,
    pub microstrain: f64,
    /// µm.
    pub size: f64,
    pub lgmix: f64,
    pub instrument_rel: f64,
    pub instrument_abs: f64,
}

impl Default for Tolerance {
    fn default() -> Self {
        Tolerance { rwp: 0.002, cell: 5e-5, atom: 1e-4, xyz: 1e-5, microstrain: 2.0, size: 1e-4, lgmix: 1e-3, instrument_rel: 1e-4, instrument_abs: 1e-6 }
    }
}

/// An accepted result: the values and how the call that gave them ended.
#[derive(Debug, Clone)]
pub struct State {
    pub project: Project,
    pub rwp: f64,
    pub convergence: Convergence,
}

/// Why `b` is not the same state as `a`; empty when it is.
pub fn stable_between(a: &State, b: &State, tol: &Tolerance, instrument: &[Inst]) -> Vec<String> {
    let mut why = Vec::new();
    if b.convergence != Convergence::Strict {
        why.push("call not strictly converged".to_string());
    }
    if !((a.rwp - b.rwp).abs() < tol.rwp) {
        why.push("dRwp".to_string());
    }
    for &k in instrument {
        let id = ParamId::Inst(k);
        if let (Ok(x), Ok(y)) = (a.project.get(id), b.project.get(id)) {
            if (x - y).abs() >= tol.instrument_abs.max(tol.instrument_rel * x.abs().max(1.0)) {
                why.push(format!("instrument{}", id.name()));
            }
        }
    }
    for (pa, pb) in a.project.phases.iter().zip(&b.project.phases) {
        let name = &pa.name;
        if pa.cell[..3].iter().zip(&pb.cell[..3]).any(|(x, y)| (x - y).abs() >= tol.cell) {
            why.push(format!("cell:{name}"));
        }
        if (pa.mustrain.value - pb.mustrain.value).abs() >= tol.microstrain {
            why.push(format!("microstrain:{name}"));
        }
        if (pa.size.value - pb.size.value).abs() >= tol.size {
            why.push(format!("size:{name}"));
        }
        if (pa.mustrain.mix - pb.mustrain.mix).abs() >= tol.lgmix {
            why.push(format!("LGmix:{name}"));
        }
        for (xa, xb) in pa.atoms.iter().zip(&pb.atoms) {
            if (xa.occ - xb.occ).abs() >= tol.atom {
                why.push(format!("occ:{name}/{}", xa.label));
            }
            if xa.xyz.iter().zip(&xb.xyz).any(|(p, q)| (p - q).abs() >= tol.xyz) {
                why.push(format!("xyz:{name}/{}", xa.label));
            }
            if let (Some(u), Some(v)) = (xa.uiso, xb.uiso) {
                if (u - v).abs() >= tol.atom {
                    why.push(format!("Uiso:{name}/{}", xa.label));
                }
            }
        }
    }
    why
}

/// Counts consecutive stable transitions; settled after `required` of them.
#[derive(Debug, Clone)]
pub struct Tracker {
    pub tol: Tolerance,
    pub required: usize,
    pub instrument: Vec<Inst>,
    pub hits: usize,
    pub previous: Option<State>,
    pub last_reasons: Vec<String>,
}

impl Tracker {
    pub fn new(instrument: Vec<Inst>) -> Self {
        Tracker { tol: Tolerance::default(), required: 2, instrument, hits: 0, previous: None, last_reasons: Vec::new() }
    }

    /// Record an accepted state; true once the stage has settled.
    pub fn push(&mut self, state: State) -> bool {
        if let Some(prev) = &self.previous {
            self.last_reasons = stable_between(prev, &state, &self.tol, &self.instrument);
            self.hits = if self.last_reasons.is_empty() { self.hits + 1 } else { 0 };
        }
        self.previous = Some(state);
        self.hits >= self.required
    }
}

/// A result that is not kept: a short code for programs and a sentence for people.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Reject {
    pub code: String,
    pub message: String,
}

fn reject<T>(code: &str, message: String) -> Result<T, Reject> {
    Err(Reject { code: code.into(), message })
}

/// σ² > 0 and γ > 0 of the instrument over the whole fitted range, with the vertex of the
/// quadratic in tan θ so that a minimum between two grid points is seen. One negative coefficient
/// alone is no failure.
pub fn widths_positive(project: &Project) -> Result<(), Reject> {
    let h = &project.histogram;
    if h.instrument.tof.is_some() {
        return Ok(());
    }
    let (i, [lo, hi]) = (&h.instrument, h.limits);
    let mut tth: Vec<f64> = (0..2048).map(|k| lo + (hi - lo) * k as f64 / 2047.0).collect();
    if i.u > 0.0 {
        let t = -i.v / (2.0 * i.u);
        let at = if t > 0.0 { 2.0 * t.atan().to_degrees() } else { -1.0 };
        if (lo..=hi).contains(&at) {
            tth.push(at);
        }
    }
    let (mut sig, mut gam) = (f64::INFINITY, f64::INFINITY);
    for x in tth {
        let th = (x / 2.0).to_radians();
        let t = th.tan();
        sig = sig.min(i.u * t * t + i.v * t + i.w);
        gam = gam.min(i.x / th.cos() + i.y * t + i.z);
    }
    if sig > 0.0 && gam > 0.0 {
        Ok(())
    } else {
        reject("profile_widths", format!("non-physical profile widths in the fitted range (smallest σ² {sig:.4}, γ {gam:.4})"))
    }
}

/// Host O sites at the start of the structure stages: where they were and how many images each
/// has under the space group.
#[derive(Debug, Clone, Default)]
pub struct HostReference {
    /// Per phase: (atom index, start position, site multiplicity).
    pub sites: Vec<Vec<(usize, [f64; 3], usize)>>,
    /// Per phase: (atom index, start position) of the atoms that guest rigid bodies place.
    pub guests: Vec<Vec<(usize, [f64; 3])>>,
}

/// Indices of the atoms of phase `p` that rigid bodies of cage-group guests place.
fn body_guests(project: &Project, p: usize) -> Vec<usize> {
    let ph = &project.phases[p];
    let grouped = |l: &String| project.cages.iter().any(|g| g.phase == ph.name && g.atoms.contains(l));
    let labels: Vec<&String> = ph.bodies.iter().filter(|b| b.atoms.iter().all(grouped)).flat_map(|b| &b.atoms).collect();
    (0..ph.atoms.len()).filter(|&i| labels.contains(&&ph.atoms[i].label)).collect()
}

fn site_multiplicity(project: &Project, p: usize, xyz: [f64; 3]) -> Result<usize, String> {
    let ph = &project.phases[p];
    let sg = space_group(&ph.space_group).ok_or_else(|| format!("phase {}: unknown space group", ph.name))?;
    Ok(expand_site(&sg.full_ops(), xyz, 1e-4).len())
}

impl HostReference {
    pub fn of(project: &Project) -> Result<Self, String> {
        let mut sites = Vec::new();
        for p in 0..project.phases.len() {
            let (o, _) = host(project, p)?;
            let mut rows = Vec::new();
            for i in o {
                let xyz = project.phases[p].atoms[i].xyz;
                rows.push((i, xyz, site_multiplicity(project, p, xyz)?));
            }
            sites.push(rows);
        }
        let guests = (0..project.phases.len()).map(|p| body_guests(project, p).into_iter().map(|i| (i, project.phases[p].atoms[i].xyz)).collect()).collect();
        Ok(HostReference { sites, guests })
    }
}

/// What a stage refined and against what its result is judged.
pub struct Check<'a> {
    pub limits: &'a Limits,
    /// Cells of the input model; the drift gate is never re-based.
    pub start_cells: &'a [[f64; 6]],
    /// The project at the start of the run. An occupancy, a cage θ or a Uiso it already had outside
    /// the physical range may stay there and may not go further. `None` allows none outside.
    pub start: Option<&'a Project>,
    pub host: Option<&'a HostReference>,
    /// Blocks of the stage, as `guest_uiso` or `mustrain@1`.
    pub blocks: &'a [String],
    /// Atom gates (Uiso, occupancy, cage θ, host positions) apply.
    pub structural: bool,
}

impl Check<'_> {
    /// Whether the stage refined `base` in phase `p`: as `base`, `base@p` or `base@p/cage`.
    fn refined(&self, base: &str, p: usize) -> bool {
        self.blocks.iter().any(|b| match b.split_once('@') {
            Some((name, q)) => name == base && q.split('/').next().and_then(|q| q.parse().ok()) == Some(p),
            None => b == base,
        })
    }

    /// Whether the stage refined `base` for the guest atom `label` of phase `p`: a block of one
    /// cage (`base@p/cage`) or of one guest in it (`base@p/cage/guest`) covers that group's atoms.
    fn refined_guest(&self, base: &str, p: usize, project: &Project, label: &str) -> bool {
        let phase = &project.phases[p].name;
        self.blocks.iter().any(|b| {
            let Some((name, rest)) = b.split_once('@') else { return b == base };
            let mut part = rest.split('/');
            if name != base || part.next().and_then(|q| q.parse().ok()) != Some(p) {
                return false;
            }
            let (cage, guest) = (part.next(), part.next());
            cage.is_none_or(|c| {
                project.cages.iter().any(|g| g.phase == *phase && g.cage == c && guest.is_none_or(|n| g.guest.as_deref() == Some(n)) && g.atoms.iter().any(|a| a == label))
            })
        })
    }
}

/// The most molecules per cage the guests `groups` of one cage may hold together: 1, or what they
/// held at the start of the run when that was more.
pub(crate) fn theta_limit(start: Option<&Project>, groups: &[&CageGroup]) -> f64 {
    let held = |g: &&CageGroup| -> Option<f64> {
        let ph = start?.phases.iter().find(|ph| ph.name == g.phase)?;
        let a = ph.atoms.iter().find(|a| g.atoms.first() == Some(&a.label))?;
        Some(a.mult as f64 * a.occ / g.cages_per_cell)
    };
    groups.iter().filter_map(held).sum::<f64>().max(1.0) + THETA_SLACK
}

/// The lowest Uiso atom `i` of phase `p` may have: 0, or its value at the start of the run when
/// that was negative.
pub(crate) fn uiso_floor(start: Option<&Project>, p: usize, i: usize) -> f64 {
    let given = start.and_then(|s| s.phases.get(p)?.atoms.get(i)).and_then(|a| a.uiso.or(a.uij.map(|u| (u[0] + u[1] + u[2]) / 3.0)));
    given.filter(|u| *u < 0.0).map_or(0.0, |u| u - 1e-9)
}

fn over(limit: &Limit, v: f64, code: &str, what: String) -> Result<(), Reject> {
    match limit.broken(v) {
        Some(side) => {
            let bound = if side == "min" { limit.min } else { limit.max }.unwrap_or(f64::NAN);
            reject(&format!("{code}_{side}"), format!("{what} {v:.5} is {} its limit {bound}", if side == "min" { "below" } else { "above" }))
        }
        None => Ok(()),
    }
}

/// Judge the result of one least-squares call. `Err` names the first gate that it fails.
pub fn validate(project: &Project, fit: &Fit, c: &Check) -> Result<(), Reject> {
    if fit.aborted {
        return reject("aborted", "the least squares stopped without an accepted step".into());
    }
    if !fit.singular.is_empty() {
        return reject("singular", format!("no unique solution for {}", fit.singular.join(", ")));
    }
    if !fit.rwp.is_finite() {
        return reject("rwp", "Rwp is not finite".into());
    }
    if project.histogram.scale <= SCALE_FLOOR {
        return reject("hist_scale", "the histogram scale is not positive".into());
    }
    widths_positive(project)?;
    let lim = c.limits;
    for (name, l) in &lim.params {
        let value = ParamId::parse(name).and_then(|id| project.get(id));
        if let (Ok(v), true) = (value, fit.names.contains(name) || fit.dependent.iter().any(|d| d.name == *name)) {
            over(l, v, "limit", name.clone())?;
        }
    }
    for (p, ph) in project.phases.iter().enumerate() {
        let name = &ph.name;
        let start = c.start_cells.get(p).copied().unwrap_or(ph.cell);
        let drift = ph.cell[..3].iter().zip(&start[..3]).map(|(a, b)| (a / b - 1.0).abs()).fold(0.0, f64::max);
        if !(ph.cell.iter().all(|v| v.is_finite() && *v > 0.0) && drift <= CELL_DRIFT) {
            return reject("cell_drift", format!("cell of {name} is invalid or more than 5 % from the input cell"));
        }
        if ph.mustrain.value < 0.0 || !(0.0..=1.0).contains(&ph.mustrain.mix) {
            return reject("profile", format!("negative microstrain or a Lorentzian fraction outside 0 to 1 in {name}"));
        }
        if c.refined("mustrain", p) {
            over(&lim.microstrain, ph.mustrain.value, "microstrain", format!("microstrain of {name}"))?;
        }
        if c.refined("size", p) {
            over(&lim.size, ph.size.value, "size", format!("crystallite size (µm) of {name}"))?;
        }
        if !c.structural {
            continue;
        }
        let guest = guests(project, p).map_err(|e| Reject { code: "model".into(), message: e })?;
        let (host_o, host_h) = host(project, p).map_err(|e| Reject { code: "model".into(), message: e })?;
        for (i, a) in ph.atoms.iter().enumerate() {
            let label = format!("{name}/{}", a.label);
            let given = c.start.and_then(|s| s.phases.get(p)?.atoms.get(i)).map_or(1.0, |a| a.occ.max(1.0));
            if !(-THETA_SLACK..=given + THETA_SLACK).contains(&a.occ) {
                return reject("occupancy", format!("occupancy of {label} is {:.4}, outside 0 to 1", a.occ));
            }
            let Some(u) = a.uiso.filter(|_| a.adp == "I") else { continue };
            if !u.is_finite() || u < uiso_floor(c.start, p, i) {
                return reject("uiso_negative", format!("Uiso of {label} is {u:.4}"));
            }
            // A value tied to a refined one moved with it, so it is judged as well.
            let moved = || {
                let id = ParamId::Uiso(p, i).name();
                fit.names.contains(&id) || fit.dependent.iter().any(|d| d.name == id)
            };
            if guest.contains(&i) && !is_h(&a.element) && c.refined("guest_uiso", p) && (c.refined_guest("guest_uiso", p, project, &a.label) || moved()) {
                over(&lim.guest_uiso, u, "guest_uiso", format!("guest Uiso (Å²) of {label}"))?;
            }
            if host_o.contains(&i) && (c.refined("host_o", p) || c.refined("host_u", p)) {
                over(&lim.host_o_uiso, u, "host_o_uiso", format!("host O Uiso (Å²) of {label}"))?;
            }
            if host_h.contains(&i) && (c.refined("host_o", p) || c.refined("host_u", p)) {
                over(&lim.host_h_uiso, u, "host_h_uiso", format!("host H Uiso (Å²) of {label}"))?;
            }
        }
        let mut theta: Vec<(&str, Vec<(&CageGroup, f64)>)> = Vec::new();
        for g in project.cages.iter().filter(|g| g.phase == *name) {
            let Some(a) = ph.atoms.iter().find(|a| g.atoms.first() == Some(&a.label)) else { continue };
            let t = (g, a.mult as f64 * a.occ / g.cages_per_cell);
            match theta.iter_mut().find(|(c, _)| *c == g.cage) {
                Some((_, parts)) => parts.push(t),
                None => theta.push((&g.cage, vec![t])),
            }
        }
        for (cage, parts) in &theta {
            let sum: f64 = parts.iter().map(|(_, t)| t).sum();
            if let Some((_, t)) = parts.iter().find(|(g, t)| *t > theta_limit(c.start, &[g])) {
                return reject("cage_theta", format!("cage occupancy above 1 in {name}/{cage}: θ = {t:.4}"));
            }
            if sum > theta_limit(c.start, &parts.iter().map(|(g, _)| *g).collect::<Vec<_>>()) {
                let terms: Vec<String> = parts.iter().map(|(g, t)| format!("{} {t:.4}", guest_name(g))).collect();
                return reject("cage_sum", format!("more than one molecule per cage in {name}/{cage}: {} = {sum:.4}", terms.join(" + ")));
            }
        }
        if c.refined("guest_origin", p) || c.refined("guest_rot", p) {
            let cell = Cell::from_parameters(ph.cell[0], ph.cell[1], ph.cell[2], ph.cell[3], ph.cell[4], ph.cell[5])
                .map_err(|e| Reject { code: "cell_drift".into(), message: e })?;
            let v = cell.vectors();
            // Length (Å) of a difference of fractional positions, the nearest image taken.
            let apart = |a: [f64; 3], b: [f64; 3]| -> f64 {
                let d: [f64; 3] = std::array::from_fn(|k| (a[k] - b[k]) - (a[k] - b[k]).round());
                (0..3).map(|k| (d[0] * v[0][k] + d[1] * v[1][k] + d[2] * v[2][k]).powi(2)).sum::<f64>().sqrt()
            };
            for &(i, xyz0) in c.host.and_then(|r| r.guests.get(p)).map(Vec::as_slice).unwrap_or(&[]) {
                let dist = apart(ph.atoms[i].xyz, xyz0);
                if dist > lim.guest_shift_max {
                    return reject("guest_shift", format!("guest atom {name}/{} moved {dist:.2} Å from its start, more than {} Å", ph.atoms[i].label, lim.guest_shift_max));
                }
            }
            let ops = space_group(&ph.space_group).ok_or_else(|| Reject { code: "model".into(), message: format!("phase {name}: unknown space group") })?.full_ops();
            let water: Vec<[f64; 3]> = host_o.iter().flat_map(|&o| expand_site(&ops, ph.atoms[o].xyz, 1e-4)).collect();
            let grouped = |l: &String| project.cages.iter().any(|g| g.phase == ph.name && g.atoms.contains(l));
            for body in ph.bodies.iter().filter(|b| b.atoms.iter().all(grouped)) {
                let atoms: Vec<_> = body.atoms.iter().filter_map(|l| ph.atoms.iter().find(|a| a.label == *l)).collect();
                let elements: Vec<&str> = atoms.iter().map(|a| a.element.as_str()).collect();
                for (a, limit) in atoms.iter().zip(contact_limits(&elements, &body.xyz)) {
                    let least = water.iter().map(|w| apart(a.xyz, *w)).fold(f64::INFINITY, f64::min);
                    if least < limit {
                        return reject("guest_contact", format!("guest atom {name}/{} is {least:.2} Å from a host O, nearer than {limit} Å", a.label));
                    }
                }
            }
        }
        if let (Some(reference), true) = (c.host, c.refined("host_o", p) || c.refined("host_x", p)) {
            let cell = Cell::from_parameters(ph.cell[0], ph.cell[1], ph.cell[2], ph.cell[3], ph.cell[4], ph.cell[5])
                .map_err(|e| Reject { code: "cell_drift".into(), message: e })?;
            let v = cell.vectors();
            for &(i, xyz0, mult0) in reference.sites.get(p).map(Vec::as_slice).unwrap_or(&[]) {
                let a = &ph.atoms[i];
                let mult = site_multiplicity(project, p, a.xyz).map_err(|e| Reject { code: "model".into(), message: e })?;
                if mult != mult0 {
                    return reject("host_site", format!("host O {name}/{} changed its site: multiplicity {mult0} -> {mult}", a.label));
                }
                let d: Vec<f64> = (0..3).map(|k| a.xyz[k] - xyz0[k]).map(|d| d - d.round()).collect();
                let cart: Vec<f64> = (0..3).map(|k| d[0] * v[0][k] + d[1] * v[1][k] + d[2] * v[2][k]).collect();
                let dist = cart.iter().map(|x| x * x).sum::<f64>().sqrt();
                if dist > lim.host_shift_max {
                    return reject("host_shift", format!("host O {name}/{} moved {dist:.2} Å, more than {} Å", a.label, lim.host_shift_max));
                }
            }
        }
    }
    if let Some((other, r)) = joint_scale_violation(fit) {
        return reject("scale_correlation", format!("histogram scale and {other} are correlated, |r| = {:.3}", r.abs()));
    }
    Ok(())
}

/// The phase scale whose correlation with the histogram scale is 0.98 or more in a joint call.
pub fn joint_scale_violation(fit: &Fit) -> Option<(String, f64)> {
    let h = fit.names.iter().position(|n| n == ":0:Scale")?;
    fit.names.iter().enumerate().filter(|(i, n)| *i != h && n.ends_with(":0:Scale")).find_map(|(i, n)| {
        let r = fit.covariance[h][i] / (fit.sigma[h] * fit.sigma[i]);
        (r.abs() >= JOINT_SCALE_CORR).then(|| (n.clone(), r))
    })
}

/// Values no fit to the structures could have, as sentences for the result. The gates let them stay
/// because the run was given them; a θ above 1 is marked in the occupancy instead.
pub fn given_outside(project: &Project) -> Vec<String> {
    let mut out = Vec::new();
    for (p, ph) in project.phases.iter().enumerate() {
        let guest = guests(project, p).unwrap_or_default();
        for (i, a) in ph.atoms.iter().enumerate() {
            if let Some(u) = a.uiso.filter(|u| a.adp == "I" && *u < 0.0) {
                out.push(format!("Uiso of {}/{} is {u:.4} Å², below zero as given; no stage replaced it", ph.name, a.label));
            }
            // An occupancy of three digits can stand for 1.001.
            if a.occ > 1.002 && !guest.contains(&i) {
                out.push(format!("occupancy of {}/{} is {:.4}, above 1 as given; no stage replaced it", ph.name, a.label, a.occ));
            }
        }
    }
    out
}

/// Values above the warning level of their limit, as sentences for the result.
pub fn warnings(project: &Project) -> Vec<String> {
    let lim = &project.limits;
    let mut out = Vec::new();
    let above = |l: &Limit, v: f64| l.warn.is_some_and(|w| v > w);
    for (p, ph) in project.phases.iter().enumerate() {
        if above(&lim.microstrain, ph.mustrain.value) {
            out.push(format!("microstrain of {} is {:.0}, above {}", ph.name, ph.mustrain.value, lim.microstrain.warn.unwrap_or(0.0)));
        }
        let (Ok(guest), Ok((host_o, _))) = (guests(project, p), host(project, p)) else { continue };
        let mut host_u: Vec<f64> = host_o.iter().filter_map(|&i| ph.atoms[i].uiso).collect();
        host_u.sort_by(f64::total_cmp);
        let median = host_u.get(host_u.len() / 2).copied();
        for (i, a) in ph.atoms.iter().enumerate() {
            let Some(u) = a.uiso.filter(|_| a.adp == "I" && !is_h(&a.element)) else { continue };
            if guest.contains(&i) {
                if let Some(side) = lim.guest_uiso.broken(u) {
                    // No stage is accepted outside a limit, so this value came with the model.
                    let bound = if side == "min" { lim.guest_uiso.min } else { lim.guest_uiso.max }.unwrap_or(f64::NAN);
                    out.push(format!("guest Uiso of {}/{} is {u:.4} Å², outside its limit {bound} as given; no stage inside the limit replaced it", ph.name, a.label));
                } else if above(&lim.guest_uiso, u) {
                    out.push(format!("guest Uiso of {}/{} is {u:.3} Å², above {}", ph.name, a.label, lim.guest_uiso.warn.unwrap_or(0.0)));
                } else if median.is_some_and(|m| m > 0.0 && u > 5.0 * m) {
                    out.push(format!("guest Uiso of {}/{} is {u:.3} Å², more than five times the host O", ph.name, a.label));
                }
            } else if host_o.contains(&i) && above(&lim.host_o_uiso, u) {
                out.push(format!("host O Uiso of {}/{} is {u:.3} Å², above {}", ph.name, a.label, lim.host_o_uiso.warn.unwrap_or(0.0)));
            }
        }
    }
    out.dedup();
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn start() -> Project {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/golden/refine/syn_two_phase/start.json");
        Project::from_json(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn fit() -> Fit {
        Fit {
            names: vec![":0:Scale".into(), "0:0:Scale".into()],
            values: vec![1.0, 1.0],
            sigma: vec![0.1, 0.1],
            covariance: vec![vec![0.01, 0.0], vec![0.0, 0.01]],
            dependent: vec![],
            warnings: vec![],
            no_effect: vec![],
            singular: vec![],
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

    fn state(rwp: f64) -> State {
        State { project: start(), rwp, convergence: Convergence::Strict }
    }

    #[test]
    fn convergence_classes_are_distinct() {
        assert_eq!(convergence_class(true, 0.05), Convergence::Strict);
        assert_eq!(convergence_class(true, 0.5), Convergence::Acceptable);
        assert_eq!(convergence_class(false, 0.05), Convergence::Acceptable);
        assert_eq!(convergence_class(true, 1.5), Convergence::NotConverged);
        assert_eq!(convergence_class(true, f64::NAN), Convergence::NotConverged);
    }

    #[test]
    fn stability_needs_two_consecutive_hits_and_resets_on_a_jump() {
        let mut t = Tracker::new(vec![]);
        assert!(!t.push(state(5.0)));
        assert!(!t.push(state(5.001)));
        assert!(t.push(state(5.0015)));
        let mut t = Tracker::new(vec![]);
        t.push(state(5.0));
        t.push(state(5.001));
        assert!(!t.push(state(5.1)));
        assert_eq!(t.hits, 0);
        // A call that did not converge strictly never counts, whatever the values.
        let mut t = Tracker::new(vec![]);
        t.push(state(5.0));
        let mut loose = state(5.0);
        loose.convergence = Convergence::Acceptable;
        assert!(!t.push(loose) && t.hits == 0);
    }

    #[test]
    fn stability_sees_cell_occupancy_and_instrument_changes() {
        let (a, mut b) = (state(5.0), state(5.0));
        b.project.phases[0].cell[0] += 1e-4;
        assert!(stable_between(&a, &b, &Tolerance::default(), &[]).iter().any(|w| w.starts_with("cell")));
        let mut b = state(5.0);
        b.project.phases[0].atoms[9].occ += 2e-4;
        assert!(stable_between(&a, &b, &Tolerance::default(), &[]).iter().any(|w| w.starts_with("occ")));
        let mut b = state(5.0);
        b.project.histogram.instrument.u *= 1.001;
        assert!(stable_between(&a, &b, &Tolerance::default(), &[]).is_empty());
        assert_eq!(stable_between(&a, &b, &Tolerance::default(), &[Inst::U]), ["instrument:0:U"]);
    }

    #[test]
    fn joint_scale_correlation_gate() {
        let mut f = fit();
        assert!(joint_scale_violation(&f).is_none());
        f.covariance[0][1] = 0.0099;
        f.covariance[1][0] = 0.0099;
        assert_eq!(joint_scale_violation(&f).unwrap().0, "0:0:Scale");
        let p = start();
        let cells: Vec<[f64; 6]> = p.phases.iter().map(|ph| ph.cell).collect();
        let blocks = ["hist_scale".to_string(), "phase_scales".to_string()];
        let c = Check { limits: &p.limits, start_cells: &cells, start: None, host: None, blocks: &blocks, structural: false };
        assert_eq!(validate(&p, &f, &c).unwrap_err().code, "scale_correlation");
    }

    #[test]
    fn width_check_uses_the_whole_range_not_the_sign_of_one_coefficient() {
        let mut p = start();
        let i = &mut p.histogram.instrument;
        (i.u, i.v, i.w, i.x, i.y, i.z) = (2.0, -1.0, 5.0, 0.5, 4.0, 0.0);
        assert!(widths_positive(&p).is_ok());
        // σ² = U t² + V t + W has its minimum W − V²/4U at t = −V/2U, between grid points.
        let i = &mut p.histogram.instrument;
        (i.u, i.v, i.w) = (100.0, -40.0, 3.9999);
        let e = widths_positive(&p).unwrap_err();
        println!("{}", e.message);
        assert_eq!(e.code, "profile_widths");
    }

    #[test]
    fn every_gate_names_itself() {
        let base = start();
        let cells: Vec<[f64; 6]> = base.phases.iter().map(|ph| ph.cell).collect();
        let host = HostReference::of(&base).unwrap();
        let all = ["guest_occ", "guest_uiso", "host_o", "mustrain", "size", "cells"].map(String::from);
        let run = |edit: &dyn Fn(&mut Project, &mut Fit), blocks: &[String], structural: bool| -> Result<(), Reject> {
            let (mut p, mut f) = (base.clone(), fit());
            f.names = vec![":0:Zero".into()];
            f.covariance = vec![vec![1.0]];
            f.sigma = vec![1.0];
            edit(&mut p, &mut f);
            let c = Check { limits: &p.limits, start_cells: &cells, start: None, host: Some(&host), blocks, structural };
            validate(&p, &f, &c)
        };
        let code = |edit: &dyn Fn(&mut Project, &mut Fit)| run(edit, &all, true).map_err(|e| e.code).unwrap_err();
        assert!(run(&|_, _| {}, &all, true).is_ok());
        assert_eq!(code(&|_, f| f.aborted = true), "aborted");
        assert_eq!(code(&|_, f| f.singular = vec!["x".into()]), "singular");
        assert_eq!(code(&|_, f| f.rwp = f64::NAN), "rwp");
        assert_eq!(code(&|p, _| p.histogram.scale = 0.0), "hist_scale");
        assert_eq!(code(&|p, _| p.histogram.instrument.w = -50.0), "profile_widths");
        assert_eq!(code(&|p, _| p.phases[0].cell[..3].iter_mut().for_each(|a| *a *= 1.06)), "cell_drift");
        assert_eq!(code(&|p, _| p.phases[1].mustrain.mix = 1.2), "profile");
        assert_eq!(code(&|p, _| p.phases[0].mustrain.value = 40000.0), "microstrain_max");
        assert_eq!(code(&|p, _| p.phases[0].size.value = 0.01), "size_min");
        assert_eq!(code(&|p, _| p.phases[0].size.value = 9.995), "size_max");
        let guest = guests(&base, 0).unwrap()[0];
        let (host_o, _) = super::host(&base, 0).unwrap();
        assert_eq!(code(&|p, _| p.phases[0].atoms[guest].uiso = Some(0.25)), "guest_uiso_max");
        assert_eq!(code(&|p, _| p.phases[0].atoms[host_o[0]].uiso = Some(-0.01)), "uiso_negative");
        assert_eq!(code(&|p, _| p.phases[0].atoms[host_o[0]].uiso = Some(1.5)), "host_o_uiso_max");
        assert_eq!(code(&|p, _| p.phases[0].atoms[host_o[0]].occ = 1.01), "occupancy");
        // θ: two guests sharing one cage count together, 0.7 + 0.7 molecules here.
        assert_eq!(code(&|p, _| p.cages.push(p.cages[0].clone())), "cage_sum");        // A host O moved by more than 0.5 Å, and one moved onto another site.
        let free = host_o.iter().copied().find(|&i| base.free_coordinates(0, i).unwrap().len() >= 2).unwrap();
        let k = base.free_coordinates(0, free).unwrap()[0];
        assert_eq!(code(&|p, _| p.phases[0].atoms[free].xyz[k] += 0.06), "host_shift");
        assert_eq!(code(&|p, _| p.phases[0].atoms[free].xyz = [0.25, 0.0, 0.5]), "host_site");
        // A limit by parameter name applies to that parameter when the call refined it.
        let name = ParamId::Uiso(0, guest).name();
        let by_name = |p: &mut Project, f: &mut Fit| {
            p.limits.params.insert(name.clone(), Limit { min: None, max: Some(0.01), warn: None });
            f.names.push(name.clone());
            f.sigma.push(1.0);
            f.covariance = vec![vec![1.0, 0.0], vec![0.0, 1.0]];
        };
        assert_eq!(code(&by_name), "limit_max");
        // The atom gates are for structure stages; a gate on a block applies only when it was refined.
        assert!(run(&|p, _| p.phases[0].atoms[guest].uiso = Some(0.25), &all, false).is_ok());
        assert!(run(&|p, _| p.phases[0].atoms[guest].uiso = Some(0.25), &["guest_occ".to_string()], true).is_ok());
        assert!(run(&|p, _| p.phases[0].mustrain.value = 40000.0, &["mustrain@1".to_string()], true).is_ok());
        // A block of one cage is judged on the atoms of that cage.
        let cage = |i: usize| base.cages.iter().find(|g| g.atoms.contains(&base.phases[0].atoms[i].label)).unwrap().cage.clone();
        let other = guests(&base, 0).unwrap().into_iter().find(|&i| cage(i) != cage(guest) && base.phases[0].atoms[i].element != "H").unwrap();
        let one_cage = [format!("guest_uiso@0/{}", cage(guest))];
        assert_eq!(run(&|p, _| p.phases[0].atoms[guest].uiso = Some(0.25), &one_cage, true).unwrap_err().code, "guest_uiso_max");
        assert!(run(&|p, _| p.phases[0].atoms[other].uiso = Some(0.25), &one_cage, true).is_ok());
    }

    /// What a run was given is no fault of the run: a value outside the physical range may stay
    /// where it started, cage by cage and atom by atom, and may not go further.
    #[test]
    fn a_run_is_judged_on_what_it_changed() {
        let base = start();
        let cells: Vec<[f64; 6]> = base.phases.iter().map(|ph| ph.cell).collect();
        let blocks = ["guest_occ".to_string()];
        let mut f = fit();
        (f.names, f.covariance, f.sigma) = (vec![":0:Zero".into()], vec![vec![1.0]], vec![1.0]);
        let code = |p: &Project, start: Option<&Project>| {
            let c = Check { limits: &p.limits, start_cells: &cells, start, host: None, blocks: &blocks, structural: true };
            validate(p, &f, &c).err().map(|e| e.code)
        };
        let theta = |p: &mut Project, k: usize, to: f64| {
            let g = p.cages[k].clone();
            for a in p.phases.iter_mut().find(|ph| ph.name == g.phase).unwrap().atoms.iter_mut().filter(|a| g.atoms.contains(&a.label)) {
                a.occ = to * g.cages_per_cell / a.mult as f64;
            }
        };
        assert!(base.cages.len() > 1 && base.cages[0].cage != base.cages[1].cage);
        let mut given = base.clone();
        theta(&mut given, 0, 1.02);
        theta(&mut given, 1, 0.9);
        assert_eq!(code(&given, Some(&given)), None);
        assert!(matches!(code(&given, None).as_deref(), Some("cage_theta" | "occupancy")), "without a start the old rule stands");
        let mut worse = given.clone();
        theta(&mut worse, 0, 1.03);
        assert!(matches!(code(&worse, Some(&given)).as_deref(), Some("cage_theta" | "occupancy")));
        let mut other = given.clone();
        theta(&mut other, 1, 1.01);
        assert!(matches!(code(&other, Some(&given)).as_deref(), Some("cage_theta" | "occupancy")), "the first cage is no excuse for the second");
        // Two guests of one cage: their sum has its own start.
        let mut shared = base.clone();
        shared.cages.push(shared.cages[0].clone());
        let (mut a, mut b) = (shared.clone(), shared.clone());
        theta(&mut a, 0, 0.55);
        theta(&mut b, 0, 0.56);
        assert_eq!((code(&a, Some(&a)), code(&b, Some(&a)).as_deref()), (None, Some("cage_sum")));

        let (o, _) = super::host(&base, 0).unwrap();
        let mut given = base.clone();
        given.phases[0].atoms[o[0]].uiso = Some(-0.02);
        assert_eq!(code(&given, Some(&given)), None);
        assert_eq!(code(&given, None).as_deref(), Some("uiso_negative"));
        let mut worse = given.clone();
        worse.phases[0].atoms[o[0]].uiso = Some(-0.03);
        assert_eq!(code(&worse, Some(&given)).as_deref(), Some("uiso_negative"));
        let mut other = given.clone();
        other.phases[0].atoms[o[1]].uiso = Some(-0.01);
        assert_eq!(code(&other, Some(&given)).as_deref(), Some("uiso_negative"));
        // A value a run was given outside the range is named in its result.
        assert!(given_outside(&base).is_empty());
        given.phases[0].atoms[o[0]].occ = 1.05;
        let said = given_outside(&given);
        assert!(said.len() == 2 && said[0].contains("below zero") && said[1].contains("above 1"), "{said:?}");
    }

    #[test]
    fn warnings_follow_the_warning_levels() {
        let mut p = start();
        assert!(warnings(&p).is_empty());
        let guest = guests(&p, 0).unwrap()[0];
        p.phases[0].atoms[guest].uiso = Some(0.17);
        p.phases[1].mustrain.value = 12000.0;
        let w = warnings(&p);
        println!("{w:?}");
        assert!(w.iter().any(|s| s.contains("guest Uiso")) && w.iter().any(|s| s.contains("microstrain of Ih")));
        // Limits are part of the project and absent from its JSON while they are the defaults.
        assert!(!serde_json::to_string(&start()).unwrap().contains("guest_uiso"));
        p.limits.guest_uiso.max = Some(0.3);
        let back = Project::from_json(&serde_json::to_string(&p).unwrap()).unwrap();
        assert_eq!(back.limits, p.limits);
        // A value that came outside its limit is named, not moved.
        p.limits.guest_uiso.max = Some(0.1);
        let w = warnings(&p);
        assert!(w.iter().any(|s| s.contains("0.1700") && s.contains("outside its limit 0.1 as given")), "{w:?}");
        assert_eq!(p.phases[0].atoms[guest].uiso, Some(0.17));
    }
}
