// SPDX-License-Identifier: Apache-2.0
// Load the wasm-pack `--target web` build in Node and exercise every export once.
// Usage: node tools/wasm_smoke.mjs   (after: wasm-pack build --target web --release --out-dir web/pkg)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const pkg = new URL("../web/pkg/", import.meta.url);
const mod = await import(new URL("clavisxrd.js", pkg).href);
await mod.default({ module_or_path: readFileSync(fileURLToPath(new URL("clavisxrd_bg.wasm", pkg))) });

const refs = mod.list_references();
const sim = mod.simulate("sII-THF", {
  wavelengths: [[1.540598, 1.0]],
  two_theta_min: 5,
  two_theta_max: 60,
  step: 0.02,
  lattice_scale: 1.0,
  zero_shift: 0.0,
});
if (sim.y.length !== sim.two_theta.length || sim.ticks.length === 0) throw new Error("bad simulation");
const base = { two_theta_min: 5, two_theta_max: 60, step: 0.02, lattice_scale: 1.0, zero_shift: 0.0 };
const doublet = mod.simulate("sI-CH4", { ...base, wavelengths: [[1.540598, 1.0], [1.544426, 0.5]] });
if (doublet.y.length !== doublet.two_theta.length) throw new Error("bad Kα1+Kα2 simulation");
for (const bad of [
  { ...base, wavelengths: [[0.05, 1.0]] },
  { ...base, wavelengths: [[1.540598, 1.0]], step: 1e-10 },
]) {
  let threw = false;
  try {
    mod.simulate("sI-CH4", bad);
  } catch {
    threw = true;
  }
  if (!threw) throw new Error(`simulate accepted ${JSON.stringify(bad)}`);
}
let rejected = false;
try {
  mod.parse_experimental("a b c");
} catch {
  rejected = true;
}
if (!rejected) throw new Error("parse_experimental accepted garbage");
const exp = mod.parse_experimental("10 5 1\n10.5 6 2\n");
if (exp.two_theta.length !== 2) throw new Error("bad experimental parse");
console.log(`version ${mod.version()}, ${sim.two_theta.length} points, ${sim.ticks.length} ticks`);
console.log(`OK ${refs.length} references`);

const gro = readFileSync(fileURLToPath(new URL("../fixtures/md/222_S1_inputH2O.gro", import.meta.url)), "utf8");
const info = mod.parse_md(gro);
if (info.atoms !== 1104 || info.dropped_virtual !== 368 || info.frames !== 1 || info.elements.O !== 368) throw new Error(`bad parse_md ${JSON.stringify(info)}`);
const md = mod.simulate_md(gro, 0, { ...base, two_theta_max: 40, wavelengths: [[1.540598, 1.0]] });
if (md.y.length !== md.two_theta.length || md.ticks.length === 0) throw new Error("bad simulate_md");
const noH = mod.simulate_md(gro, 0, { ...base, two_theta_max: 40, wavelengths: [[1.540598, 1.0]], include_h: false, uiso: 0.01 });
if (noH.y.every((v, i) => v === md.y[i])) throw new Error("include_h/uiso ignored");
let unknown = "";
try {
  mod.parse_md("t\n 1\n    1XXX    QQ1    1   0.100   0.200   0.300\n   1.0 1.0 1.0\n");
} catch (e) {
  unknown = String(e.message ?? e);
}
if (!unknown.includes("QQ1")) throw new Error(`unknown atom name not reported: ${unknown}`);
console.log(`OK md (${info.atoms} atoms, ${md.ticks.length} ticks)`);

