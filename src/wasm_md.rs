// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! Trajectory and MD-thermal exports. Files stay with the caller: it reads the byte ranges asked for
//! (`File.slice`) and hands over one frame at a time.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

use crate::md_thermal::apply;
use crate::md_thermal::average_f::{pattern, Factors, OnHost, Pattern, WholeBox};
use crate::md_thermal::pose::Poses;
use crate::md_thermal::uiso::{table, Collector, Options, Replicate, Table};
use crate::md_thermal::{CageKind, Reference, Setup};
use crate::refine::model::{CageGroup, Project};
use crate::traj::topo::Topology;
use crate::traj::{decode, index, tpr, Frame, Indexer, Kind};
use crate::wasm::{check_md_work, md_result, md_setup, to_js, MdRequest, SimResult};

fn fail(e: String) -> JsError {
    JsError::new(&e)
}

/// `undefined` and `null` give the default.
fn options<T: DeserializeOwned + Default>(v: JsValue) -> Result<T, JsError> {
    if v.is_undefined() || v.is_null() {
        return Ok(T::default());
    }
    serde_wasm_bindgen::from_value(v).map_err(|e| JsError::new(&e.to_string()))
}

/// Frame index of a trajectory, by the ranges it asks for.
#[wasm_bindgen]
pub struct TrajIndexer {
    inner: Option<Indexer>,
}

/// Start indexing a .trr, .xtc or .gro trajectory of `size` bytes: read the range of `want`, hand it to
/// `feed`, repeat until `want` is undefined, then `finish`.
#[wasm_bindgen]
pub fn traj_index(name: &str, size: f64) -> Result<TrajIndexer, JsError> {
    if !(0.0..9e15).contains(&size) {
        return Err(fail(format!("{name}: {size} is not a file size")));
    }
    Ok(TrajIndexer { inner: Some(Indexer::new(Kind::from_name(name).map_err(fail)?, size as u64)) })
}

#[wasm_bindgen]
impl TrajIndexer {
    fn inner(&self) -> Result<&Indexer, JsError> {
        self.inner.as_ref().ok_or_else(|| fail("the index is finished".into()))
    }

    /// [start, end) of the bytes to read next.
    pub fn want(&self) -> Result<Option<Vec<f64>>, JsError> {
        Ok(self.inner()?.want().map(|(a, b)| vec![a as f64, b as f64]))
    }

    pub fn feed(&mut self, bytes: &[u8]) -> Result<(), JsError> {
        self.inner.as_mut().ok_or_else(|| fail("the index is finished".into()))?.feed(bytes).map_err(fail)
    }

    /// Bytes looked at, of the whole file.
    pub fn progress(&self) -> Result<Vec<f64>, JsError> {
        let (a, b) = self.inner()?.progress();
        Ok(vec![a as f64, b as f64])
    }

    /// `{frames: [{start, end, atoms, step, time}], without_coordinates, cut}`
    pub fn finish(&mut self) -> Result<JsValue, JsError> {
        let i = self.inner.take().ok_or_else(|| fail("the index is finished".into()))?;
        to_js(&i.into_index().map_err(fail)?)
    }
}

#[derive(Serialize)]
struct FrameHead {
    step: i64,
    time: f64,
    /// Box vectors as rows, nm.
    cell: [[f64; 3]; 3],
}

/// Decode the frames in `bytes` (whole frames of one file): `[{step, time, cell, x}]` in nm, `x` a
/// Float32Array of 3 × atoms.
#[wasm_bindgen]
pub fn traj_frames(name: &str, bytes: &[u8]) -> Result<JsValue, JsError> {
    let kind = Kind::from_name(name).map_err(fail)?;
    let ix = index::index_bytes(kind, bytes).map_err(fail)?;
    if let Some(why) = ix.cut {
        return Err(fail(format!("{name}: {why}")));
    }
    let out = js_sys::Array::new();
    for f in ix.frames {
        let d = decode(kind, &bytes[f.start as usize..f.end as usize]).map_err(fail)?;
        let o = to_js(&FrameHead { step: d.step, time: d.time, cell: d.cell })?;
        let x = js_sys::Float32Array::from(d.x.as_flattened());
        js_sys::Reflect::set(&o, &"x".into(), &x).map_err(|e| JsError::new(&format!("{e:?}")))?;
        out.push(&o);
    }
    Ok(out.into())
}

#[derive(Serialize)]
struct TopologyInfo<'a> {
    atoms: usize,
    residues: &'a std::collections::BTreeMap<String, crate::traj::topo::ResidueCount>,
    warnings: &'a [String],
}

fn read_topology(name: &str, bytes: &[u8]) -> Result<Topology, String> {
    let at = |e: String| format!("{name}: {e}");
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "tpr" => tpr::read(bytes).map_err(at),
        "gro" => Topology::from_gro(std::str::from_utf8(bytes).map_err(|e| at(e.to_string()))?).map_err(at),
        _ => Err(at("a .gro or .tpr topology is expected".into())),
    }
}

