// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! Guest molecules and the pose search for the page. Projects go in and come back as JSON text.

use serde::de::DeserializeOwned;
use wasm_bindgen::prelude::*;

use crate::io::export;
use crate::refine::guests::{self, Molecule, Pose};
use crate::refine::model::Project;
use crate::refine::search::{SearchEvent, SearchOptions, Target};
use crate::refine::search_session;
use crate::wasm::to_js;

pub(crate) fn fail(e: String) -> JsError {
    JsError::new(&e)
}

pub(crate) fn read<T: DeserializeOwned>(what: &str, v: JsValue) -> Result<T, JsError> {
    serde_wasm_bindgen::from_value(v).map_err(|e| JsError::new(&format!("{what}: {e}")))
}

/// A molecule handed over by the page, checked like one read from a file.
pub(crate) fn molecule(m: Molecule) -> Result<Molecule, String> {
    Ok(Molecule { title: m.title, ..Molecule::new(&m.name, m.elements, m.xyz)? })
}

fn pose(v: JsValue) -> Result<Pose, JsError> {
    if v.is_undefined() || v.is_null() {
        return Ok(Pose::default());
    }
    let p: Pose = read("pose", v)?;
    let norm = p.quaternion.iter().map(|x| x * x).sum::<f64>().sqrt();
    if !(p.offset.iter().all(|x| x.is_finite()) && norm.is_finite() && norm > 1e-12) {
        return Err(fail("pose: the offset must be finite and the quaternion must not be zero".into()));
    }
    Ok(p)
}

fn edited(project_json: &str, edit: impl FnOnce(&mut Project) -> Result<(), String>) -> Result<String, JsError> {
    let mut project = Project::from_json(project_json).map_err(fail)?;
    edit(&mut project).map_err(fail)?;
    export::to_json(&project).map_err(fail)
}

/// The built-in guest molecules: `{name, title, elements, xyz}` with Cartesian Å about the centre of
/// mass, and beside these `formula` and `source` (where the geometry comes from). An entry is
/// still a molecule for the calls that take one: they read the first four keys and drop the others.
#[wasm_bindgen]
pub fn guest_molecules() -> Result<JsValue, JsError> {
    to_js(&guests::library_info())
}

/// What reading `project_json` found worth telling: a list of sentences, as that a molecule of the
/// project stands for a built-in guest of the same name. Empty for most projects.
#[wasm_bindgen]
pub fn project_notes(project_json: &str) -> Result<JsValue, JsError> {
    to_js(&Project::from_json(project_json).map_err(fail)?.warnings)
}

/// A molecule from the ATOM and HETATM records of PDB text.
#[wasm_bindgen]
pub fn guest_from_pdb(name: &str, text: &str) -> Result<JsValue, JsError> {
    to_js(&Molecule::from_pdb(name, text).map_err(fail)?)
}

/// Project JSON with `molecule` in every `cage` of `phase` at occupancy `theta`, as one rigid body at
/// the cage centre or at `pose`. With `replace`, atoms on the cage centre go first. A molecule that
/// touches the host is placed all the same: `guest_contact` gives the warning for it.
#[wasm_bindgen]
pub fn place_guest(project_json: &str, phase: &str, cage: &str, molecule_js: JsValue, theta: f64, pose_js: JsValue, replace: bool) -> Result<String, JsError> {
    let m = molecule(read("molecule", molecule_js)?).map_err(fail)?;
    let p = pose(pose_js)?;
    edited(project_json, |project| guests::place_guest(project, phase, cage, &m, theta, &p, replace).map(drop))
}

/// The warning for `guest` in `cage` when a heavy atom of it is within 2 Å of a host oxygen, or null.
#[wasm_bindgen]
pub fn guest_contact(project_json: &str, phase: &str, guest: &str, cage: &str) -> Result<JsValue, JsError> {
    let project = Project::from_json(project_json).map_err(fail)?;
    to_js(&guests::guest_contact(&project, phase, guest, cage).map_err(fail)?)
}