const check = (ok, what) => {
  if (!ok) throw new Error(`FAIL ${what}`);
  console.log(`PASS ${what}`);
};
const pmma = [
  "data_pmma", "_cell_length_a 6", "_cell_length_b 5", "_cell_length_c 7",
  "_cell_angle_alpha 90", "_cell_angle_beta 90", "_cell_angle_gamma 90",
  "_symmetry_space_group_name_H-M 'P m m a'",
  "loop_", "_atom_site_label", "_atom_site_type_symbol", "_atom_site_fract_x", "_atom_site_fract_y",
  "_atom_site_fract_z", "_atom_site_U_iso_or_equiv",
  "W1 Wa 0.1 0.2 0.3 0.03", "O1 O 0.25 0 0.4 0.02", "",
].join("\n");
const st = mod.parse_structure(pmma);
check(st.space_group === "P m m a" && st.laue === "mmm" && st.atoms.map((a) => a.mult).join() === "8,2", "parse_structure H-M-only Pmma");
const sreq = { ...base, wavelengths: [[1.540598, 1.0]] };
const sx = mod.simulate_structure(st.handle, sreq);
check(sx.y.length === sx.two_theta.length && sx.y.some((v) => v > 0) && sx.warnings.length === 0, "simulate_structure X-ray");
const sn = mod.simulate_structure(st.handle, { ...sreq, radiation: "neutron" });
check(sn.y.some((v) => v > 0) && sn.y.some((v, i) => Math.abs(v - sx.y[i]) > 1e-9 * Math.max(1, Math.abs(v))), "simulate_structure neutron");
const wide = mod.simulate_structure(st.handle, { ...sreq, two_theta_max: 90 });
check(wide.warnings.length === 1 && wide.warnings[0].includes("Wa"), "pseudo-atom range warning at 2θ = 90° Cu Kα");
let missing = "";
try {
  mod.parse_structure(pmma.replace("_cell_length_b 5\n", ""));
} catch (e) {
  missing = String(e.message ?? e);
}
check(missing.includes("_cell_length_b"), "malformed CIF names the missing tag");
check(refs.length === 8 && refs.some((r) => r.id === "TBAB-P-4") && refs.some((r) => r.id === "LaB6"), "list_references includes the semiclathrates, dry ice and the LaB6 standard");

const fitDir = new URL("../fixtures/golden/refine/syn_si_ch4/", import.meta.url);
const fitText = (n) => readFileSync(fileURLToPath(new URL(n, fitDir)), "utf8");
const project = JSON.parse(fitText("start.json"));
project.histogram.data.points = mod.parse_experimental(fitText("data.csv"));
const recipe = JSON.stringify(mod.list_recipes().find((r) => r.name === "hydrate_default"));
const handle = mod.fit_create(JSON.stringify(project));
const events = [];
const fit = mod.fit_run(handle, recipe, (e) => events.push(e.kind));
const golden = JSON.parse(fitText("final.json"));
check(
  fit.converged && Math.abs(fit.rwp - golden.Rwp) < 0.3 && ["cycle", "scan", "stage"].every((k) => events.includes(k)),
  `fit: syn_si_ch4 Rwp ${fit.rwp.toFixed(4)} (GSAS-II ${golden.Rwp.toFixed(4)})`,
);
const { y_calc, y_bkg, y_obs, diff } = fit.curves;
check(
  [y_calc, y_bkg, y_obs, diff].every((c) => c.length === fit.nobs) && fit.ticks[0].ticks.length > 50 && fit.occupancy.cages.length === 2,
  "fit: curves, ticks and occupancy",
);
check(Math.abs(mod.fit_result(handle).rwp - fit.rwp) < 1e-12, "fit: fit_result returns the finished run");
check(fit.rp > 0 && fit.rp < fit.rwp && Math.abs(fit.r_exp - fit.rwp / fit.gof) < 1e-12, `fit: Rp ${fit.rp.toFixed(4)} and Rexp ${fit.r_exp.toFixed(4)} = Rwp / GOF`);
check(Math.abs(fit.chi2 - (fit.rwp / fit.r_exp) ** 2) < 1e-9 && Math.abs(fit.chi2 - fit.gof ** 2) < 1e-12, `fit: chi2 ${fit.chi2.toFixed(4)} = (Rwp / Rexp)^2`);
{
  const c = fit.correlation;
  const n = c.names.length;
  const refined = fit.parameters.filter((p) => p.refined).map((p) => p.name);
  const square = c.matrix.length === n && c.matrix.every((r) => r.length === n);
  const unit = square && c.matrix.every((r, i) => r[i] === 1);
  const symmetric = square && c.matrix.every((r, i) => r.every((v, j) => Math.abs(v - c.matrix[j][i]) < 1e-12 && Math.abs(v) <= 1 + 1e-9));
  check(n > 1 && c.total === n && JSON.stringify(c.names) === JSON.stringify(refined) && c.sigma.length === n && unit && symmetric, `fit: correlation matrix of ${n} values, symmetric with a unit diagonal`);
}
const stopped = mod.fit_run(handle, recipe, (e) => e.kind === "stage" && mod.fit_cancel(handle));
check(stopped.cancelled && stopped.stages.length === 1, "fit: fit_cancel stops the run");
const fails = (f) => {
  try {
    f();
  } catch (e) {
    return String(e.message ?? e);
  }
  return "";
};
const broken = structuredClone(project);
broken.histogram.scale = "one";
check(fails(() => mod.fit_create(JSON.stringify(broken))).includes('"scale"'), "fit: malformed project names the field");
delete broken.histogram.scale;
check(fails(() => mod.fit_create(JSON.stringify(broken))).includes("`scale`"), "fit: missing field is named");
check(fails(() => mod.fit_run(handle, "{}")).includes("`name`"), "fit: malformed recipe names the field");

