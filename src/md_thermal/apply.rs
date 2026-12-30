// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! The Uiso of an MD table in a refinement: held, as a start, or as a window; and taken back.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::uiso::Table;
use super::{cartesian, norm, standard_cages, sub};
use crate::cell::Cell;
use crate::refine::model::{Constraint, Limit, Phase, Project};
use crate::refine::params::ParamId;
use crate::symmetry::{expand_site, space_group, SITE_TOL};
use crate::traj::topo::Periodic;

/// Relative difference accepted between the cell of the table and that of the phase.
const CELL_TOL: f64 = 0.03;

/// How the Uiso of an MD table enter a refinement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// Set and hold: the values stay fixed.
    #[default]
    Hold,
    /// Set as the start of a refinement: nothing is held.
    Start,
    /// Set, and keep a refinement inside a window around each value (`limits.params`, which the
    /// gates of the checked routines read).
    Limit,
}

/// Half-width of the window of [`Mode::Limit`]: `u·(1 ± relative)` or `u ± absolute` Å², never below zero.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Width {
    Relative(f64),
    Absolute(f64),
}

/// Settings of [`apply_md_uiso_with`]; the default holds the values.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ApplyOptions {
    pub mode: Mode,
    /// Needed by [`Mode::Limit`], not taken by the others.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<Width>,
}

/// One Uiso that came from the MD table.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MdValue {
    /// Parameter name, as `0::AUiso:9`.
    pub name: String,
    pub label: String,
    /// Å².
    pub uiso: f64,
    /// What the atom had before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub was: Option<f64>,
    /// Not in the table: it follows a table site by a constraint of the project.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub follower: bool,
    /// The window written to `limits.params` ([`Mode::Limit`]) and the limit the name had before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<Limit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit_was: Option<Limit>,
}

/// What [`apply_md_uiso`] did: where each value came from and what was changed to keep it, enough
/// for [`release_md_uiso`] to take that back.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Applied {
    pub phase: String,
    /// Atoms that got the Uiso of the table.
    pub sites: Vec<String>,
    /// Atoms (hydrogens, usually) that follow them by a constraint of the project.
    pub followers: Vec<String>,
    pub warnings: Vec<String>,
    #[serde(default)]
    pub mode: Mode,
    /// Every parameter that got a value from the table or through a constraint.
    #[serde(default)]
    pub values: Vec<MdValue>,
    /// [`Mode::Hold`]: the `hold` row that was added, the Uiso equations it made redundant and
    /// took out, and the refinement marks it cleared.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hold: Option<Constraint>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dropped: Vec<Constraint>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unmarked: Vec<String>,
}

/// What [`release_md_uiso`] took back.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct Released {
    pub phase: String,
    /// Parameters that are no longer held.
    pub freed: Vec<String>,
    /// Parameters whose window went (the limit they had before is back).
    pub limits: Vec<String>,
    /// Uiso equations and refinement marks put back.
    pub rows: usize,
    pub marks: Vec<String>,
    pub warnings: Vec<String>,
}

/// Set and hold the Uiso of the atoms that `table` names. Sites without a counterpart are listed in
/// the warnings and left as they are.
pub fn apply_md_uiso(project: &mut Project, table: &Table) -> Result<Applied, String> {
    apply_md_uiso_with(project, table, &ApplyOptions::default())
}