/// Residues of a .gro or .tpr topology with their class and counts.
#[wasm_bindgen]
pub fn traj_topology(name: &str, bytes: &[u8]) -> Result<JsValue, JsError> {
    let t = read_topology(name, bytes).map_err(fail)?;
    to_js(&TopologyInfo { atoms: t.atoms.len(), residues: &t.residues, warnings: &t.warnings })
}

/// The frame that places the box on the reference: a .gro of its own, or the topology's.
fn align_frame(name: &str, topology: &[u8], align: Option<&[u8]>) -> Result<Frame, String> {
    match align {
        Some(a) => decode(Kind::Gro, a).map_err(|e| format!("alignment frame: {e}")),
        None if name.to_ascii_lowercase().ends_with(".gro") => {
            let ix = index::index_bytes(Kind::Gro, topology).map_err(|e| format!("{name}: {e}"))?;
            let f = &ix.frames[0];
            decode(Kind::Gro, &topology[f.start as usize..f.end as usize]).map_err(|e| format!("{name}: {e}"))
        }
        None => Err("a .tpr has no coordinates: give a .gro frame to align on".into()),
    }
}

/// Which guests, cages and frames.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct JobOptions {
    /// Guest molecules of the reference phase; the cage groups of the project when empty.
    pub groups: Vec<CageGroup>,
    /// Cages of the space group, where they are not those of sI, sII or sH in the standard setting.
    pub cages: Option<Vec<CageKind>>,
    #[serde(flatten)]
    pub uiso: Options,
    /// Names of the guests to average (method B); all when empty.
    pub guests: Vec<String>,
}

fn reference(project: &Project, phase: usize, o: &JobOptions) -> Result<Reference, String> {
    let ph = project.phases.get(phase).ok_or_else(|| format!("no phase {phase} in the project"))?;
    let groups = if o.groups.is_empty() { &project.cages } else { &o.groups };
    Reference::new(ph, groups, o.cages.clone())
}

/// What a replicate or an average was made from.
#[derive(Serialize)]
struct ReplicateInfo {
    align_rms: f64,
    cages: usize,
    guests: usize,
    warnings: Vec<String>,
}

fn info(s: &Setup) -> ReplicateInfo {
    ReplicateInfo { align_rms: s.align_rms, cages: s.cages.len(), guests: s.guests.len(), warnings: s.warnings.clone() }
}

/// Method A: displacement parameters.
#[wasm_bindgen]
pub struct MdUiso {
    reference: Reference,
    options: Options,
    setup: Option<Setup>,
    running: Option<Collector>,
    done: Vec<Replicate>,
}

/// Start method A on phase `phase` of a project. For every trajectory: `replicate`, then `push` each
/// frame, then `finish_replicate`; `table` at the end.
#[wasm_bindgen]
pub fn md_uiso(project_json: &str, phase: usize, job: JsValue) -> Result<MdUiso, JsError> {
    let o: JobOptions = options(job)?;
    let project = Project::from_json(project_json).map_err(fail)?;
    let reference = reference(&project, phase, &o).map_err(fail)?;
    Ok(MdUiso { reference, options: o.uiso, setup: None, running: None, done: Vec::new() })
}

#[wasm_bindgen]
impl MdUiso {
    pub fn replicate(&mut self, topology_name: &str, topology: &[u8], align: Option<Vec<u8>>) -> Result<JsValue, JsError> {
        if self.running.is_some() {
            return Err(fail("finish the running replicate first".into()));
        }
        let t = read_topology(topology_name, topology).map_err(fail)?;
        let a = align_frame(topology_name, topology, align.as_deref()).map_err(fail)?;
        let s = Setup::new(self.reference.clone(), &t, &a).map_err(fail)?;
        let out = to_js(&info(&s))?;
        self.running = Some(Collector::new(&s, self.options.clone()));
        self.setup.get_or_insert(s);
        Ok(out)
    }

    /// The bytes of one frame.
    pub fn push(&mut self, name: &str, bytes: &[u8]) -> Result<(), JsError> {
        let c = self.running.as_mut().ok_or_else(|| fail("no replicate is running".into()))?;
        let f = Kind::from_name(name).and_then(|k| decode(k, bytes)).map_err(fail)?;
        c.push(&f).map_err(fail)
    }

    /// Number of frames used.
    pub fn finish_replicate(&mut self) -> Result<usize, JsError> {
        let r = self.running.take().ok_or_else(|| fail("no replicate is running".into()))?.finish().map_err(fail)?;
        let n = r.frames;
        self.done.push(r);
        Ok(n)
    }