// A checked routine on the two-phase synthetic case, with the profile its pattern was simulated with.
const twoDir = new URL("../fixtures/golden/refine/syn_two_phase/", import.meta.url);
const two = JSON.parse(readFileSync(fileURLToPath(new URL("start.json", twoDir)), "utf8"));
Object.assign(two.histogram.instrument, { U: 3, V: -3, W: 5, X: 0.5, Y: 4 });
two.histogram.data.points = mod.parse_experimental(readFileSync(fileURLToPath(new URL("data.csv", twoDir)), "utf8"));
check(mod.list_recipes().map((r) => r.name).join() === "hydrate_default,identify,quantify,structure,irf", "list_recipes: the staged recipe and four routines");
const steps = [];
const began = Date.now();
const quant = mod.fit_run(mod.fit_create(JSON.stringify(two)), JSON.stringify(mod.list_recipes().find((r) => r.name === "quantify")), (e) => e.kind === "step" && steps.push(`${e.name} ${e.index}/${e.of}`));
const wf = quant.weight_fractions.map((w) => `${w.phase} ${w.fraction.toFixed(4)}`);
check(
  ["stable_candidate", "needs_review"].includes(quant.checked.status) && wf.length === 2 && Math.abs(quant.weight_fractions[0].fraction - 0.9777) < 0.03 &&
    Array.isArray(quant.checked.held) && Array.isArray(quant.checked.warnings) && quant.checked.background.initial.length === quant.nobs && steps.join() === "lebail 1/2,scales 2/2",
  `quantify: status ${quant.checked.status}, ${wf.join(", ")} (simulated 0.9777, 0.0223), Rwp ${quant.rwp.toFixed(3)}, ${quant.stages.length} stages, ${((Date.now() - began) / 1000).toFixed(1)} s`,
);
const prm = mod.export_instprm(JSON.stringify(two));
check(prm.startsWith("#GSAS-II instrument parameter file") && /\nU:3(\.0)?\n/.test(prm) && fails(() => mod.export_instprm("{}")) !== "", "export_instprm");
check(fails(() => mod.fit_run(handle, recipe, () => { throw new Error("stop here"); })).includes("stop here"), "fit: callback error is returned");
check(fails(() => mod.fit_result(4242)).includes("4242"), "fit: unknown handle");

const bytes = (n) => readFileSync(fileURLToPath(new URL(`../fixtures/golden/${n}`, import.meta.url)));
const tif = bytes("image/syn.tif");
const imageCase = JSON.parse(bytes("image/cases.json")).cases.syn_tilt;
const im = mod.parse_image(tif);
const flat = mod.integrate_image(tif, bytes("image/syn_mask.bmp"), JSON.stringify(imageCase.controls));
const rows = bytes("image/syn_tilt.csv").toString().trim().split("\n").slice(1).map((l) => l.split(",").map(Number));
check(im.width === 512 && im.height === 512 && flat.two_theta.length === rows.length, "image: synthetic image integrated");
const peak = Math.max(...rows.map((r) => r[1]));
check(
  rows.every((r, i) => r[1] < 1e-3 * peak || Math.abs(flat.patterns[0].intensity[i] / r[1] - 1) < 1e-3),
  "image: pattern matches GSAS-II",
);
for (const n of [4000, tif.length - 1]) {
  const message = fails(() => mod.parse_image(tif.subarray(0, n)));
  check(/offset \d+/.test(message), `image: ${message}`);
}
check(mod.parse_image(tif).sum === im.sum, "image: module works after the error");

const gpx = mod.parse_gpx(bytes("gpx/syn.gpx"));
check(gpx.project.phases.length === 2 && gpx.histograms.length === 2 && gpx.warnings.length > 0, "gpx: synthetic project read");
check(mod.parse_gpx(bytes("gpx/syn.gpx"), "PWDR syn tof").project.histogram.instrument.type === "PNT", "gpx: second histogram by name");
check(fails(() => mod.parse_gpx(Buffer.from("cos\nsystem\n(S'true'\ntR."))).includes("not allowed"), "gpx: code in a pickle is refused");
const json = mod.project_to_json(gpx.project);
check(json === mod.project_to_json(mod.project_from_json(json)), "project JSON round trip");
check(fails(() => mod.project_from_json("{}")) !== "", "project JSON: empty object refused");
const cif = mod.export_cif(json, 0);
check(mod.parse_structure(cif).atoms.length === gpx.project.phases[0].atoms.length, "export_cif read back");
check(mod.export_csv(json).startsWith("two_theta,obs,calc,bkg,diff,sigma\n"), "export_csv");
const zip = mod.export_bundle(json);
check(zip[0] === 0x50 && zip[1] === 0x4b && Buffer.from(zip).includes("make_gpx.py"), `export_bundle (${zip.length} bytes)`);
check(fails(() => mod.export_cif(json, 9)).includes("9"), "export_cif: unknown phase");
const fromGpx = mod.fit_create(json);
check(fromGpx > 0, "fit_create takes the project of a gpx");