/// Set the Uiso of the atoms that `table` names, and hold them, leave them to be refined, or bound
/// their refinement, as `options.mode` says. Atoms that follow a table site by a constraint get
/// the value the constraint gives. Sites without a counterpart are listed in the warnings and left
/// as they are. On an error the project is as it was.
pub fn apply_md_uiso_with(project: &mut Project, table: &Table, options: &ApplyOptions) -> Result<Applied, String> {
    let window = |u: f64| -> Result<Option<Limit>, String> {
        let half = match (options.mode, options.width) {
            (Mode::Limit, Some(Width::Relative(w))) if w.is_finite() && w > 0.0 => w * u,
            (Mode::Limit, Some(Width::Absolute(w))) if w.is_finite() && w > 0.0 => w,
            (Mode::Limit, Some(w)) => return Err(format!("the width {w:?} of the Uiso window must be positive")),
            (Mode::Limit, None) => return Err("mode limit needs a width: {relative: 0.5} for u·(1 ± 0.5), or {absolute: 0.01} for u ± 0.01 Å²".into()),
            (_, Some(_)) => return Err("a width is only taken by mode limit".into()),
            (_, None) => return Ok(None),
        };
        Ok(Some(Limit { min: Some((u - half).max(0.0)), max: Some(u + half), warn: None }))
    };
    window(1.0)?;
    let mut p = project.clone();
    let i = phase_of(&p, table)?;
    let phase = &mut p.phases[i];
    let mut out = Applied {
        phase: phase.name.clone(),
        sites: Vec::new(),
        followers: Vec::new(),
        warnings: Vec::new(),
        mode: options.mode,
        values: Vec::new(),
        hold: None,
        dropped: Vec::new(),
        unmarked: Vec::new(),
    };
    let mut values: BTreeMap<usize, f64> = BTreeMap::new();
    for r in &table.rows {
        let what = format!("{} {} ({}, {})", r.residue, r.site, r.cage, r.element);
        let found = phase.atoms.iter().position(|a| r.mapped && a.label == r.site && a.element == r.element);
        let Some(k) = found else {
            out.warnings.push(format!("{what}: no such atom in phase {}; not used", phase.name));
            continue;
        };
        if let Some(cage) = cage_at(phase, phase.atoms[k].xyz)?.filter(|c| *c != r.cage) {
            out.warnings.push(format!("{what}: the atom is in cage {cage}; not used"));
            continue;
        }
        if phase.atoms[k].adp != "I" {
            out.warnings.push(format!("{what}: the atom is anisotropic; left as it is"));
            continue;
        }
        if !(r.uiso.is_finite() && r.uiso > 0.0) {
            return Err(format!("{what}: Uiso {} is not a displacement parameter", r.uiso));
        }
        if values.insert(k, r.uiso).is_some() {
            return Err(format!("{what}: the table gives this atom twice"));
        }
    }
    if values.is_empty() {
        return Err(format!("no site of the table is an atom of phase {}", phase.name));
    }
    out.sites = values.keys().map(|k| phase.atoms[*k].label.clone()).collect();
    let mut rows = std::mem::take(&mut p.constraints);
    let all = rows.clone();
    // A Uiso equation left with one unknown gives its value; those between known values are dropped.
    loop {
        let before = values.len();
        rows.retain(|c| !follow(c, i, &p, &mut values));
        if values.len() == before {
            break;
        }
    }
    let phase = &mut p.phases[i];
    for (k, u) in &values {
        let a = &mut phase.atoms[*k];
        let follower = !out.sites.contains(&a.label);
        out.values.push(MdValue { name: ParamId::Uiso(i, *k).name(), label: a.label.clone(), uiso: *u, was: a.uiso, follower, limit: None, limit_was: None });
        a.uiso = Some(*u);
        if follower {
            out.followers.push(a.label.clone());
        }
    }
    let rest: Vec<&str> = (0..phase.atoms.len()).filter(|k| !values.contains_key(k)).map(|k| phase.atoms[k].label.as_str()).collect();
    if !rest.is_empty() {
        out.warnings.push(format!("not in the table, Uiso as it was: {}", rest.join(", ")));
    }
    match options.mode {
        Mode::Hold => {
            let vars: Vec<String> = values.keys().map(|k| ParamId::Uiso(i, *k).name()).collect();
            out.unmarked = p.refine.iter().filter(|n| vars.contains(n)).cloned().collect();
            p.refine.retain(|n| !vars.contains(n));
            out.dropped = all.into_iter().filter(|c| !rows.contains(c)).collect();
            let hold = Constraint { kind: "hold".into(), mults: vec![1.0; vars.len()], vars, total: None };
            rows.push(hold.clone());
            out.hold = Some(hold);
            p.constraints = rows;
        }
        // The equations stay: a refinement moves the followers with their site.
        Mode::Start | Mode::Limit => p.constraints = all,
    }
    if options.mode == Mode::Limit {
        for v in out.values.iter_mut().filter(|v| !v.follower) {
            v.limit = window(v.uiso)?;
            v.limit_was = v.limit.and_then(|l| p.limits.params.insert(v.name.clone(), l));
        }
    }
    // The class limit of the routines stays in force beside a window.
    if let (Some(max), true) = (p.limits.guest_uiso.max, options.mode != Mode::Hold) {
        for v in out.values.iter().filter(|v| !v.follower && v.limit.and_then(|l| l.max).unwrap_or(v.uiso) > max) {
            out.warnings.push(format!(
                "{}: the MD Uiso {:.4} Å²{} is above the guest Uiso limit {max} Å² of the project (limits.guest_uiso.max); the checked routines refuse a refined value above that limit",
                v.label,
                v.uiso,
                if v.limit.is_some() { " or its window" } else { "" }
            ));
        }
    }
    *project = p;
    Ok(out)
}