    pub fn table(&self) -> Result<JsValue, JsError> {
        let s = self.setup.as_ref().ok_or_else(|| fail("no trajectory was read".into()))?;
        to_js(&table(s, &self.done).map_err(fail)?)
    }
}

/// Method B: frame-averaged structure factors.
#[wasm_bindgen]
pub struct MdAverageF {
    kind: Average,
    selection: Options,
    seen: usize,
}

enum Average {
    OnHost { project: Box<Project>, reference: Reference, host: Box<OnHost>, setup: Option<Setup> },
    WholeBox { request: MdRequest, boxed: Option<(Topology, WholeBox)> },
}

#[derive(Serialize)]
struct OnHostResult {
    factors: Factors,
    /// None without observed points in the project.
    pattern: Option<Pattern>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
struct WholeBoxResult {
    #[serde(flatten)]
    pattern: SimResult,
    frames: usize,
}

#[derive(Debug, Deserialize)]
struct WholeBoxOptions {
    request: MdRequest,
    #[serde(flatten)]
    frames: Options,
}

/// Start method B. With a project, the guests named in `job.guests` are averaged on the fixed atoms of
/// phase `phase`; without one, the whole box is averaged and `job.request` is a `simulate_md` request.
#[wasm_bindgen]
pub fn md_average_f(project_json: Option<String>, phase: usize, job: JsValue) -> Result<MdAverageF, JsError> {
    let (kind, selection) = match project_json {
        Some(json) => {
            let o: JobOptions = options(job)?;
            let project = Project::from_json(&json).map_err(fail)?;
            let reference = reference(&project, phase, &o).map_err(fail)?;
            let host = OnHost::new(&project, phase, &reference, &o.guests).map_err(fail)?;
            (Average::OnHost { project: Box::new(project), reference, host: Box::new(host), setup: None }, o.uiso)
        }
        None => {
            let o: WholeBoxOptions = serde_wasm_bindgen::from_value(job).map_err(|e| JsError::new(&e.to_string()))?;
            md_setup(&o.request).map_err(fail)?;
            (Average::WholeBox { request: o.request, boxed: None }, o.frames)
        }
    };
    Ok(MdAverageF { kind, selection, seen: 0 })
}

#[wasm_bindgen]
impl MdAverageF {
    pub fn replicate(&mut self, topology_name: &str, topology: &[u8], align: Option<Vec<u8>>) -> Result<JsValue, JsError> {
        let t = read_topology(topology_name, topology).map_err(fail)?;
        self.seen = 0;
        match &mut self.kind {
            Average::OnHost { reference, setup, .. } => {
                let a = align_frame(topology_name, topology, align.as_deref()).map_err(fail)?;
                let s = Setup::new(reference.clone(), &t, &a).map_err(fail)?;
                let out = to_js(&info(&s))?;
                *setup = Some(s);
                Ok(out)
            }
            Average::WholeBox { request, boxed } => {
                if boxed.is_some() {
                    return Err(fail("a whole-box average takes one trajectory: boxes of other runs have another origin".into()));
                }
                let (inst, x) = md_setup(request).map_err(fail)?;
                let d0 = crate::pattern::d_min(&inst, &x, request.sim.lattice_scale);
                let w = WholeBox::new(&t, request.include_h, d0);
                let warnings = t.warnings.clone();
                *boxed = Some((t, w));
                to_js(&warnings)
            }
        }
    }

    /// The bytes of one frame.
    pub fn push(&mut self, name: &str, bytes: &[u8]) -> Result<(), JsError> {
        let f = Kind::from_name(name).and_then(|k| decode(k, bytes)).map_err(fail)?;
        if !self.selection.wants(f.time, &mut self.seen) {
            return Ok(());
        }
        match &mut self.kind {
            Average::OnHost { host, setup, .. } => {
                let s = setup.as_ref().ok_or_else(|| fail("no replicate is running".into()))?;
                host.add_frame(s, &f).map_err(fail)
            }
            Average::WholeBox { request, boxed } => {
                let (t, w) = boxed.as_mut().ok_or_else(|| fail("no replicate is running".into()))?;
                if w.frames == 0 {
                    let atoms = t.atoms.iter().filter(|a| a.element.is_some_and(|e| request.include_h || e != "H")).count();
                    let cell = crate::cell::Cell::from_vectors(f.cell.map(|r| r.map(|v| 10.0 * v))).map_err(fail)?;
                    check_md_work(atoms, cell.volume(), w.d_min()).map_err(fail)?;
                }
                w.push(&f).map_err(fail)
            }
        }
    }