const ice = mod.parse_structure(readFileSync(fileURLToPath(new URL("../fixtures/structures/Ih.cif", import.meta.url)), "utf8"));
const instprm = bytes("tof/instrument_pnt.instprm").toString();
const tofReq = { radiation: "tof", instprm, tof_min: 2000, tof_max: 20000, step: 0.001 };
const tof = mod.simulate_structure(ice.handle, tofReq);
check(tof.tof.length === tof.y.length && tof.ticks.length > 20 && tof.y.some((v) => v > 0), "TOF: simulated");
check(fails(() => mod.simulate_structure(ice.handle, { ...tofReq, instprm: instprm.replace("difC", "x") })).includes("difC"), "TOF: missing difC named");

// A TRR of the sI methane box whose carbons oscillate by 0.2 Å: Uiso = 0.2²/2 Å².
const box = readFileSync(fileURLToPath(new URL("../fixtures/md/sI_CH4_222.gro", import.meta.url)));
const lines = box.toString().split("\n");
const atoms = Number(lines[1]);
const trrFrame = (k) => {
  const out = [];
  const int = (v) => out.push(v >> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255);
  const real = (v) => out.push(...new Uint8Array(new Float32Array([v]).buffer).reverse());
  [1993, 13, 12].forEach(int);
  out.push(...Buffer.from("GMX_trn_file"));
  [0, 0, 36, 0, 0, 0, 0, 12 * atoms, 0, 0, atoms, k, 0].forEach(int);
  [k, 0].forEach(real);
  lines[2 + atoms].trim().split(/\s+/).map(Number).flatMap((b, i) => [0, 1, 2].map((j) => (i === j ? b : 0))).forEach(real);
  for (const line of lines.slice(2, 2 + atoms)) {
    const guest = line.slice(5, 10).includes("CH4");
    for (const c of [0, 1, 2]) real(Number(line.slice(20 + 8 * c, 28 + 8 * c)) + (guest ? 0.02 * Math.sin(2 * Math.PI * (k / 8 + c / 3)) : 0));
  }
  return Uint8Array.from(out);
};
const trr = Buffer.concat(Array.from({ length: 16 }, (_, k) => trrFrame(k)));
const indexer = mod.traj_index("run.trr", trr.length);
let reads = 0;
for (let w = indexer.want(); w; w = indexer.want()) reads += indexer.feed(trr.subarray(...w)) ?? w[1] - w[0];
const index = indexer.finish();
check(index.frames.length === 16 && index.frames[5].time === 5 && reads < 0.05 * trr.length, `traj_index: 16 frames from ${reads} of ${trr.length} bytes`);
check(mod.traj_topology("box.gro", box).atoms === atoms, "traj_topology");
const part = trr.subarray(index.frames[2].start, index.frames[3].end);
const decoded = mod.traj_frames("run.trr", part);
check(decoded.length === 2 && decoded[1].x.length === 3 * atoms && decoded[1].time === 3, "traj_frames");
const md16 = (job) => {
  job.replicate("box.gro", box);
  for (const f of index.frames) job.push("run.trr", trr.subarray(f.start, f.end));
  return job;
};
const startJson = fitText("start.json");
const methodA = md16(mod.md_uiso(startJson, 0));
methodA.finish_replicate();
const uisoTable = methodA.table();
check(uisoTable.rows.length === 2 && uisoTable.rows.every((r) => Math.abs(r.uiso / 0.02 - 1) < 0.02), `md_uiso: ${uisoTable.rows.map((r) => `${r.site} ${r.uiso.toFixed(5)}`).join(", ")} (0.02)`);
check(md16(mod.md_average_f(startJson, 0)).finish().factors.frames === 16, "md_average_f: guests on their host");
check(md16(mod.md_average_f(undefined, 0, { request: { ...sreq, two_theta_max: 20 }, stride: 8 })).finish().frames === 2, "md_average_f: whole box");
const applied = mod.apply_md_uiso(startJson, uisoTable);
check(
  applied.project.phases[0].atoms.find((x) => x.label === "LMC").uiso === uisoTable.rows.find((r) => r.site === "LMC").uiso && mod.fit_create(JSON.stringify({ ...applied.project, histogram: project.histogram })) > 0,
  "apply_md_uiso",
);
check(fails(() => mod.apply_md_uiso(startJson, { ...uisoTable, space_group: "F d -3 m" })).includes("framework"), "apply_md_uiso: another framework refused");
const mdPoses = md16(mod.md_pose(startJson, 0)).finish();
check(
  mdPoses.length === 2 && mdPoses.every((p) => p.n > 0 && Math.hypot(...p.pose.offset) < 0.3 && p.spread < 0.3),
  `md_pose: ${mdPoses.map((p) => `${p.guest} in ${p.cage} ${Math.hypot(...p.pose.offset).toFixed(3)} Å off the centre, spread ${p.spread.toFixed(3)} Å`).join("; ")}`,
);
check(fails(() => mod.md_pose(startJson, 0, ["XYZ"])).includes("XYZ"), "md_pose: unknown guest named");