/// Take back what [`apply_md_uiso_with`] did to keep its values: the `hold` row goes and the Uiso
/// equations and refinement marks it replaced come back ([`Mode::Hold`]); the windows go and the
/// limits they replaced come back ([`Mode::Limit`]). The values stay, as the start of a
/// refinement, unless `restore` asks for the Uiso from before. What was changed by hand since is
/// left alone and named in the warnings. On an error the project is as it was.
pub fn release_md_uiso(project: &mut Project, applied: &Applied, restore: bool) -> Result<Released, String> {
    let mut p = project.clone();
    let i = p.phases.iter().position(|ph| ph.name == applied.phase).ok_or_else(|| format!("no phase {:?} to release the MD Uiso of", applied.phase))?;
    for v in &applied.values {
        let same = matches!(ParamId::parse(&v.name), Ok(ParamId::Uiso(q, k)) if q == i && p.phases[i].atoms.get(k).is_some_and(|a| a.label == v.label));
        if !same {
            return Err(format!("{} is no longer the Uiso of {}/{}: the atoms of the project changed since the MD values were applied", v.name, applied.phase, v.label));
        }
    }
    let mut out = Released { phase: applied.phase.clone(), ..Released::default() };
    if let Some(hold) = &applied.hold {
        match p.constraints.iter().position(|c| c == hold) {
            Some(k) => {
                p.constraints.remove(k);
                out.freed = hold.vars.clone();
                for row in &applied.dropped {
                    if !p.constraints.contains(row) {
                        p.constraints.push(row.clone());
                        out.rows += 1;
                    }
                }
                for name in &applied.unmarked {
                    if !p.refine.contains(name) {
                        p.refine.push(name.clone());
                        out.marks.push(name.clone());
                    }
                }
            }
            None => out.warnings.push("the hold of the MD Uiso is no longer in the project; nothing to free".into()),
        }
    }
    for v in &applied.values {
        let Some(limit) = v.limit else { continue };
        if p.limits.params.get(&v.name) != Some(&limit) {
            out.warnings.push(format!("the limit of {} ({}) was changed since; left as it is", v.name, v.label));
            continue;
        }
        match v.limit_was {
            Some(was) => p.limits.params.insert(v.name.clone(), was),
            None => p.limits.params.remove(&v.name),
        };
        out.limits.push(v.name.clone());
    }
    if restore {
        for v in &applied.values {
            if let Ok(ParamId::Uiso(_, k)) = ParamId::parse(&v.name) {
                p.phases[i].atoms[k].uiso = v.was;
            }
        }
    }
    *project = p;
    Ok(out)
}