    /// `{factors, pattern, warnings}` of the guests on their host, or the pattern of the whole box with
    /// its number of frames.
    pub fn finish(&mut self) -> Result<JsValue, JsError> {
        match &mut self.kind {
            Average::OnHost { project, host, .. } => {
                let factors = host.finish().map_err(fail)?;
                let mut warnings = factors.warnings.clone();
                let pattern = match project.histogram.data.points {
                    Some(_) => Some(pattern(project, factors.phase, &factors.f2).map_err(fail)?),
                    None => {
                        warnings.push("the project has no observed points, so there is no pattern".into());
                        None
                    }
                };
                to_js(&OnHostResult { factors, pattern, warnings })
            }
            Average::WholeBox { request, boxed } => {
                let (_, w) = boxed.take().ok_or_else(|| fail("no trajectory was read".into()))?;
                let frames = w.frames;
                let model = w.finish().map_err(fail)?;
                let (inst, x) = md_setup(request).map_err(fail)?;
                to_js(&WholeBoxResult { pattern: md_result(&model, &inst, x, request), frames })
            }
        }
    }
}

fn project_and(project: &Project, key: &str, value: JsValue) -> Result<JsValue, JsError> {
    let out = js_sys::Object::new();
    for (key, value) in [("project", crate::wasm::project_to_js(project)?), (key, value)] {
        js_sys::Reflect::set(&out, &key.into(), &value).map_err(|e| JsError::new(&format!("{e:?}")))?;
    }
    Ok(out.into())
}

/// Put the Uiso of a method-A table into a project: `{project, applied}`. `options` is
/// `{mode: "hold" | "start" | "limit", width: {relative: w} | {absolute: w}}`; without it the
/// values are held, as before. `applied` says which parameters got which value and how, and is
/// what `release_md_uiso` takes.
#[wasm_bindgen]
pub fn apply_md_uiso(project_json: &str, table: JsValue, options: JsValue) -> Result<JsValue, JsError> {
    let table: Table = serde_wasm_bindgen::from_value(table).map_err(|e| JsError::new(&format!("table: {e}")))?;
    let options: apply::ApplyOptions = self::options(options)?;
    let mut project = Project::from_json(project_json).map_err(fail)?;
    let applied = apply::apply_md_uiso_with(&mut project, &table, &options).map_err(fail)?;
    project_and(&project, "applied", to_js(&applied)?)
}

/// Take back the hold or the windows of an `applied` that `apply_md_uiso` returned:
/// `{project, released}`. The MD values stay as the start of a refinement; with `restore` true the
/// Uiso from before come back.
#[wasm_bindgen]
pub fn release_md_uiso(project_json: &str, applied: JsValue, restore: Option<bool>) -> Result<JsValue, JsError> {
    let applied: apply::Applied = serde_wasm_bindgen::from_value(applied).map_err(|e| JsError::new(&format!("applied: {e}")))?;
    let mut project = Project::from_json(project_json).map_err(fail)?;
    let released = apply::release_md_uiso(&mut project, &applied, restore.unwrap_or(false)).map_err(fail)?;
    project_and(&project, "released", to_js(&released)?)
}

/// The typical pose of each guest in its cage, over the frames of one or more runs.
#[wasm_bindgen]
pub struct MdPoses {
    reference: Reference,
    poses: Poses,
    setup: Option<Setup>,
}

/// Start the poses of the guests of phase `phase`: those named in `guests`, or all of them.
#[wasm_bindgen]
pub fn md_pose(project_json: &str, phase: usize, guests: JsValue) -> Result<MdPoses, JsError> {
    let guests: Vec<String> = options(guests)?;
    let project = Project::from_json(project_json).map_err(fail)?;
    let reference = reference(&project, phase, &JobOptions::default()).map_err(fail)?;
    let poses = Poses::new(&project, phase, &reference, &guests).map_err(fail)?;
    Ok(MdPoses { reference, poses, setup: None })
}

#[wasm_bindgen]
impl MdPoses {
    pub fn replicate(&mut self, topology_name: &str, topology: &[u8], align: Option<Vec<u8>>) -> Result<JsValue, JsError> {
        let t = read_topology(topology_name, topology).map_err(fail)?;
        let a = align_frame(topology_name, topology, align.as_deref()).map_err(fail)?;
        let s = Setup::new(self.reference.clone(), &t, &a).map_err(fail)?;
        let out = to_js(&info(&s))?;
        self.setup = Some(s);
        Ok(out)
    }

    /// The bytes of one frame.
    pub fn push(&mut self, name: &str, bytes: &[u8]) -> Result<(), JsError> {
        let s = self.setup.as_ref().ok_or_else(|| fail("no replicate is running".into()))?;
        let f = Kind::from_name(name).and_then(|k| decode(k, bytes)).map_err(fail)?;
        self.poses.add_frame(s, &f).map_err(fail)
    }

    /// `[{guest, cage, pose, spread, share, n, warning}]`
    pub fn finish(&self) -> Result<JsValue, JsError> {
        to_js(&self.poses.finish().map_err(fail)?)
    }
}