// Guests: R22 in the large cage of sI on the pattern of a known pose.
const guestDir = new URL("../fixtures/golden/guests/", import.meta.url);
const guestText = (n) => readFileSync(fileURLToPath(new URL(n, guestDir)), "utf8");
const known = guestText("a_truth.json");
const library = mod.guest_molecules();
const r22 = library.find((m) => m.name === "R22");
check(library.slice(0, 8).map((m) => m.name).join(" ") === "CH4 CO2 N2 THF R22 EtOH Xe NH" && r22.elements.length === r22.xyz.length, `guest_molecules: ${library.length}, the first eight as before`);
const knownPose = mod.guest_pose(known, "sI", "R22", "LC");
const bare = mod.remove_guest(known, "sI", "R22", "LC");
check(JSON.parse(bare).phases[0].bodies.length === JSON.parse(known).phases[0].bodies.length - 1, "remove_guest");
const placed = mod.place_guest(bare, "sI", "LC", r22, 0.9, undefined, false);
const centred = mod.guest_pose(placed, "sI", "R22", "LC");
check(Math.hypot(...centred.offset) < 1e-9 && JSON.parse(placed).cages.some((g) => g.guest === "R22" && g.cage === "LC"), "place_guest: at the cage centre");
check(fails(() => mod.place_guest(bare, "sI", "LC", r22, 1.2, undefined, false)).includes("1.2"), "place_guest: θ above 1 refused");
check(JSON.parse(mod.guest_hypothesis(bare, "sI", "pure", [r22])).cages.some((g) => g.guest === "R22"), "guest_hypothesis");
const searched = JSON.parse(placed);
searched.histogram.data.points = mod.parse_experimental(guestText("a_data.csv"));
const searchArgs = [JSON.stringify(searched), [{ phase: "sI", guest: "R22", cage: "LC" }], { seed: 7, steps: 40, restarts: 1 }];
const search = mod.guest_search_create(...searchArgs);
const searchEvents = [];
let state = mod.guest_search_run(search, 10, (e) => searchEvents.push(e.type));
check(state.done === 10 && !state.finished && searchEvents.includes("step"), "guest_search_run: ten moves, then back");
check(fails(() => mod.guest_search_run(search, 0, () => mod.guest_search_run(search, 1))).includes("already running"), "guest_search_run: already running");
state = mod.guest_search_run(search, 0);
const found = mod.guest_search_result(search);
const again = mod.guest_search_create(...searchArgs);
mod.guest_search_run(again, 0);
check(
  state.finished && found.done === 40 && found.ranked.length >= 1 && found.ranked[0].reached === 1 && JSON.stringify(mod.guest_search_result(again).ranked) === JSON.stringify(found.ranked),
  `guest_search: seed 7, 40 moves, best Rwp ${found.ranked[0].rwp.toFixed(4)}, the same list twice`,
);
const stoppedSearch = mod.guest_search_create(...searchArgs);
const stoppedAt = mod.guest_search_run(stoppedSearch, 0, (e) => e.type === "step" && e.done === 20 && mod.guest_search_cancel(stoppedSearch));
check(stoppedAt.done === 20 && !stoppedAt.finished && mod.guest_search_result(stoppedSearch).ranked.length >= 1, "guest_search_cancel: stops and keeps its best");
const posed = mod.apply_pose(placed, "sI", "R22", "LC", found.ranked[0].poses[0].pose);
const back = mod.guest_pose(posed, "sI", "R22", "LC");
check(
  back.offset.every((v, i) => Math.abs(v - found.ranked[0].poses[0].pose.offset[i]) < 1e-9) && mod.project_to_json(JSON.parse(mod.apply_pose(placed, "sI", "R22", "LC", knownPose))) !== "",
  "apply_pose: the pose of the search is the pose of the project",
);
check(fails(() => mod.guest_search_result(4242)).includes("4242") && fails(() => mod.guest_search_create(JSON.stringify(searched), [{ phase: "sI", guest: "CO2", cage: "LC" }])).includes("CO2"), "guest_search: unknown handle and guest");
check(fails(() => mod.traj_frames("run.trr", trr.subarray(0, 1000))) !== "" && fails(() => mod.traj_index("run.dcd", 10)).includes("dcd"), "trajectory: cut and unknown files refused");