/// The phase with the framework of the table.
fn phase_of(p: &Project, table: &Table) -> Result<usize, String> {
    let same = |ph: &Phase| {
        space_group(&ph.space_group).is_some_and(|s| s.symbol == table.space_group)
            && ph.cell.iter().zip(&table.cell).all(|(a, b)| (a / b - 1.0).abs() <= CELL_TOL)
    };
    let hits: Vec<usize> = (0..p.phases.len()).filter(|&i| same(&p.phases[i])).collect();
    match hits[..] {
        [i] => Ok(i),
        [] => Err(format!(
            "the table is for {} with cell {:.3?}; no phase of the project has this framework",
            table.space_group, table.cell
        )),
        _ => Err(format!("{} phases of the project have the framework of the table", hits.len())),
    }
}

/// Cage nearest to a site, where the cages of the setting are known.
fn cage_at(phase: &Phase, x: [f64; 3]) -> Result<Option<String>, String> {
    let sg = space_group(&phase.space_group).ok_or("unknown space group")?;
    let [a, b, c, al, be, ga] = phase.cell;
    let m = Cell::from_parameters(a, b, c, al, be, ga)?.vectors();
    let p = Periodic::new(m)?;
    let ops = sg.full_ops();
    let mut best: Option<(f64, String)> = None;
    for k in standard_cages(sg.symbol) {
        for centre in expand_site(&ops, k.centre, SITE_TOL) {
            let d = norm(p.min_image(cartesian(&m, sub(x, centre))));
            if best.as_ref().is_none_or(|b| d < b.0) {
                best = Some((d, k.cage.clone()));
            }
        }
    }
    Ok(best.map(|b| b.1))
}