/// How near `guest` in `cage` comes to the host water: `{heavy: [label, Å] | null, contact: {atom,
/// distance, limit} | null}`.
#[wasm_bindgen]
pub fn guest_clearance(project_json: &str, phase: &str, guest: &str, cage: &str) -> Result<JsValue, JsError> {
    let project = Project::from_json(project_json).map_err(fail)?;
    to_js(&guests::guest_clearance(&project, phase, guest, cage).map_err(fail)?)
}

/// Project JSON without the guest `guest` of `cage`.
#[wasm_bindgen]
pub fn remove_guest(project_json: &str, phase: &str, guest: &str, cage: &str) -> Result<String, JsError> {
    edited(project_json, |project| guests::remove_guest(project, phase, guest, cage))
}

/// Project JSON with the guests of the model `name` (`SC_only`, `SC_LC` or `pure`) built from `molecules`.
#[wasm_bindgen]
pub fn guest_hypothesis(project_json: &str, phase: &str, name: &str, molecules: JsValue) -> Result<String, JsError> {
    let list: Vec<Molecule> = read("molecules", molecules)?;
    let list = list.into_iter().map(molecule).collect::<Result<Vec<_>, _>>().map_err(fail)?;
    edited(project_json, |project| guests::hypothesis(project, phase, name, &list))
}

/// `{offset, quaternion}` of a guest in its cage.
#[wasm_bindgen]
pub fn guest_pose(project_json: &str, phase: &str, guest: &str, cage: &str) -> Result<JsValue, JsError> {
    let project = Project::from_json(project_json).map_err(fail)?;
    to_js(&guests::pose_of(&project, phase, guest, cage).map_err(fail)?)
}

/// Project JSON with a guest moved to `pose`. A pose that touches the host is applied all the same:
/// `guest_contact` gives the warning for it.
#[wasm_bindgen]
pub fn apply_pose(project_json: &str, phase: &str, guest: &str, cage: &str, pose_js: JsValue) -> Result<String, JsError> {
    let p = pose(pose_js)?;
    edited(project_json, |project| guests::apply_pose(project, phase, guest, cage, &p))
}

/// Keep a pose search for `targets` (`[{phase, guest, cage}]`) of a project JSON whose
/// `histogram.data.points` holds the pattern. `options`: `{seed, steps, restarts, radius, orientations}`.
#[wasm_bindgen]
pub fn guest_search_create(project_json: &str, targets: JsValue, options: JsValue) -> Result<u32, JsError> {
    let targets: Vec<Target> = read("targets", targets)?;
    let options: SearchOptions = if options.is_undefined() || options.is_null() { SearchOptions::default() } else { read("options", options)? };
    search_session::create(project_json, &targets, options).map_err(fail)
}

/// Up to `moves` moves (0: to the end); returns `{done, of, finished, best_rwp}`. `progress` gets
/// `{type: "step", done, of, restart, best_rwp}` every ten moves and `{type: "best", rwp, poses}` when
/// the best pose improves, and may call `guest_search_cancel`.
#[wasm_bindgen]
pub fn guest_search_run(handle: u32, moves: u32, progress: Option<js_sys::Function>) -> Result<JsValue, JsError> {
    let mut on_event = |e: &SearchEvent| -> Result<(), String> {
        let Some(f) = &progress else { return Ok(()) };
        let event = serde_wasm_bindgen::to_value(e).map_err(|e| e.to_string())?;
        f.call1(&JsValue::NULL, &event).map(drop).map_err(|e| format!("progress callback: {e:?}"))
    };
    to_js(&search_session::advance(handle, moves as usize, &mut on_event).map_err(fail)?)
}

#[wasm_bindgen]
pub fn guest_search_cancel(handle: u32) -> Result<(), JsError> {
    search_session::cancel(handle).map_err(fail)
}

/// `{ranked: [{rwp, poses: [{guest, cage, pose}], reached}], done, of, seed}` of a search, also of a stopped one.
#[wasm_bindgen]
pub fn guest_search_result(handle: u32) -> Result<JsValue, JsError> {
    to_js(&search_session::result(handle).map_err(fail)?)
}