// The instrument profile from the simulated LaB6 pattern, through the fit session.
const irfDir = new URL("../fixtures/golden/irf/", import.meta.url);
const irfText = (n) => readFileSync(fileURLToPath(new URL(n, irfDir)), "utf8");
const standard = JSON.parse(irfText("start.json"));
standard.histogram.data.points = mod.parse_experimental(irfText("data.csv"));
const irfRecipe = mod.list_recipes().find((r) => r.name === "irf");
irfRecipe.options.calibration_date = "2026-11-29";
const irfBegan = Date.now();
const irf = mod.fit_run(mod.fit_create(JSON.stringify(standard)), JSON.stringify(irfRecipe));
const calibrated = irf.project.histogram;
const irfTruth = JSON.parse(irfText("truth.json")).histogram.instrument;
check(
  irf.checked.status === "stable_candidate" && calibrated.calibration === "calibrated on LaB6, 2026-11-29" && Math.abs(calibrated.instrument.W - irfTruth.W) < 0.3 && Math.abs(calibrated.instrument.Y - irfTruth.Y) < 0.3,
  `irf: ${irf.checked.status}, Rwp ${irf.rwp.toFixed(3)}, W ${calibrated.instrument.W.toFixed(3)} (${irfTruth.W}), Y ${calibrated.instrument.Y.toFixed(3)} (${irfTruth.Y}), "${calibrated.calibration}", ${((Date.now() - irfBegan) / 1000).toFixed(1)} s`,
);
const calibratedJson = JSON.stringify(irf.project);
const widths = mod.profile_widths(calibratedJson, 12);
check(mod.export_instprm(calibratedJson).includes("calibrated on LaB6, 2026-11-29") && widths.length === 12 && widths.every(([x, w]) => x > 0 && w > 0), `irf: the note is in the .instprm; FWHM ${widths[0][1].toFixed(4)}° at ${widths[0][0].toFixed(1)}°`);
const twoPhases = structuredClone(standard);
twoPhases.phases.push({ ...twoPhases.phases[0], name: "other" });
check(fails(() => mod.fit_run(mod.fit_create(JSON.stringify(twoPhases)), JSON.stringify(irfRecipe))).includes("only phase") && fails(() => mod.profile_widths(calibratedJson, 1)).includes("2 to 2000"), "irf: a second phase and a one-point width curve refused");