/// True when row `c` ties Uiso of phase `i` that are all known now; the last unknown one is added.
fn follow(c: &Constraint, i: usize, p: &Project, values: &mut BTreeMap<usize, f64>) -> bool {
    let atoms: Option<Vec<usize>> = c
        .vars
        .iter()
        .map(|v| match ParamId::parse(v) {
            Ok(ParamId::Uiso(q, k)) if q == i && k < p.phases[i].atoms.len() => Some(k),
            _ => None,
        })
        .collect();
    let Some(atoms) = atoms.filter(|a| a.len() == c.mults.len() && a.iter().any(|k| values.contains_key(k))) else { return false };
    let unknown: Vec<usize> = (0..atoms.len()).filter(|&k| !values.contains_key(&atoms[k])).collect();
    match c.kind.as_str() {
        "hold" => false,
        "equiv" => {
            // Every term times its multiplier is the same; where the known ones differ, nothing follows.
            let terms: Vec<f64> = (0..atoms.len()).filter_map(|k| Some(values.get(&atoms[k])? * c.mults[k])).collect();
            let common = terms[0];
            if terms.iter().any(|t| (t / common - 1.0).abs() > 1e-6) {
                return unknown.is_empty();
            }
            for u in unknown {
                values.insert(atoms[u], common / c.mults[u]);
            }
            true
        }
        _ => match unknown[..] {
            [] => true,
            [u] => {
                let known: f64 = (0..atoms.len()).filter(|k| *k != u).map(|k| c.mults[k] * values[&atoms[k]]).sum();
                let v = (c.total.unwrap_or(0.0) - known) / c.mults[u];
                let good = v.is_finite() && v > 0.0;
                if good {
                    values.insert(atoms[u], v);
                }
                good
            }
            _ => false,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::md_thermal::uiso::Row;

    fn start() -> Project {
        let path = format!("{}/fixtures/golden/refine/syn_si_ch4/start.json", env!("CARGO_MANIFEST_DIR"));
        Project::from_json(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn table(p: &Project) -> Table {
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
            rows: vec![row("SMC", "SC", 0.021), row("LMC", "LC", 0.044)],
            frames: vec![1],
            site_moves: vec![0],
            cage_changes: vec![0],
            warnings: vec![],
            notes: vec![],
        }
    }

    #[test]
    fn values_are_set_held_and_followed_by_the_hydrogens() {
        let mut p = start();
        p.refine = vec!["0::AUiso:0".into()];
        let t = table(&p);
        let index = |l: &str| p.phases[0].atoms.iter().position(|a| a.label == l).unwrap();
        let (c, h) = (index("LMC"), index("LMH1"));
        p.refine.push(ParamId::Uiso(0, c).name());
        let done = apply_md_uiso(&mut p, &t).unwrap();
        println!("{done:?}");
        assert_eq!(done.sites.len(), 2);
        assert!(done.followers.iter().any(|l| l == "LMH1") && done.followers.iter().any(|l| l.starts_with("SMH")));
        let u = |k: usize| p.phases[0].atoms[k].uiso.unwrap();
        assert!((u(c) - 0.044).abs() < 1e-15 && (u(h) - 0.066).abs() < 1e-12, "{} {}", u(c), u(h));
        let held = p.constraints.last().unwrap();
        assert!(held.kind == "hold" && held.vars.contains(&ParamId::Uiso(0, c).name()) && held.vars.contains(&ParamId::Uiso(0, h).name()));
        assert_eq!(p.refine, ["0::AUiso:0"]);
        assert!(done.warnings.len() == 1 && done.warnings[0].contains("Uiso as it was"), "{:?}", done.warnings);
        crate::refine::constraints::ConstraintMap::new(&p, &[ParamId::Uiso(0, c), ParamId::Frac(0, c)]).unwrap();
    }

    fn uiso_of(p: &Project, label: &str) -> f64 {
        p.phases[0].atoms.iter().find(|a| a.label == label).unwrap().uiso.unwrap()
    }

    fn var(p: &Project, label: &str) -> String {
        ParamId::Uiso(0, p.phases[0].atoms.iter().position(|a| a.label == label).unwrap()).name()
    }

    /// The default is the hold of before, and its result says what was done.
    #[test]
    fn the_default_mode_holds_and_records_where_the_values_came_from() {
        let start = start();
        let t = table(&start);
        let (mut a, mut b) = (start.clone(), start.clone());
        let plain = apply_md_uiso(&mut a, &t).unwrap();
        let held = apply_md_uiso_with(&mut b, &t, &ApplyOptions { mode: Mode::Hold, width: None }).unwrap();
        assert_eq!(a, b);
        assert_eq!(plain, held);
        assert_eq!(ApplyOptions::default().mode, Mode::Hold);
        assert_eq!(plain.mode, Mode::Hold);
        let of = |label: &str| plain.values.iter().find(|v| v.label == label).unwrap();
        assert_eq!((of("LMC").uiso, of("LMC").follower, of("LMC").was), (0.044, false, start.phases[0].atoms.iter().find(|x| x.label == "LMC").unwrap().uiso));
        assert!(of("LMH1").follower && (of("LMH1").uiso - 0.066).abs() < 1e-12 && of("LMH1").name == var(&start, "LMH1"));
        assert_eq!(plain.values.len(), plain.sites.len() + plain.followers.len());
        assert_eq!(plain.hold.as_ref(), a.constraints.last());
        assert!(!plain.dropped.is_empty() && plain.dropped.iter().all(|c| start.constraints.contains(c) && !a.constraints.contains(c)));
        // Old and new callers read each other's records.
        let json = serde_json::to_string(&plain).unwrap();
        assert!(json.contains("\"mode\":\"hold\""), "{json}");
        assert_eq!(serde_json::from_str::<Applied>(&json).unwrap(), plain);
        let old: Applied = serde_json::from_str(r#"{"phase":"sI-CH4","sites":["LMC"],"followers":[],"warnings":[]}"#).unwrap();
        assert!(old.mode == Mode::Hold && old.values.is_empty() && old.hold.is_none());
        let o: ApplyOptions = serde_json::from_str(r#"{"mode":"limit","width":{"relative":0.5}}"#).unwrap();
        assert_eq!(o, ApplyOptions { mode: Mode::Limit, width: Some(Width::Relative(0.5)) });
        assert_eq!(serde_json::from_str::<ApplyOptions>("{}").unwrap(), ApplyOptions::default());
    }

    /// `start` sets the values and what follows them, and leaves everything free to refine.
    #[test]
    fn start_mode_sets_the_values_and_holds_nothing() {
        let mut p = start();
        p.refine = vec![var(&p, "LMC")];
        let before = p.clone();
        let done = apply_md_uiso_with(&mut p, &table(&before), &ApplyOptions { mode: Mode::Start, width: None }).unwrap();
        assert_eq!(done.mode, Mode::Start);
        assert!((uiso_of(&p, "LMC") - 0.044).abs() < 1e-15 && (uiso_of(&p, "SMC") - 0.021).abs() < 1e-15);
        assert!((uiso_of(&p, "LMH1") - 0.066).abs() < 1e-12, "the hydrogens start at 1.5 times their carbon");
        assert_eq!(p.constraints, before.constraints, "no hold, and the riding equations stay");
        assert_eq!((&p.refine, &p.limits), (&before.refine, &before.limits));
        assert!(done.hold.is_none() && done.dropped.is_empty() && done.unmarked.is_empty() && done.values.iter().all(|v| v.limit.is_none()));
        // The values can be refined: the carbon is free and the hydrogen follows it.
        let vary = crate::refine::recipe::vary_list(&p, &["guest_uiso".to_string()]).unwrap();
        let map = crate::refine::constraints::ConstraintMap::new(&p, &vary).unwrap();
        assert_eq!(map.independent.len(), 2, "one Uiso per cage");
        let mut held = before.clone();
        apply_md_uiso(&mut held, &table(&before)).unwrap();
        assert!(crate::refine::constraints::ConstraintMap::new(&held, &vary).unwrap().independent.is_empty(), "against the hold, which leaves none");
        // Nothing to take back but the values.
        let mut q = p.clone();
        let back = release_md_uiso(&mut q, &done, false).unwrap();
        assert!(q == p && back.freed.is_empty() && back.limits.is_empty());
        release_md_uiso(&mut q, &done, true).unwrap();
        assert_eq!(q, before);
    }

    /// `limit` writes a window per table site where the gates read it.
    #[test]
    fn limit_mode_writes_a_window_around_each_md_value() {
        let before = start();
        let t = table(&before);
        let (smc, lmc) = (var(&before, "SMC"), var(&before, "LMC"));
        let mut p = before.clone();
        p.limits.params.insert(lmc.clone(), Limit { min: None, max: Some(0.5), warn: None });
        let with_own = p.clone();
        let done = apply_md_uiso_with(&mut p, &t, &ApplyOptions { mode: Mode::Limit, width: Some(Width::Relative(0.5)) }).unwrap();
        let near = |l: &Limit, lo: f64, hi: f64| (l.min.unwrap() - lo).abs() < 1e-12 && (l.max.unwrap() - hi).abs() < 1e-12 && l.warn.is_none();
        assert!(near(&p.limits.params[&smc], 0.0105, 0.0315) && near(&p.limits.params[&lmc], 0.022, 0.066), "{:?}", p.limits.params);
        assert_eq!(p.limits.params.len(), 2, "the hydrogens follow their carbon and get no window of their own");
        assert_eq!(p.constraints, before.constraints);
        assert!((uiso_of(&p, "LMC") - 0.044).abs() < 1e-15 && (uiso_of(&p, "LMH1") - 0.066).abs() < 1e-12);
        let of = |label: &str| done.values.iter().find(|v| v.label == label).unwrap();
        assert_eq!(of("LMC").limit, Some(p.limits.params[&lmc]));
        assert_eq!((of("LMC").limit_was, of("SMC").limit_was), (Some(Limit { min: None, max: Some(0.5), warn: None }), None));
        assert!(of("LMH1").limit.is_none());
        // Released: the window goes and the limit from before is back; restored: the old values too.
        let mut q = p.clone();
        let back = release_md_uiso(&mut q, &done, true).unwrap();
        assert_eq!(q, with_own);
        assert_eq!(back.limits.len(), 2);
        // A window the user changed since is theirs.
        let mut q = p.clone();
        q.limits.params.get_mut(&smc).unwrap().max = Some(0.04);
        let back = release_md_uiso(&mut q, &done, false).unwrap();
        assert!(back.limits == [lmc.clone()] && back.warnings.len() == 1 && q.limits.params[&smc].max == Some(0.04), "{back:?}");

        // An absolute width, floored at zero.
        let mut p = before.clone();
        apply_md_uiso_with(&mut p, &t, &ApplyOptions { mode: Mode::Limit, width: Some(Width::Absolute(0.03)) }).unwrap();
        assert!(near(&p.limits.params[&smc], 0.0, 0.051) && near(&p.limits.params[&lmc], 0.014, 0.074), "{:?}", p.limits.params);

        // A window that reaches above the class limit of the routines is said so.
        let mut big = t.clone();
        big.rows[1].uiso = 0.18;
        let mut p = before.clone();
        let done = apply_md_uiso_with(&mut p, &big, &ApplyOptions { mode: Mode::Limit, width: Some(Width::Relative(0.5)) }).unwrap();
        assert!(done.warnings.iter().any(|w| w.contains("LMC") && w.contains("limits.guest_uiso.max")), "{:?}", done.warnings);

        // Failure QA: the width is needed, positive, and for this mode only.
        for (options, want) in [
            (ApplyOptions { mode: Mode::Limit, width: None }, "needs a width"),
            (ApplyOptions { mode: Mode::Limit, width: Some(Width::Relative(0.0)) }, "must be positive"),
            (ApplyOptions { mode: Mode::Limit, width: Some(Width::Absolute(f64::NAN)) }, "must be positive"),
            (ApplyOptions { mode: Mode::Start, width: Some(Width::Relative(0.5)) }, "only taken by mode limit"),
        ] {
            let mut p = before.clone();
            let e = apply_md_uiso_with(&mut p, &t, &options).unwrap_err();
            assert!(e.contains(want), "{e}");
            assert_eq!(p, before);
        }
    }

    /// Release is the inverse of the hold: the row goes, the equations and marks come back.
    #[test]
    fn release_takes_the_hold_back() {
        let mut before = start();
        before.refine = vec!["0::AUiso:0".into(), var(&before, "LMC")];
        let mut p = before.clone();
        let done = apply_md_uiso(&mut p, &table(&before)).unwrap();
        assert_eq!(done.unmarked, [var(&before, "LMC")]);
        let held = p.clone();
        let back = release_md_uiso(&mut p, &done, false).unwrap();
        println!("{back:?}");
        assert!(!p.constraints.iter().any(|c| c.kind == "hold"));
        let sorted = |p: &Project| {
            let mut rows: Vec<String> = p.constraints.iter().map(|c| format!("{c:?}")).collect();
            rows.sort();
            rows
        };
        assert_eq!(sorted(&p), sorted(&before), "every equation the hold replaced is back");
        assert_eq!(back.rows, done.dropped.len());
        assert_eq!((p.refine.len(), back.marks.clone()), (2, vec![var(&before, "LMC")]));
        assert_eq!(back.freed, done.hold.as_ref().unwrap().vars);
        assert!((uiso_of(&p, "LMC") - 0.044).abs() < 1e-15, "the MD values stay as a start");
        // With the old values too, the project is the one from before the table.
        let mut q = held.clone();
        release_md_uiso(&mut q, &done, true).unwrap();
        assert_eq!((&q.phases, &q.limits, &q.refine, sorted(&q)), (&before.phases, &before.limits, &before.refine, sorted(&before)));

        // A hold that is gone, and atoms that changed, are said and nothing is guessed.
        let mut q = held.clone();
        q.constraints.retain(|c| c.kind != "hold");
        let alone = q.clone();
        let back = release_md_uiso(&mut q, &done, false).unwrap();
        assert!(q == alone && back.freed.is_empty() && back.warnings[0].contains("no longer in the project"), "{back:?}");
        let mut q = held.clone();
        q.phases[0].atoms.remove(0);
        let stale = q.clone();
        let e = release_md_uiso(&mut q, &done, false).unwrap_err();
        assert!(e.contains("changed since"), "{e}");
        assert_eq!(q, stale);
        let mut other = done.clone();
        other.phase = "nope".into();
        assert!(release_md_uiso(&mut held.clone(), &other, false).unwrap_err().contains("no phase"));
    }

    #[test]
    fn atoms_tied_to_different_values_keep_theirs() {
        let mut p = start();
        let t = table(&p);
        let var = |l: &str| ParamId::Uiso(0, p.phases[0].atoms.iter().position(|a| a.label == l).unwrap()).name();
        let vars = vec![var("SMC"), var("LMC"), var("O1")];
        p.constraints.push(Constraint { kind: "equiv".into(), mults: vec![1.0; 3], vars, total: None });
        let before = p.phases[0].atoms[0].clone();
        assert_eq!(before.label, "O1");
        let done = apply_md_uiso(&mut p, &t).unwrap();
        assert_eq!(p.phases[0].atoms[0], before);
        assert!(done.warnings[0].contains("O1,"));
    }

    #[test]
    fn unmapped_sites_are_listed_and_not_guessed() {
        let mut p = start();
        let before = p.phases.clone();
        let mut t = table(&p);
        t.rows[0].mapped = false;
        t.rows.push(Row { site: "X9".into(), ..t.rows[1].clone() });
        t.rows[1].cage = "SC".into();
        let e = apply_md_uiso(&mut p, &t).unwrap_err();
        assert!(e.contains("no site of the table"), "{e}");
        assert_eq!(p.phases, before);
        t.rows[1].cage = "LC".into();
        let done = apply_md_uiso(&mut p, &t).unwrap();
        assert_eq!(done.sites, ["LMC"]);
        assert!(done.warnings.iter().any(|w| w.contains("X9")) && done.warnings.iter().any(|w| w.contains("SMC") && w.contains("not used")));
        assert!(done.warnings.last().unwrap().contains("SMC"));
        assert_eq!(p.phases[0].atoms.iter().find(|a| a.label == "SMC"), before[0].atoms.iter().find(|a| a.label == "SMC"));
    }

    #[test]
    fn another_framework_is_an_error() {
        let mut p = start();
        let before = p.clone();
        let mut t = table(&p);
        t.cell = t.cell.map(|v| if v < 80.0 { 17.2 } else { v });
        assert!(apply_md_uiso(&mut p, &t).unwrap_err().contains("no phase of the project has this framework"));
        let mut t = table(&p);
        t.space_group = "F d -3 m".into();
        assert!(apply_md_uiso(&mut p, &t).unwrap_err().contains("framework"));
        let mut t = table(&p);
        t.rows.push(t.rows[0].clone());
        assert!(apply_md_uiso(&mut p, &t).unwrap_err().contains("twice"));
        let mut t = table(&p);
        t.rows[0].uiso = f64::NAN;
        assert!(apply_md_uiso(&mut p, &t).unwrap_err().contains("not a displacement"));
        assert_eq!(p, before);
    }
}