// A series of three patterns on one template: one pattern per call, a stop inside the second, then on from the state.
const robustDir = new URL("../fixtures/golden/robust/", import.meta.url);
const robustText = (n) => readFileSync(fileURLToPath(new URL(n, robustDir)), "utf8");
const template = robustText("truth.json");
const whole = mod.parse_experimental(robustText("data.csv"));
const half = (v) => v.filter((_, i) => i % 2 === 0);
const patterns = [1, 0.8, 1.25].map((f, k) => ({ name: `f${k + 1}`, time: k, x: half(whole.two_theta), y: half(whole.intensity).map((v) => v * f) }));
const seriesBegan = Date.now();
const series = mod.series_create(template, patterns, { routine: "quantify" });
const frameEvents = new Set();
const one = mod.series_run(series, (e) => frameEvents.add(e.kind));
check(
  one.row.index === 0 && one.done === 1 && one.of === 3 && !one.finished && one.result.rwp === one.row.rwp && one.result.curves.y_calc.length === patterns[0].x.length && ["step", "stage", "cycle"].every((k) => frameEvents.has(k)),
  `series_run: one pattern per call (${one.row.name} ${one.row.status}, Rwp ${one.row.rwp.toFixed(3)})`,
);
// The routine looks at the stop between two stages, so the one that was running still reports.
let stagesSeen = 0;
const halted = mod.series_run(series, (e) => e.kind === "stage" && ++stagesSeen === 2 && mod.series_cancel(series));
check(halted.row === undefined && halted.done === 1 && !halted.finished && stagesSeen <= 3, `series_cancel: stops inside a pattern, ${stagesSeen - 2} stage after the stop, and leaves it without a row`);
check(fails(() => mod.series_run(series, () => mod.series_run(series))).includes("already running"), "series_run: already running");
mod.series_stamp(series, 0, 1.5);
const savedSeries = mod.series_state(series);
const resumed = mod.series_resume(savedSeries, template, patterns);
const restRows = [mod.series_run(resumed), mod.series_run(resumed)];
const direct = mod.series_create(template, patterns);
const directRows = [0, 1, 2].map(() => mod.series_run(direct).row);
const table = mod.series_csv(resumed).trim().split("\n");
check(
  restRows[1].finished && mod.series_run(resumed).row === undefined && JSON.stringify(restRows.map((s) => s.row)) === JSON.stringify(directRows.slice(1)) && table.length === 4 && table[0].startsWith("index,name,time,status,Rwp,GOF,held,seconds,message,wfrac:") && table[1].includes(",1.5,"),
  `series_resume: the rows of an unbroken series (Rwp ${directRows.map((r) => r.rwp.toFixed(3)).join(", ")}), ${((Date.now() - seriesBegan) / 1000).toFixed(1)} s`,
);
const changed = structuredClone(patterns);
changed[2].y[5] += 1;
check(
  fails(() => mod.series_run(4242)).includes("unknown series handle 4242") && fails(() => mod.series_csv(4242)).includes("4242") && fails(() => mod.series_resume(savedSeries, template, changed)).includes("pattern 3 (f3) is not the one"),
  "series: unknown handle and a changed pattern named",
);
check(
  fails(() => mod.series_create(template, [{ name: "a" }])).includes("patterns:") && fails(() => mod.series_create(template, patterns, { routine: "identify" })).includes("quantify or structure") &&
    fails(() => mod.series_create(template, [])).includes("at least one pattern") && fails(() => mod.series_resume("{", template, patterns)).includes("series state:") && fails(() => mod.series_create(template, patterns, { carry: "next" })).includes("options:"),
  "series: malformed patterns, options and state named",
);
const freed = mod.series_create(template, patterns);
mod.series_free(freed);
check(fails(() => mod.series_state(freed)).includes("unknown series handle") && fails(() => mod.series_free(freed)).includes("unknown series handle") && mod.series_state(series).length > 0, "series_free: the series is forgotten, the others stay");
for (let k = 0; k < 4; k++) mod.series_create(template, patterns);
check(fails(() => mod.series_state(series)).includes("unknown series handle"), "series: four are kept, the oldest goes");

// A phase from a framework and its guests, and where its atoms sit.
const built = JSON.parse(mod.build_structure(known, { framework: "sII", guests: [{ molecule: "THF", cage: "LC", theta: 1 }] }, []));
const sII = built.phases.find((ph) => ph.name === "sII");
check(
  built.phases.length === JSON.parse(known).phases.length + 1 && sII.atoms.length > 3 && built.cages.some((g) => g.phase === "sII" && g.guest === "THF" && g.cage === "LC") && mod.project_to_json(built) !== "",
  `build_structure: sII with THF in the large cage (${sII.atoms.length} atoms)`,
);
check(
  fails(() => mod.build_structure(known, { framework: "sIII" })).includes('no framework "sIII"') && fails(() => mod.build_structure(known, { framework: "sI" })).includes('a phase "sI" already') &&
    fails(() => mod.build_structure(known, { framework: "sII", guests: [{ molecule: "C60", cage: "LC", theta: 1 }] })).includes('no molecule "C60"') && fails(() => mod.build_structure(known, { guests: [] })).includes("request:"),
  "build_structure: unknown framework, taken name, unknown molecule and malformed request named",
);
const report = mod.site_report(known, "sI");
const hostO = report.rows.find((r) => r.element === "O");
const moved = mod.site_report(posed, "sI", known);
check(
  report.rows.length === JSON.parse(known).phases[0].atoms.length && report.changes.length === 0 && report.rows.every((r) => r.mult > 0 && r.site_symmetry !== "") && hostO.wyckoff !== undefined && Array.isArray(moved.changes),
  `site_report: ${report.rows.length} atoms; ${hostO.label} on ${hostO.wyckoff} (${hostO.mult} sites, ${hostO.site_symmetry}); ${moved.changes.length} changed after the pose of the search`,
);
check(fails(() => mod.site_report(known, "nope")).includes('"nope"') && fails(() => mod.site_report("{", "sI")) !== "", "site_report: unknown phase named");

// The molecule builder: SMILES, files, edits, UFF optimization in slices, guests.
const molEtoh = mod.mol_from_smiles("CCO");
check(molEtoh.structure.elements.length === 9 && molEtoh.converged && molEtoh.energy <= 1.536747 + 0.05, `mol_from_smiles: ethanol, ${molEtoh.energy.toFixed(4)} kcal/mol (RDKit from its own embedding 1.5367)`);
check(fails(() => mod.mol_from_smiles("C1CC")).includes("ring 1"), "mol_from_smiles: an open ring named");
const molPdbText = mod.mol_write(molEtoh.structure, "pdb", "ethanol");
const molBack = mod.mol_read(molPdbText, "pdb");
check(molPdbText.includes("CONECT") && molBack.structure.bonds.length === 8 && !molBack.perceived && molBack.orders_ok && molBack.title === "ethanol", "mol_write / mol_read: PDB with CONECT");
check(fails(() => mod.mol_read("", "xyz")) !== "" && fails(() => mod.mol_read("x", "cif")).includes("cif"), "mol_read: empty file and unknown format named");
const molBare = { elements: ["C"], xyz: [[0, 0, 0]], bonds: [] };
const molMethane = mod.mol_edit(molBare, { op: "add_hydrogens" });
check(molMethane.structure.elements.length === 5 && molMethane.added.length === 4, "mol_edit: add_hydrogens on C gives CH4");
check(fails(() => mod.mol_edit(molBare, { op: "set_bond", a: 0, b: 7, order: 1 })) !== "", "mol_edit: a bond to a missing atom refused");
const molStretched = { ...molEtoh.structure, xyz: molEtoh.structure.xyz.map((p) => p.map((v) => v * 1.1)) };
const molFirst = mod.mol_energy(molStretched);
let molSlice = mod.mol_optimize(molStretched, { max_steps: 3 });
let molSlices = 1;
while (!molSlice.converged && molSlices < 200) {
  molSlice = mod.mol_optimize(molSlice.structure, { max_steps: 3 });
  molSlices++;
}
check(
  molSlice.converged && molSlices > 1 && Math.abs(molSlice.energy - molEtoh.energy) < 0.01,
  `mol_optimize: ethanol stretched 10 % back in ${molSlices} slices of 3 steps, ${molFirst.toFixed(2)} → ${molSlice.energy.toFixed(4)} kcal/mol`,
);
check(fails(() => mod.mol_optimize({ elements: ["C", "C"], xyz: [[0, 0, 0], [1.5, 0, 0]], bonds: [{ a: 0, b: 1, order: 1 }] })).includes("add hydrogens"), "mol_optimize: an open valence named");
check(fails(() => mod.mol_optimize(molEtoh.structure, { frozen: [true] })).includes("frozen"), "mol_optimize: wrong frozen list named");
check(Math.abs(mod.mol_energy(molEtoh.structure) - molEtoh.energy) < 1e-9, "mol_energy");
const [molC, molO] = [1, 2];
check(Math.abs(mod.mol_measure(molEtoh.structure, new Uint32Array([0, molC])) - 1.51) < 0.05 && Math.abs(mod.mol_measure(molEtoh.structure, new Uint32Array([0, molC, molO])) - 109) < 5, "mol_measure: C–C length and C–C–O angle");
check(fails(() => mod.mol_measure(molEtoh.structure, new Uint32Array([0]))).includes("2, 3 or 4"), "mol_measure: one atom refused");
const molThf = mod.guest_molecules().find((m) => m.name === "THF");
const molThfBonded = mod.mol_from_guest(molThf);
check(molThfBonded.bonds.length === 13, `mol_from_guest: THF with ${molThfBonded.bonds.length} bonds`);
check(fails(() => mod.mol_to_guest(molEtoh.structure, "EtOH-built", "")).includes("letters and digits"), "mol_to_guest: a name with a dash refused");
const molGuest = mod.mol_to_guest(molEtoh.structure, "EtOHbuilt", "ethanol from SMILES");
const molMass = molGuest.xyz.reduce((m, p, i) => m.map((v, k) => v + p[k] * ({ C: 12.011, O: 15.999, H: 1.008 })[molGuest.elements[i]]), [0, 0, 0]);
check(molGuest.name === "EtOHbuilt" && Math.hypot(...molMass) < 1e-6, "mol_to_guest: about its centre of mass");
