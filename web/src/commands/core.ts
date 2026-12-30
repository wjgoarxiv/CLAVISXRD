// SPDX-License-Identifier: Apache-2.0
// Every action of the page as a command on the app state and the engine. No DOM here.
import { App, BOTTOMS, newSeries, RIBBONS, type Ribbon, PLOT_DIFFS, PLOT_MODES, PLOT_SCALES, RECIPE_NAME, RECIPES, ROUTINES, SIDES, VIEWS, type Bottom, type Calculated, type CifOverlay, type ImageState, type PlotDiff, type PlotMode, type PlotScale, type PoseSearch, type RecipeKind, type Side, type View } from "../app";
import { correlationCsv, strongest } from "../correlation";
import { Cancelled, type BuildRequest, type Engine, type FitResult, type ForceFieldName, type HostAverage, type Job, type MdPose, type MolEdit, type MolFile, type MolFormat, type MolStructure, type Molecule, type OptimizeResult, type Pose, type RankedPose, type SearchOptions, type SearchResult, type SeriesPattern, type SeriesResult, type SeriesRow, type SimResult, type SiteReport, type StructureInfo, type UisoTable } from "../engine";
import { getLang, t, type Key } from "../i18n";
import { AGENT_CLIS, DEFAULT_PORT, type AgentCli } from "../link";
import { between, carry, catchUp, FORCE_FIELD_LABEL, FORCE_FIELDS, formula, frozenAfter, KJ_PER_KCAL, MOL_GUEST_ATOMS, MOL_GUEST_WATCH_MS, MOL_STEPS, MOL_TWEEN, newEditor, nextMolFrame, optimizeFrameDue, redo, remember, undo, type MolEditor } from "../molecule";
import { filterGuests, guestCount, guestRecord } from "../guests";
import { cagesPerCell, engineNames, flaggedRecipe, FRAMEWORKS, guestAtoms, guestRows, hasPseudo, hydrateConstraints, isH, isHostO, parameters, parseInstprm, REFERENCE_CAGES, SEMI, setParameter, sigmas, stagedRecipe, tofInstprm } from "../params";
import { buildMdRequest, clampUiso, CU_KA1, CU_KA2, KA2_RATIO, rangeFor, type SimRequest } from "../physics";
import { DEFAULT_LIMITS, emptyProject, isTof, parseProject, points, withoutPoints, type Constraint, type Limit, type Phase, type ProfileSource, type Project } from "../project";
import { PRESETS, type Preset } from "../prefs";
import { RESULT_FORMATS, resultsFile, resultsReport, type FitRun, type ResultFormat, type ResultsReport, type SeriesSummary } from "../results";
import type { Settings } from "../settings";
import { tiffPreview } from "../tiff";
import { builderError, quantities } from "../workflow";
import type { Replicate, TrajIndex } from "../traj-worker";
import { Registry, type Args, type Command, type Entry, type RunContext } from "./registry";
import type { ObjectSchema, Schema } from "./schema";

/** What commands need from the page around them. */
export interface Host {
  /** Let the user choose a file; null when they close the chooser. */
  pick(accept: string): Promise<File | null>;
  /** Let the user choose several files; none when they close the chooser. */
  pickMany(accept: string): Promise<File[]>;
  download(data: Blob, name: string): void;
  sample(name: string): Promise<File>;
  applySettings(patch: Partial<Settings>): void;
  resetSettings(): void;
  /** Panel sizes back to the stylesheet's, and the stored layout forgotten. */
  resetLayout(): void;
  startTour(): void;
  /** The plot as a file. */
  figure(format: string, width: string, layout: string, style: string): Promise<{ blob: Blob; name: string }>;
  hasPlot(): boolean;
  reducedScreen(): boolean;
}

const COLORS = ["--c-chart-2", "--c-chart-3", "--c-chart-4", "--c-chart-5"];
const DASHES = [[], [6, 3], [2, 2], [8, 3, 2, 3]];
export const ACCEPT: Record<string, string> = {
  load_data: ".xy,.xye,.dat,.txt,.csv",
  load_instrument: ".instprm,.prm",
  load_cif: ".cif",
  load_image: ".tif,.tiff",
  load_image_controls: ".imctrl",
  load_mask: ".bmp",
  load_gpx: ".gpx",
  open_project: ".json",
  load_gro: ".gro",
  load_trajectory: ".trr,.xtc,.gro",
  load_topology: ".gro,.tpr",
  molecule_new: ".pdb,.mol,.sdf,.xyz",
};
const SAMPLE_FILES = ["pure_THF_0026.dat", "sII_222.gro"];
/** The detector itself (pixel, distance, centre, wavelength) has no default: a guess would give a wrong pattern. */
const IMAGE_DEFAULTS: Record<string, unknown> = {
  type: "PWDR", tilt: 0, rotation: 0, IOtth: [2, 30], LRazimuth: [0, 360],
  outChannels: 2500, outAzimuths: 1, fullIntegrate: true, DetDepth: 0, det2theta: 0, azmthOff: 0, PolaVal: [0.99, false], Oblique: [0.5, false], "Flat Bkg": 0, SampleAbs: [0, false],
};

const str = (description: string, more: object = {}): Schema => ({ type: "string", description, ...more }) as Schema;
const num = (description: string, more: object = {}): Schema => ({ type: "number", description, ...more }) as Schema;
const int = (description: string, more: object = {}): Schema => ({ type: "integer", description, ...more }) as Schema;
const bool = (description: string): Schema => ({ type: "boolean", description });
const list = (items: Schema, description: string, more: object = {}): Schema => ({ type: "array", items, description, ...more }) as Schema;
const obj = (properties: Record<string, Schema> = {}, required: string[] = []): ObjectSchema => ({ type: "object", properties, required, additionalProperties: false });

/**
 * The switches of a checked routine that are on, as the engine reads them. A single fit and a
 * series take them from here, so a series runs the routine the single fit ran.
 */
export function routineOptions(app: Pick<App, "refineOrientation" | "refineBackground" | "fullCageAtOne" | "holdGuestUiso">, routine: string): Record<string, true> {
  if (routine !== "structure") return {};
  return { ...(app.refineOrientation && { refine_orientation: true as const }), ...(app.refineBackground && { refine_background: true as const }), ...(app.fullCageAtOne && { full_cage_at_one: true as const }), ...(app.holdGuestUiso && { hold_guest_uiso: true as const }) };
}

export function createCommands(app: App, host: Host) {
  const reg = new Registry<App>(() => app);
  reg.text = (key) => t(key);
  let loads = 0;
  let ids = 0;

  const engine = (): Engine => {
    if (!app.engine) throw new Error(t("whyEngine"));
    return app.engine;
  };
  const project = () => app.store.project;
  const json = () => JSON.stringify(project());
  const errText = (e: unknown) => String((e as Error)?.message ?? e);
  const readBytes = async (f: File) => new Uint8Array(await f.arrayBuffer());

  const always = () => null;
  const ready = (a: App): Key | null => (a.engine ? null : "whyEngine");
  const needs = (test: (a: App) => boolean, why: Key) => (a: App): Key | null => ready(a) ?? (test(a) ? null : why);
  const hasData = needs((a) => !!points(a.store.project), "whyNoData");
  const hasPhase = needs((a) => a.store.project.phases.length > 0, "whyNoPhase");
  const wideOnly = (): Key | null => (host.reducedScreen() ? "phoneNotice" : null);
  // A fit and a series share one worker: one of them at a time.
  const jobFree = (a: App): Key | null => (a.fit.running ? "whyFitRunning" : a.series.running ? "whySeriesRunning" : null);
  const fitReady = (a: App): Key | null => hasData(a) ?? hasPhase(a) ?? jobFree(a);

  type Def = Partial<Pick<Command<App>, "keywords" | "entries" | "noAgent" | "destructive" | "asks" | "available" | "args">>;
  /** A description may be made when it is read, so that it can say how many guests the loaded engine has. */
  const define = <A>(id: string, group: Key, description: string | (() => string), def: Def, run: (a: A, ctx: RunContext) => unknown) =>
    reg.define({
      id,
      title: `c_${id}` as Key,
      group,
      get description() {
        return typeof description === "function" ? description() : description;
      },
      args: def.args ?? obj(),
      destructive: def.destructive ?? false,
      asks: def.asks,
      keywords: def.keywords,
      entries: def.entries,
      noAgent: def.noAgent,
      available: def.available ?? always,
      run: async (a: never, ctx) => run(a as A, ctx),
    });

  /* ---------- Files ---------- */

  /** The file an argument names, or one the user chooses. */
  async function file(id: string, name: string | undefined, ctx: RunContext): Promise<File | null> {
    if (name !== undefined) {
      const f = app.shelf.get(name);
      if (!f) throw new Error(`no file ${name}; the files are ${[...app.shelf.keys()].join(", ") || "none yet"}`);
      return f;
    }
    if (ctx.source === "agent") throw new Error("name one of the files of list_files; the user adds files by dropping them on the page");
    const f = await host.pick(ACCEPT[id]);
    if (f) app.shelf.set(f.name, f);
    return f;
  }
  const fileArgs = (more: Record<string, Schema> = {}) => obj({ file: str("Name of a file of list_files. Left out, the user chooses one."), ...more });

  type FileRun<A> = (f: File, a: A, ctx: RunContext) => Promise<unknown>;
  function loader<A extends { file?: string }>(id: string, description: string, keywords: string, run: FileRun<A>, def: Def = {}) {
    define<A>(id, "gFiles", description, { args: fileArgs(), available: ready, keywords: `open load file 열기 불러오기 파일 ${keywords}`, ...def }, async (a, ctx) => {
      const f = await file(id, a.file, ctx);
      if (!f) return { loaded: null };
      let out: unknown;
      try {
        out = await run(f, a, ctx);
      } catch (e) {
        throw new Error(t("readFail", { name: f.name, err: errText(e) }));
      }
      app.say("info", t("logLoaded", { name: f.name }));
      return out;
    });
  }

  /** Put a pattern into the project. */
  function usePattern(name: string, d: { two_theta: number[]; intensity: number[]; sigma?: number[] | null }, tof: boolean) {
    const x = d.two_theta;
    if (x.length < 2) throw new Error("fewer than two points");
    app.store.edit(`pattern ${name}`, (p) => {
      p.histogram.data = { path: name, points: { two_theta: x, intensity: d.intensity, sigma: d.sigma ?? null } };
      if (p.name === "untitled") p.name = name.replace(/\.[^.]+$/, "");
      const lo = Math.max(x[0], tof ? 1 : 0.5);
      p.histogram.limits = [lo, tof ? x[x.length - 1] : Math.min(x[x.length - 1], 179)];
      const c = p.histogram.background.coeffs;
      if (!c.some(Boolean)) c[0] = [...d.intensity].sort((a, b) => a - b)[Math.floor(d.intensity.length / 10)];
      delete p.last_fit;
    });
    app.calculated = null;
    app.shownPattern = app.series.shown = null;
    app.fit.result = null;
    app.view = "plot";
    app.selected = "histogram";
    app.zoomReset++;
    return { name, points: x.length, first: x[0], last: x[x.length - 1], sigma: !!d.sigma };
  }

  loader("load_data", "Load a measured powder pattern (.xy, .xye, .dat: 2θ or TOF, intensity, optional σ) into the project.", "xy xye dat measured pattern 측정 패턴", async (f) =>
    usePattern(f.name, engine().parseExperimental(await f.text()), isTof(project())),
  );

  loader("load_instrument", "Load a GSAS-II instrument parameter file (.instprm; PXC, PNC or PNT). PNT switches the axis to time of flight.", "instprm instrument tof neutron 장비 중성자", async (f) => {
    const inst = parseInstprm(await f.text());
    app.store.edit(`instrument ${f.name}`, (p) => {
      p.histogram.instrument = inst;
      if (p.histogram.profile_source) p.histogram.profile_source = "instrument";
      delete p.histogram.calibration;
      if (inst.tof) {
        p.histogram.geometry = "Debye-Scherrer";
        const x = points(p)?.two_theta;
        p.histogram.limits = x ? [Math.max(x[0], 1), x[x.length - 1]] : [2000, 20000];
      } else if (p.histogram.limits[1] >= 180) p.histogram.limits = [5, 60];
    });
    app.widths = null;
    app.selected = "histogram";
    return { type: inst.type };
  });

  loader("load_cif", "Load a crystal structure (.cif) as an overlay on the plot.", "cif structure crystal 구조 결정", async (f) => {
    const text = await f.text();
    const info = engine().parseStructure(text);
    const cif = addCif(f.name, text, info);
    for (const w of info.warnings) app.say("warn", `${f.name}: ${w}`);
    app.selected = cif.id;
    return { id: cif.id, cell: info.cell, space_group: info.space_group, atoms: info.atoms.length, warnings: info.warnings };
  });

  function addCif(name: string, text: string, info: StructureInfo): CifOverlay {
    const n = ids++;
    const cif = { id: `cif:${n}`, name, text, info, on: true, scale: 1, color: COLORS[(n + 2) % COLORS.length], dash: DASHES[(n + 1) % DASHES.length] };
    app.cifs.push(cif);
    return cif;
  }

  loader("load_image", "Load a 2D detector image (.tif).", "tif tiff image detector 이미지 검출기", async (f) => {
    const data = await readBytes(f);
    const info = engine().parseImage(data);
    const image: ImageState = { id: `image:${ids++}`, name: f.name, data, info, preview: tiffPreview(data), controls: structuredClone(IMAGE_DEFAULTS), controlsFrom: null, mask: null, result: null };
    app.images.push(image);
    app.selected = image.id;
    app.view = "image";
    return { id: image.id, width: info.width, height: info.height, max: info.max };
  });

  const imageArg = str("Image id of list_files; the selected or first image when left out.");
  function image(id?: string): ImageState {
    const i = app.image(id);
    if (!i) throw new Error(id ? `no image ${id}` : t("whyNoImage"));
    return i;
  }
  const hasImage = needs((a) => a.images.length > 0, "whyNoImage");
  const missing = (i: ImageState) => ["pixelSize", "distance", "center", "wavelength"].some((k) => i.controls[k] === undefined);

  loader<{ file?: string; image?: string }>("load_image_controls", "Load GSAS-II image controls (.imctrl) for an image.", "imctrl calibration 보정", async (f, a) => {
    const i = image(a.image);
    i.controls = { ...i.controls, ...engine().parseImctrl(await f.text()) };
    i.controlsFrom = f.name;
    i.result = null;
    return { controls: i.controls };
  }, { args: fileArgs({ image: imageArg }), available: hasImage });

  loader<{ file?: string; image?: string }>("load_mask", "Load a .bmp mask for an image; black pixels are left out.", "bmp mask 마스크", async (f, a) => {
    const i = image(a.image);
    i.mask = { name: f.name, data: await readBytes(f) };
    i.result = null;
    return { mask: f.name };
  }, { args: fileArgs({ image: imageArg }), available: hasImage });

  function adopt(p: Project, what: string) {
    app.store.replace(what, p);
    app.store.markSaved();
    app.calculated = null;
    app.fit.result = null;
    app.fit.error = null;
    app.search.result = null;
    app.mdPoses = app.poseApplied = app.uisoApplied = null;
    app.shownPattern = app.series.shown = app.widths = app.beforeFit = app.builderError = null;
    app.standard = 0;
    app.sites.clear();
    app.selected = "project";
    app.zoomReset++;
  }

  loader<{ file?: string; histogram?: string }>("load_gpx", "Open a GSAS-II project (.gpx); it replaces the project (undo brings the old one back).", "gsas gpx", async (f, a) => {
    const r = engine().parseGpx(await readBytes(f), a.histogram);
    adopt(r.project, `open ${f.name}`);
    for (const w of r.warnings) app.say("warn", `${f.name}: ${w}`);
    await recalculate();
    return { name: r.project.name, histograms: r.histograms, phases: r.project.phases.map((p) => p.name), warnings: r.warnings };
  }, { args: fileArgs({ histogram: str("Histogram of the file; the first when left out.") }) });

  loader("open_project", "Open a clavisxrd.project/v1 JSON file; it replaces the project (undo brings the old one back).", "json project 프로젝트", async (f) => {
    const text = await f.text();
    const p = parseProject(text);
    engine().normalize(text);
    adopt(p, `open ${f.name}`);
    for (const note of engine().projectNotes(text)) app.say("warn", note);
    await recalculate();
    return { name: p.name, phases: p.phases.map((x) => x.name) };
  });

  loader("load_gro", "Load a GROMACS .gro frame as an overlay: the pattern of that box.", "gro gromacs md", async (f) => {
    const info = await engine().loadMd(await f.text());
    app.md = { name: f.name, info, load: ++loads, frame: 0, includeH: true, uiso: 0, scale: 1, on: true };
    app.mdSim = null;
    app.mdError = null;
    app.selected = "md";
    app.view = "plot";
    return { name: f.name, ...info };
  });

  loader("load_trajectory", "Load a GROMACS trajectory (.trr, .xtc or multi-frame .gro) and index its frames.", "trr xtc trajectory md 궤적", async (f) => {
    const tr = { id: `traj:${ids++}`, file: f, topology: null as File | null, index: null as TrajIndex | null };
    const job = engine().trajectory({ kind: "index", files: [f] }, (p) => {
      if (app.mdRun === run) run.progress = p;
      app.changed();
    });
    const run: NonNullable<typeof app.mdRun> = { job, what: t("mdIndexing", { name: f.name }), progress: null };
    app.mdRun = run;
    app.changed();
    try {
      tr.index = ((await job.done) as TrajIndex[])[0];
      if (app.mdRun !== run) throw new Cancelled();
    } finally {
      if (app.mdRun === run) app.mdRun = null;
      app.changed();
    }
    if (f.name.toLowerCase().endsWith(".gro")) tr.topology = f;
    else tr.topology = app.trajectories.find((x) => x.topology)?.topology ?? null;
    app.trajectories.push(tr);
    app.selected = tr.id;
    app.bottom = "md";
    if (tr.index.cut) app.say("warn", `${f.name}: ${tr.index.cut}`);
    return { id: tr.id, frames: tr.index.frames.length, atoms: tr.index.frames[0]?.atoms ?? 0, topology: tr.topology?.name ?? null };
  });

  loader<{ file?: string; trajectory?: string }>("load_topology", "Give trajectories their topology (.gro or .tpr).", "topology tpr gro 토폴로지", async (f, a) => {
    const of = app.trajectories.filter((x) => (a.trajectory ? x.id === a.trajectory : !x.topology || x.id === app.selected));
    if (!of.length) throw new Error("no trajectory takes a topology");
    for (const x of of) x.topology = f;
    app.changed();
    return { topology: f.name, trajectories: of.map((x) => x.id) };
  }, { args: fileArgs({ trajectory: str("Trajectory id; those without a topology when left out.") }), available: needs((a) => a.trajectories.length > 0, "whyNoTraj") });

  const BY_EXT: Record<string, string> = {
    xy: "load_data", xye: "load_data", dat: "load_data", txt: "load_data", csv: "load_data", instprm: "load_instrument", prm: "load_instrument", cif: "load_cif",
    tif: "load_image", tiff: "load_image", imctrl: "load_image_controls", bmp: "load_mask", gpx: "load_gpx", json: "open_project", gro: "load_gro",
    trr: "load_trajectory", xtc: "load_trajectory", tpr: "load_topology", pdb: "molecule_new", mol: "molecule_new", sdf: "molecule_new", xyz: "molecule_new",
  };
  define<{ file: string }>("open_file", "gFiles", "Open a file of list_files by what its name ends with.", { args: obj({ file: str("File name") }, ["file"]), available: ready, entries: () => [] }, async (a, ctx) => {
    const ext = a.file.split(".").pop()?.toLowerCase() ?? "";
    const id = ext === "gro" && app.trajectories.some((x) => !x.topology) ? "load_topology" : BY_EXT[ext];
    if (!id) throw new Error(t("unknownFile", { name: a.file }));
    const r = await reg.inner(id, { file: a.file }, ctx.source);
    if (!r.ok) throw new Error(r.error.message);
    return r.value;
  });

  /** Samples asked for before the engine was ready, each loaded once. */
  const waiting = new Map<string, Promise<unknown>>();
  const loadSample = async (name: string, source: RunContext["source"]) => {
    const f = await host.sample(name);
    app.shelf.set(f.name, f);
    if (!app.engine) await app.engineUp;
    if (!app.engine) throw new Error(t("startFail", { err: app.engineError ?? "" }));
    const r = await reg.inner("open_file", { file: f.name }, source);
    if (!r.ok) throw new Error(r.error.message);
    return r.value;
  };
  define<{ name: string }>("load_sample", "gFiles", "Load a sample file that comes with the page: a measured sII THF pattern or a GenIce sII box.", {
    args: obj({ name: str("Sample file", { enum: SAMPLE_FILES }) }, ["name"]),
    // Before the engine is ready the sample waits for it.
    available: (a) => (a.engineError ? "whyEngine" : null),
    keywords: "sample example 샘플 예제",
    entries: () => [
      { title: t("sampleThf"), args: { name: SAMPLE_FILES[0] } },
      { title: t("sampleGro"), args: { name: SAMPLE_FILES[1] } },
    ],
  }, (a, ctx) => {
    if (app.engine) return loadSample(a.name, ctx.source);
    const call = waiting.get(a.name) ?? loadSample(a.name, ctx.source).finally(() => waiting.delete(a.name));
    waiting.set(a.name, call);
    return call;
  });

  define<{ id: string; name: string; size: number; path: string }>("add_file", "gFiles", "Add a file of the agent's folder to the files. clavisxrd-bridge fills these in from its own add_file, which takes the file's path.", {
    asks: true,
    entries: () => [],
    available: (a) => (a.link.linked ? null : "whyNoLink"),
    args: obj({ id: str("The bridge's id of the file", { maxLength: 64 }), name: str("File name, without a folder and not hidden", { maxLength: 255, pattern: "^[^./\\\\][^/\\\\]*$" }), size: int("Bytes", { minimum: 0, maximum: 256 << 20 }), path: str("Path on the agent's computer", { maxLength: 4096 }) }, ["id", "name", "size", "path"]),
  }, async (a) => {
    const blob = await app.link.file(a.id, a.size);
    app.shelf.set(a.name, new File([blob], a.name));
    return { file: a.name, bytes: a.size };
  });

  define("list_files", "gFiles", "The files the user handed over, and the images, trajectories and overlays loaded from them.", { entries: () => [] }, () => ({
    files: [...app.shelf.keys()],
    overlays: overlays(),
    images: app.images.map((i) => ({ id: i.id, name: i.name, width: i.info.width, height: i.info.height, controls: i.controlsFrom, mask: i.mask?.name ?? null })),
    trajectories: app.trajectories.map((x) => ({ id: x.id, name: x.file.name, frames: x.index?.frames.length ?? 0, topology: x.topology?.name ?? null })),
  }));

  /* ---------- Reading ---------- */

  define<{ points?: boolean }>("get_project", "gProject", "The project (clavisxrd.project/v1). Without its measured points unless asked.", { args: obj({ points: bool("Include the measured points") }), entries: () => [] }, (a) =>
    a.points ? project() : withoutPoints(project()),
  );

  define<{ filter?: string }>("get_parameters", "gProject", "Parameters of the project with their GSAS-II names, values, σ of the last fit, refine flags and the recipe block that can refine them.", {
    args: obj({ filter: str("Only names or labels that contain this text") }), entries: () => [],
  }, (a) => {
    const sigma = sigmas(project());
    const flags = new Set(project().refine ?? []);
    return parameters(project())
      .filter((p) => !a.filter || p.name.includes(a.filter) || p.label.includes(a.filter))
      .map((p) => ({ name: p.name, label: p.label, value: p.value, sigma: sigma.get(p.name) ?? null, refine: flags.has(p.name), block: p.block }));
  });

  /** The last fit and the series with what they were run with; get_results and export_results both read this. */
  function report(): ResultsReport {
    const s = app.series;
    const rows = seriesRows(s.rows);
    const series: SeriesSummary | null = rows.length ? { routine: s.routine, carry: s.carry, options: { ...(s.orientation && { refine_orientation: true }), ...(s.background && { refine_background: true }), ...(s.atOne && { full_cage_at_one: true }), ...(s.holdUiso && { hold_guest_uiso: true }) }, carry_over_aborted: s.carryAborted, rows } : null;
    // Bragg R factors of the model of the result against the pattern of the project; none for a pattern the engine cannot extract from.
    let bragg: { phase: string; rf: number | null; rf2: number | null; counted: number }[] | null = null;
    const r = app.fit.result;
    if (r && app.engine) {
      try {
        const model = { ...r.project, histogram: { ...r.project.histogram, data: project().histogram.data } };
        bragg = app.engine.reflectionTable(JSON.stringify(model))?.map((x) => ({ phase: x.phase, rf: x.rf, rf2: x.rf2, counted: x.counted })) ?? null;
      } catch {
        bragg = null;
      }
    }
    return resultsReport({ result: r, run: app.fit.run ?? null, version: app.engine?.version ?? null, uisoFromMd: app.uisoApplied, series, bragg, exported: new Date().toISOString() });
  }

  define("get_results", "gProject", "Results of the last fit (Rwp, Rp, Rexp, χ², GOF, stages, cage occupancy, hydration number, weight fractions, warnings; after a checked routine also its status with the verdict, the held blocks with their gate codes, notes, unexplained peaks and where the profile came from), the rows of the series, the provenance export_results writes (version, recipe, switches, limits, pose-search seed, wavelength, fit range, data file, times) and the MD analysis. In occupancy, above_one marks a θ above 1 by more than its σ; phases in not_refined kept the occupancies they started with. A value that is not known is null.", { entries: () => [] }, () => {
    const r = app.fit.result;
    const rep = report();
    const f = rep.fit;
    return {
      running: !!app.fit.running,
      fit: r && f && {
        ...f.r_factors, converged: f.converged, cancelled: f.cancelled, status: f.verdict?.status ?? null, verdict: f.verdict?.text ?? null, held: f.held, warnings: r.warnings, notes: f.notes, unexplained: f.unexplained, profile_source: rep.provenance.profile_source,
        occupancy: r.occupancy, not_refined: f.not_refined, weight_fractions: r.weight_fractions, phases: f.phases, uiso: f.uiso, stages: r.stages.map((s) => ({ stage: s.stage, rwp: s.rwp, gof: s.gof, cycles: s.cycles, converged: s.converged })),
      },
      last_fit: r ? null : (project().last_fit ?? null),
      error: app.fit.error,
      series: rep.series,
      provenance: rep.provenance,
      md_uiso: app.uiso?.table ?? null,
      md_average: app.average && { frames: app.average.factors.frames, rwp: app.average.pattern?.rwp ?? null, warnings: app.average.warnings },
    };
  });

  /* ---------- Overlays ---------- */

  function overlays() {
    const row = (o: { id: string; on: boolean; scale: number }, label: string) => ({ id: o.id, label, on: o.on, scale: o.scale });
    const out = [...app.refs.map((r) => row(r, r.label)), ...app.cifs.map((c) => row(c, c.name))];
    if (app.md) out.push({ id: "md", label: app.md.name, on: app.md.on, scale: app.md.scale });
    return out;
  }
  function overlay(id: string) {
    const o = id === "md" ? app.md : (app.refs.find((r) => r.id === id) ?? app.cifs.find((c) => c.id === id));
    if (!o) throw new Error(`no overlay ${id}; there are ${overlays().map((x) => x.id).join(", ")}`);
    return o;
  }
  const overlayId = str("Overlay id of list_files: a reference such as sI-CH4, a cif:N, or md");

  define<{ id: string; on?: boolean; scale?: number }>("set_overlay", "gOverlay", "Show or hide a calculated overlay, or scale its lattice (±3 %).", {
    args: obj({ id: overlayId, on: bool("Shown on the plot"), scale: num("Lattice scale", { minimum: 0.97, maximum: 1.03 }) }, ["id"]),
    available: ready,
    keywords: "reference overlay toggle 기준 겹치기 켜기 끄기",
    entries: (a) => [...a.refs, ...a.cifs].map((o) => ({ title: t("cmdRef", { name: "label" in o ? o.label : o.name }), hint: t(o.on ? "on" : "off"), args: { id: o.id, on: !o.on } })),
  }, (a) => {
    const o = overlay(a.id);
    if (a.on !== undefined) o.on = a.on;
    if (a.scale !== undefined) o.scale = a.scale;
    app.changed();
    return { id: a.id, on: o.on, scale: o.scale };
  });

  define<{ frame?: number; include_h?: boolean; uiso?: number }>("set_md_frame", "gOverlay", "Frame, hydrogens and Uiso of the .gro overlay.", {
    args: obj({ frame: int("Frame number", { minimum: 0 }), include_h: bool("Include hydrogens"), uiso: num("Uiso of every atom (Å²)", { minimum: 0, maximum: 0.1 }) }),
    available: needs((a) => !!a.md, "whyNoGro"),
    entries: () => [],
  }, (a) => {
    const md = app.md!;
    if (a.frame !== undefined) {
      if (a.frame >= md.info.frames) throw new Error(`the file has ${md.info.frames} frames`);
      md.frame = a.frame;
    }
    if (a.include_h !== undefined) md.includeH = a.include_h;
    if (a.uiso !== undefined) md.uiso = clampUiso(a.uiso);
    app.changed();
    return { frame: md.frame, include_h: md.includeH, uiso: md.uiso };
  });

  define<{ id: string }>("remove_overlay", "gOverlay", "Remove a loaded structure (cif:N), the .gro overlay (md), an image or a trajectory. The file can be loaded again.", {
    args: obj({ id: str("cif:N, md, image:N or traj:N") }, ["id"]),
    available: needs((a) => a.cifs.length + a.images.length + a.trajectories.length > 0 || !!a.md, "whyNothing"),
    keywords: "remove delete 지우기 삭제",
    entries: (a) => [
      ...a.cifs.map((c) => ({ title: t("cmdRemove", { name: c.name }), args: { id: c.id } })),
      ...(a.md ? [{ title: t("cmdRemove", { name: a.md.name }), args: { id: "md" } }] : []),
      ...a.images.map((i) => ({ title: t("cmdRemove", { name: i.name }), args: { id: i.id } })),
      ...a.trajectories.map((x) => ({ title: t("cmdRemove", { name: x.file.name }), args: { id: x.id } })),
    ],
  }, (a) => {
    const before = app.cifs.length + app.images.length + app.trajectories.length + (app.md ? 1 : 0);
    app.cifs = app.cifs.filter((c) => c.id !== a.id);
    app.images = app.images.filter((i) => i.id !== a.id);
    app.trajectories = app.trajectories.filter((x) => x.id !== a.id);
    if (a.id === "md") {
      app.md = app.mdSim = null;
      app.mdError = null;
    }
    if (before === app.cifs.length + app.images.length + app.trajectories.length + (app.md ? 1 : 0)) throw new Error(`nothing is loaded as ${a.id}`);
    if (app.selected === a.id) app.selected = "project";
    app.changed();
    return { removed: a.id };
  });

  /** Request of the overlays at the project's wavelength, zero and range. */
  function simRequest(scale: number): SimRequest {
    const h = project().histogram;
    const r = rangeFor(points(project())?.two_theta ?? null);
    const lam = h.instrument.lam ?? CU_KA1;
    return {
      wavelengths: h.instrument.lam2 ? [[lam, 1], [h.instrument.lam2, h.instrument.i2_i1 ?? KA2_RATIO]] : [[lam, 1]],
      two_theta_min: r.min,
      two_theta_max: r.max,
      step: r.step,
      lattice_scale: scale,
      zero_shift: (h.instrument.Zero as number | undefined) ?? 0,
    };
  }

  /* ---------- Phases, parameters, constraints ---------- */

  async function structureOf(id: string): Promise<{ info: StructureInfo; name: string; cage?: (typeof REFERENCE_CAGES)[string] }> {
    const cif = app.cifs.find((c) => c.id === id);
    if (cif) return { info: cif.info, name: cif.info.block || cif.name.replace(/\.cif$/i, "") };
    const ref = app.refs.find((r) => r.id === id);
    if (!ref) throw new Error(`no structure ${id}; there are ${[...app.refs, ...app.cifs].map((x) => x.id).join(", ")}`);
    return { info: engine().parseStructure(await engine().referenceCif(id)), name: id, cage: REFERENCE_CAGES[id] };
  }

  const frameworkNames = [...Object.keys(FRAMEWORKS), ...Object.keys(SEMI)];
  define<{ structure: string; name?: string; framework?: string }>("add_phase", "gProject", "Add a structure as a phase of the fit. The sI, sII and sH references bring their cages and hydrate constraints.", {
    args: obj({ structure: str("Overlay id: a reference such as sI-CH4, or cif:N"), name: str("Phase name", { minLength: 1, maxLength: 60 }), framework: str("Cage framework", { enum: frameworkNames }) }, ["structure"]),
    available: ready,
    keywords: "phase add 상 추가",
    entries: (a) => [...a.refs, ...a.cifs].map((o) => ({ title: t("cmdAddPhase", { name: "label" in o ? o.label : o.name }), args: { structure: o.id } })),
  }, async (a) => {
    const { info, name, cage } = await structureOf(a.structure);
    if (!info.space_group) throw new Error("the structure has no space group symbol");
    const scale = overlay(a.structure).scale;
    const taken = new Set(project().phases.map((p) => p.name));
    let unique = a.name ?? name;
    for (let n = 2; taken.has(unique); n++) unique = `${a.name ?? name} ${n}`;
    const phase: Phase = {
      name: unique,
      space_group: info.space_group,
      cell: info.cell.map((v, k) => (k < 3 ? v * scale : v)) as Phase["cell"],
      framework: a.framework ?? cage?.framework,
      scale: 1,
      size: { model: "isotropic", value: 1, mix: 1 },
      // Gaussian, as the routines start it: a Lorentzian share would drive the instrument's own width below zero.
      mustrain: { model: "isotropic", value: 1000, mix: 0 },
      atoms: info.atoms.map((s) => ({ label: s.label, type: s.species, xyz: s.xyz, occ: s.occ, mult: s.mult, adp: s.uij ? "A" : "I", ...(s.uij ? { uij: s.uij } : { uiso: s.uiso }) })),
    };
    if (!phase.framework) delete phase.framework;
    app.store.edit(`add phase ${unique}`, (p) => {
      p.phases.push(phase);
      for (const [c, label] of Object.entries(cage?.cages ?? {})) {
        const guest = phase.atoms.filter((x) => label.test(x.label));
        const perCell = cagesPerCell(phase, c);
        // The rounded occupancies of a structure file can come to 1.0008 guests in a full cage.
        const theta = (guest[0].occ * guest[0].mult) / perCell;
        if (theta > 1 && theta <= 1.002) for (const x of guest) x.occ /= theta;
        p.cages.push({ phase: unique, cage: c, atoms: guest.map((x) => x.label), cages_per_cell: perCell });
      }
      if (cage) p.constraints.push(...newRows(p));
    });
    app.selected = `phase:${project().phases.length - 1}`;
    return { phase: project().phases.length - 1, name: unique, atoms: phase.atoms.length, cages: project().cages.filter((g) => g.phase === unique).map((g) => g.cage) };
  });

  /** Hydrate rows that the project does not have yet. */
  function newRows(p: Project): Constraint[] {
    const have = new Set(p.constraints.map((c) => c.vars.join("|")));
    return hydrateConstraints(p).filter((c) => !have.has(c.vars.join("|")));
  }

  const phaseArg = int("Phase number, from 0", { minimum: 0 });
  function phaseAt(p: Project, i: number): Phase {
    if (!p.phases[i]) throw new Error(`no phase ${i}; the project has ${p.phases.length}`);
    return p.phases[i];
  }

  define<{ phase: number }>("remove_phase", "gProject", "Remove a phase with its cages and constraints (undo brings it back).", {
    args: obj({ phase: phaseArg }, ["phase"]),
    available: hasPhase,
    keywords: "phase remove 상 지우기",
    entries: (a) => a.store.project.phases.map((p, i) => ({ title: t("cmdRemove", { name: p.name }), args: { phase: i } })),
  }, (a) => {
    const name = phaseAt(project(), a.phase).name;
    app.store.edit(`remove phase ${name}`, (p) => {
      p.phases.splice(a.phase, 1);
      p.cages = p.cages.filter((g) => g.phase !== name);
      // Names carry the phase number, so those of later phases move down by one.
      const move = (v: string): string | null => {
        const m = /^(\d+):(.*)$/.exec(v);
        if (!m || Number(m[1]) < a.phase) return v;
        return Number(m[1]) === a.phase ? null : `${Number(m[1]) - 1}:${m[2]}`;
      };
      p.constraints = p.constraints.flatMap((c) => {
        const vars = c.vars.map(move);
        return vars.includes(null) ? [] : [{ ...c, vars: vars as string[] }];
      });
      p.refine = (p.refine ?? []).map(move).filter((v): v is string => v !== null);
      delete p.last_fit;
    });
    app.fit.result = null;
    // The fit of before held this phase, and the standard is a phase by its number.
    app.beforeFit = null;
    app.standard = app.standard > a.phase ? app.standard - 1 : app.standard === a.phase ? 0 : app.standard;
    app.selected = "project";
    return { removed: name };
  });

  define<{ phase: number; name?: string; framework?: string }>("set_phase", "gProject", "Rename a phase or set its cage framework.", {
    args: obj({ phase: phaseArg, name: str("Name", { minLength: 1, maxLength: 60 }), framework: str("Cage framework", { enum: frameworkNames }) }, ["phase"]),
    available: hasPhase,
    entries: () => [],
  }, (a) => {
    const old = phaseAt(project(), a.phase).name;
    if (a.name && a.name !== old && project().phases.some((p) => p.name === a.name)) throw new Error(`a phase ${a.name} exists`);
    app.store.edit(`phase ${old}`, (p) => {
      const ph = p.phases[a.phase];
      if (a.framework) ph.framework = a.framework;
      if (a.name) {
        for (const g of p.cages) if (g.phase === old) g.phase = a.name;
        ph.name = a.name;
      }
    });
    return { phase: a.phase, name: a.name ?? old };
  });

  define<{ name: string; value: number }>("set_parameter", "gProject", "Set a parameter by its GSAS-II name (get_parameters), for example :0:Zero, 0::a or 0::AUiso:9.", {
    args: obj({ name: str("Parameter name"), value: num("Value") }, ["name", "value"]),
    entries: () => [],
  }, (a) => {
    app.store.edit(`${a.name} = ${a.value}`, (p) => setParameter(p, a.name, a.value));
    return { name: a.name, value: a.value };
  });

  define<{ name: string; on: boolean }>("set_refine", "gProject", "Flag a parameter for the fit of flagged parameters, or take the flag away.", {
    args: obj({ name: str("Parameter name of get_parameters"), on: bool("Refined") }, ["name", "on"]),
    entries: () => [],
  }, (a) => {
    const q = parameters(project()).find((x) => x.name === a.name);
    if (!q) throw new Error(`no parameter ${a.name} in this project`);
    if (!q.block) throw new Error(`${a.name} is only set by hand`);
    app.store.edit(`refine ${a.name}`, (p) => {
      const rest = (p.refine ?? []).filter((n) => n !== a.name);
      p.refine = a.on ? [...rest, a.name] : rest;
    });
    return { name: a.name, refine: a.on };
  });

  define<{ kind: string; vars: string[]; mults?: number[]; total?: number }>("add_constraint", "gProject", "Add a constraint: equation (Σ mults·vars = total), equiv (all vars change together) or hold (vars stay).", {
    args: obj({
      kind: str("Kind", { enum: ["equation", "equiv", "hold"] }),
      vars: list(str("Parameter name"), "Parameter names", { minItems: 1, maxItems: 64 }),
      mults: list(num("Multiplier"), "One per name; 1 when left out", { maxItems: 64 }),
      total: num("Right-hand side of an equation; 0 when left out"),
    }, ["kind", "vars"]),
    entries: () => [],
  }, (a) => {
    const mults = a.mults ?? a.vars.map(() => 1);
    if (mults.length !== a.vars.length) throw new Error("mults and vars differ in length");
    const known = new Set(parameters(project()).flatMap((p) => [p.name, ...engineNames(p.name)]));
    for (const v of a.vars) if (!known.has(v)) throw new Error(`no parameter ${v} in this project`);
    if (a.kind !== "hold" && a.vars.length < 2) throw new Error(`${a.kind} needs two names or more`);
    const vars = a.vars.flatMap(engineNames);
    const row: Constraint = { kind: a.kind, vars, mults: vars.length === mults.length ? mults : vars.map(() => 1) };
    if (a.kind === "equation") row.total = a.total ?? 0;
    app.store.edit("add constraint", (p) => p.constraints.push(row));
    return { index: project().constraints.length - 1 };
  });

  define<{ index: number }>("remove_constraint", "gProject", "Remove a constraint by its number (undo brings it back).", {
    args: obj({ index: int("Number in the project's list", { minimum: 0 }) }, ["index"]), entries: () => [],
  }, (a) => {
    if (!project().constraints[a.index]) throw new Error(`no constraint ${a.index}`);
    app.store.edit("remove constraint", (p) => p.constraints.splice(a.index, 1));
    return { left: project().constraints.length };
  });

  define("add_hydrate_constraints", "gProject", "Add the equations of a hydrate model: one occupancy per guest molecule, shared Uiso, riding hydrogens.", {
    available: needs((a) => a.store.project.cages.length > 0, "whyNoCage"), keywords: "constraint hydrate 구속 하이드레이트",
  }, () => {
    const rows = newRows(project());
    if (rows.length) app.store.edit("hydrate constraints", (p) => p.constraints.push(...rows));
    return { added: rows.length };
  });

  define<{ which: "guests" | "water" | "both" }>("use_pseudo_atoms", "gProject", "Swap full-atom guests and/or water of the cages for ACELAB pseudo atoms (Me, Wa, Xc, …) in every phase with cages. The last fit is kept, so that the next one is compared with it.", {
    args: obj({ which: str("What becomes pseudo atoms", { enum: ["guests", "water", "both"] }) }, ["which"]),
    available: needs((a) => a.store.project.cages.length > 0, "whyNoCage"),
    entries: () => (["guests", "water", "both"] as const).map((which) => ({ title: t("cmdPseudo", { name: t(`pseudo_${which}` as Key) }), args: { which } })),
    keywords: "pseudo virtual atom molecule united 가상 원자 분자",
  }, (a) => {
    const before = project();
    const next = engine().toPseudo(JSON.stringify({ ...before, histogram: { ...before.histogram, data: {} } }), a.which);
    const r = app.fit.result;
    if (r && app.fresh && !hasPseudo(before)) app.baseline = { rwp: r.rwp, cages: r.occupancy.cages.map((x) => ({ phase: x.phase, cage: x.cage, theta: x.theta, sigma: x.sigma ?? null })) };
    next.histogram.data = before.histogram.data;
    // Atoms were renumbered: flags and uncertainties under their old names no longer fit.
    next.refine = (before.refine ?? []).filter((n) => !/::[A-Za-z]+\d*:\d+$/.test(n));
    delete next.last_fit;
    const known = new Set((before.warnings as string[] | undefined) ?? []);
    for (const w of (next.warnings as string[] | undefined) ?? []) if (!known.has(w)) app.say("warn", w);
    app.store.replace("pseudo atoms", next);
    return { phases: next.phases.map((p) => ({ name: p.name, atoms: p.atoms.map((x) => `${x.label} ${x.type}`) })) };
  });

  define<{ phase: number; cage: string; atoms: string[] }>("add_cage", "gProject", "Make atoms of a phase the guest molecule of a cage (SC, MC, LC or cation); the phase needs a framework.", {
    args: obj({ phase: phaseArg, cage: str("Cage", { enum: ["SC", "MC", "LC", "cation"] }), atoms: list(str("Atom label"), "Labels, the reference atom first", { minItems: 1, maxItems: 100 }) }, ["phase", "cage", "atoms"]),
    available: hasPhase,
    entries: () => [],
  }, (a) => {
    const ph = phaseAt(project(), a.phase);
    const n = cagesPerCell(ph, a.cage);
    for (const l of a.atoms) if (ph.atoms.filter((x) => x.label === l).length !== 1) throw new Error(`phase ${ph.name} has no single atom ${l}`);
    app.store.edit(`cage ${a.cage}`, (p) => {
      p.cages = p.cages.filter((g) => g.phase !== ph.name || g.cage !== a.cage);
      p.cages.push({ phase: ph.name, cage: a.cage, atoms: a.atoms, cages_per_cell: n });
    });
    return { cage: a.cage, cages_per_cell: n };
  });

  define<{ index: number }>("remove_cage", "gProject", "Remove a cage group by its number.", { args: obj({ index: int("Number", { minimum: 0 }) }, ["index"]), entries: () => [] }, (a) => {
    if (!project().cages[a.index]) throw new Error(`no cage ${a.index}`);
    app.store.edit("remove cage", (p) => p.cages.splice(a.index, 1));
    return { left: project().cages.length };
  });

  /* ---------- Molecule builder ---------- */

  const MOL_OPS = ["add_atom", "add_bonded", "delete", "set_element", "set_bond", "add_hydrogens", "remove_hydrogens"] as const;
  const MOL_FORMATS = ["pdb", "mol", "xyz"] as const;
  const molReady = (a: App): Key | null => wideOnly() ?? ready(a);
  const hasMol = (a: App): Key | null => molReady(a) ?? (a.editor ? null : "whyNoMolecule");
  /** A plain optimization holds the molecule; auto-optimize takes edits and starts again. */
  const molFree = (a: App): Key | null => hasMol(a) ?? (a.editor!.running && !a.editor!.auto ? "whyMolRunning" : null);
  const atomList = (description: string) => list(int("Atom index from 0", { minimum: 0 }), description);

  function editor(): MolEditor {
    if (!app.editor) throw new Error(t("whyNoMolecule"));
    return app.editor;
  }
  function energyOf(s: MolStructure, forceField: ForceFieldName): number | null {
    try {
      return engine().molEnergy(s, forceField);
    } catch {
      return null;
    }
  }
  const kj = (kcal: number | null) => (kcal === null ? null : kcal * KJ_PER_KCAL);
  function molSummary(e: MolEditor) {
    return {
      atoms: e.structure.elements.length,
      bonds: e.structure.bonds.length,
      formula: formula(e.structure),
      energy_kcal: e.energy,
      energy_kj: kj(e.energy),
      frozen: e.frozen.flatMap((f, i) => (f ? [i] : [])),
      selection: e.selection,
    };
  }

  function stopMol(e: MolEditor) {
    const job = e.running;
    e.running = null;
    job?.cancel();
  }

  /** Optimize from the molecule as it is; the geometry follows each slice at a watchable frame rate. */
  function optimizeMol(e: MolEditor, steps: number, frozen: boolean[]) {
    let job: Job<OptimizeResult & { total: number; cancelled: boolean }> | null = null;
    let shown = e.structure;
    type Frame = { structure: MolStructure; energy: number };
    const pending: Frame[] = [];
    // The last geometry queued, so the frames of the next slice start where it ends.
    let tail: Frame | null = e.energy === null ? null : { structure: e.structure, energy: e.energy };
    const tween = e.structure.elements.length <= MOL_GUEST_ATOMS ? MOL_TWEEN : 1;
    let lastFrame = 0;
    let anim = false;
    const apply = (ev: Frame) => {
      e.structure = shown = ev.structure;
      e.energy = ev.energy;
      e.energyTrail.push(ev.energy);
      app.changed();
    };
    const pump = (t: number): boolean => {
      if (pending.length && optimizeFrameDue(lastFrame, t)) {
        apply(pending.shift()!);
        lastFrame = t;
      }
      return pending.length > 0;
    };
    const frame = () => {
      if (app.editor !== e || (job && e.running !== job)) {
        anim = false;
        pending.length = 0;
        return;
      }
      if (pump(performance.now()) || e.running === job) nextMolFrame(frame);
      else anim = false;
    };
    const queue = (ev: Frame) => {
      const from = tail;
      const frames = from ? between(from.structure, ev.structure, tween) : [ev.structure];
      frames.forEach((structure, i) => pending.push({ structure, energy: from ? from.energy + ((ev.energy - from.energy) * (i + 1)) / frames.length : ev.energy }));
      tail = ev;
      catchUp(pending);
      if (!anim) {
        anim = true;
        lastFrame = 0;
        nextMolFrame(frame);
      }
    };
    const drain = () =>
      new Promise<void>((resolve) => {
        const step = () => {
          if (app.editor !== e || (job && e.running !== job)) {
            resolve();
            return;
          }
          if (pump(performance.now())) nextMolFrame(step);
          else resolve();
        };
        nextMolFrame(step);
      });
    e.energyTrail = e.energy === null ? [] : [e.energy];
    const watchT0 = performance.now();
    const guestWatch = async (r: OptimizeResult & { total: number; cancelled: boolean }) => {
      if (r.cancelled || e.structure.elements.length > MOL_GUEST_ATOMS) return;
      const wait = MOL_GUEST_WATCH_MS - (performance.now() - watchT0);
      if (wait > 0) await new Promise((res) => setTimeout(res, wait));
    };
    job = engine().molOptimize(e.structure, { max_steps: steps, frozen, force_field: e.forceField }, (ev) => {
      if (app.editor !== e || (job && e.running !== job)) return;
      queue(ev);
    });
    e.running = job;
    app.changed();
    return job.done.then(
      async (r) => {
        if (!r.cancelled && app.editor === e && e.running === job) queue(r);
        await drain();
        await guestWatch(r);
        if (app.editor === e && e.running === job) {
          e.running = null;
          Object.assign(e, { structure: r.structure, energy: r.energy, last: { steps: r.total, converged: r.converged }, estimated: r.estimated });
          e.energyTrail = [];
          app.changed();
        } else if (r.cancelled && app.editor === e && !e.running && e.structure === shown && r.force_field === e.forceField) {
          e.last = { steps: r.total, converged: false };
          e.estimated = r.estimated;
          e.energyTrail = [];
          app.changed();
        }
        return r;
      },
      async (err) => {
        if (e.running === job) e.running = null;
        e.energyTrail = [];
        app.changed();
        throw err;
      },
    );
  }

  /** With auto-optimize on, an optimization starts from the molecule as it now is. */
  function autoMol(e: MolEditor) {
    if (!e.auto) return;
    stopMol(e);
    optimizeMol(e, MOL_STEPS, e.frozen).catch((err) => {
      if (err instanceof Cancelled) return;
      e.auto = false;
      app.say("error", errText(err));
    });
  }

  function changeMol(e: MolEditor, structure: MolStructure, frozen: boolean[]) {
    remember(e);
    Object.assign(e, { structure, frozen, energy: energyOf(structure, e.forceField), last: null, estimated: [] });
    e.selection = e.selection.filter((i) => i < structure.elements.length);
    autoMol(e);
    app.changed();
  }

  function startMol(structure: MolStructure, title: string, last: MolEditor["last"] = null) {
    const before = app.editor;
    if (before) stopMol(before);
    const e = (app.editor = newEditor(structure, title));
    if (before) {
      carry(before, e);
      e.forceField = before.forceField;
    }
    Object.assign(e, { energy: energyOf(structure, e.forceField), last });
    app.say("info", t("logMolNew", { formula: formula(structure) || "-", atoms: structure.elements.length }));
    app.selected = "molecule";
    app.side = "inspect";
    app.changed();
    return molSummary(e);
  }

  define<{ tool?: "draw" | "select"; element?: string }>(
    "molecule_tool",
    "gMolecule",
    "The mouse tool of the molecule picture and the element it draws.",
    { args: obj({ tool: str("Tool", { enum: ["draw", "select"] }), element: str("Element symbol", { minLength: 1, maxLength: 2 }) }), available: molReady, entries: () => [], noAgent: true },
    (a) => {
      if (a.element !== undefined && !/^[A-Z][a-z]?$/.test(a.element)) throw new Error(`element ${a.element}: write a symbol such as C, Cl or Br`);
      if (a.tool) app.molTool.tool = a.tool;
      if (a.element) app.molTool.element = a.element;
      app.changed();
      return { ...app.molTool };
    },
  );

  define<{ guest?: string; smiles?: string; file?: string }>(
    "molecule_new",
    "gMolecule",
    "Start a molecule in the builder: empty, from a guest (built-in or saved in the project; list_guests names them), from SMILES (hydrogens added and a 3D embedding shown; press Optimize for a UFF minimum), or from a file of list_files (.pdb, .mol, .sdf, .xyz; bonds are found from the distances when the file has none). Give at most one of guest, smiles and file. SMILES stereo marks (/, \\ and @) are left out, with a warning. The molecule in the builder before stays in the undo history.",
    {
      args: obj({ guest: str("Guest molecule"), smiles: str("SMILES", { minLength: 1, maxLength: 400 }), file: str("Name of a file of list_files") }),
      available: molReady,
      keywords: "molecule builder new smiles avogadro 분자 빌더 새 분자",
    },
    async (a, ctx) => {
      if ([a.guest, a.smiles, a.file].filter((x) => x !== undefined).length > 1) throw new Error("give at most one of guest, smiles and file");
      if (a.guest !== undefined) return startMol(engine().molFromGuest(molecule(a.guest)), a.guest);
      if (a.smiles !== undefined) {
        const r = await engine().molFromSmiles(a.smiles);
        if (/[/\\@]/.test(a.smiles)) app.say("warn", t("logMolStereo"));
        return startMol(r.structure, a.smiles, null);
      }
      if (a.file !== undefined) {
        const f = (await file("molecule_new", a.file, ctx))!;
        const ext = f.name.split(".").pop()?.toLowerCase() ?? "";
        let read: MolFile;
        try {
          read = engine().molRead(await f.text(), ext as MolFormat);
        } catch (e) {
          throw new Error(t("readFail", { name: f.name, err: errText(e) }));
        }
        if (read.perceived) app.say("info", t("logMolPerceived", { name: f.name }));
        if (!read.orders_ok) app.say("warn", t("logMolOrders", { name: f.name }));
        return startMol(read.structure, read.title || f.name.replace(/\.[^.]+$/, ""));
      }
      return startMol({ elements: [], xyz: [], bonds: [] }, "");
    },
  );

  define<{ op: (typeof MOL_OPS)[number]; element?: string; at?: number[]; to?: number; order?: number; atoms?: number[]; atom?: number; a?: number; b?: number }>(
    "molecule_edit",
    "gMolecule",
    "Change the molecule in the builder by one edit: add_atom (element at x, y, z in Å), add_bonded (element bonded to atom to, order 1 to 3, placed by the geometry of to), delete (atoms), set_element (atom, element), set_bond (atoms a and b, order 0 to 3; 0 removes the bond), add_hydrogens (on every free valence), remove_hydrogens. Atoms count from 0 and are numbered again after a deletion. Undo goes back.",
    {
      args: obj(
        {
          op: str("Edit", { enum: [...MOL_OPS] }),
          element: str("Element symbol"),
          at: list(num("Å"), "Position x, y, z (Å)", { minItems: 3, maxItems: 3 }),
          to: int("Atom the new one bonds to", { minimum: 0 }),
          order: int("Bond order", { minimum: 0, maximum: 3 }),
          atoms: atomList("Atoms to delete"),
          atom: int("Atom", { minimum: 0 }),
          a: int("First atom of the bond", { minimum: 0 }),
          b: int("Second atom of the bond", { minimum: 0 }),
        },
        ["op"],
      ),
      available: molFree,
      entries: () => [],
      keywords: "molecule edit atom bond hydrogen 분자 편집 원자 결합 수소",
    },
    (a) => {
      const e = editor();
      const need = <T>(v: T | undefined, name: string): T => {
        if (v === undefined) throw new Error(`${a.op} needs ${name}`);
        return v;
      };
      const edit: MolEdit =
        a.op === "add_atom" ? { op: a.op, element: need(a.element, "element"), at: need(a.at, "at") as [number, number, number] }
        : a.op === "add_bonded" ? { op: a.op, element: need(a.element, "element"), to: need(a.to, "to"), order: a.order ?? 1 }
        : a.op === "delete" ? { op: a.op, atoms: need(a.atoms, "atoms") }
        : a.op === "set_element" ? { op: a.op, atom: need(a.atom, "atom"), element: need(a.element, "element") }
        : a.op === "set_bond" ? { op: a.op, a: need(a.a, "a"), b: need(a.b, "b"), order: need(a.order, "order") }
        : { op: a.op };
      const r = engine().molEdit(e.structure, edit);
      const frozen = frozenAfter(e, edit, r.structure);
      if (edit.op === "delete" || edit.op === "remove_hydrogens") e.selection = [];
      changeMol(e, r.structure, frozen);
      return { ...molSummary(e), added: r.added };
    },
  );

  define<{ atoms: number[]; add?: boolean }>(
    "molecule_select",
    "gMolecule",
    "Select atoms of the molecule in the builder, in the order given; add keeps the atoms selected before. Two, three or four selected atoms give a distance, an angle or a dihedral.",
    { args: obj({ atoms: atomList("Atoms"), add: bool("Keep the selection and add to it") }, ["atoms"]), available: hasMol, entries: () => [] },
    (a) => {
      const e = editor();
      const n = e.structure.elements.length;
      const bad = a.atoms.find((i) => i >= n);
      if (bad !== undefined) throw new Error(`no atom ${bad}; the molecule has ${n}`);
      const picked = a.add ? [...e.selection, ...a.atoms] : [...a.atoms];
      e.selection = picked.filter((x, k) => picked.indexOf(x) === k);
      app.changed();
      const k = e.selection.length;
      const measure = k >= 2 && k <= 4 ? engine().molMeasure(e.structure, e.selection) : null;
      return { selection: e.selection, measure, unit: k === 2 ? "Å" : k > 2 && k <= 4 ? "degrees" : null };
    },
  );

  const FIELD_NAMES = FORCE_FIELDS.map((f) => FORCE_FIELD_LABEL[f]).join(", ");
  function parseField(value: string): ForceFieldName {
    const found = FORCE_FIELDS.find((f) => f === value);
    if (!found) throw new Error(`unknown force field "${value}"; use ${FORCE_FIELDS.join(", ")}`);
    return found;
  }
  /** Change the force field of the builder: the energy follows it, and the sparkline of the old one goes. */
  function setField(e: MolEditor, forceField: ForceFieldName): boolean {
    if (e.forceField === forceField) return false;
    e.forceField = forceField;
    e.estimated = [];
    e.energyTrail = [];
    e.energy = energyOf(e.structure, forceField);
    return true;
  }

  define<{ steps?: number; frozen?: number[]; force_field?: string }>(
    "molecule_optimize",
    "gMolecule",
    `Optimize the geometry of the molecule in the builder (L-BFGS) and wait for it. The force field is the one of the builder (UFF until molecule_force_field changes it: ${FIELD_NAMES}); force_field sets it first. MMFF94 and MMFF94s suit organic molecules and refuse an element they have no atom type for (use UFF then); MMFF terms without a tabulated parameter are estimated and listed in estimated. Frozen atoms keep their place; frozen adds atoms for this run only. Every atom needs its hydrogens first. Returns the force field, the energy in kJ/mol and kcal/mol, the steps and whether the minimum was reached. Force-field geometries are approximate.`,
    {
      args: obj({
        steps: int("Most steps; 2000 when left out", { minimum: 1, maximum: MOL_STEPS }),
        frozen: atomList("Atoms also kept in place for this run"),
        force_field: str("Force field: uff, mmff94 or mmff94s; the builder's own when left out"),
      }),
      available: (a) => molFree(a) ?? (a.editor?.running ? "whyMolRunning" : null),
      keywords: "optimize geometry minimize uff mmff94 mmff94s force field 최적화 구조 에너지 힘장",
    },
    async (a) => {
      const e = editor();
      if (a.force_field !== undefined) setField(e, parseField(a.force_field));
      const frozen = e.frozen.map((f, i) => f || (a.frozen ?? []).includes(i));
      remember(e);
      let r: Awaited<ReturnType<typeof optimizeMol>>;
      try {
        r = await optimizeMol(e, a.steps ?? MOL_STEPS, frozen);
      } catch (err) {
        if (!(err instanceof Cancelled)) e.past.pop();
        throw err;
      }
      app.say("info", t(r.cancelled ? "logMolStopped" : "logMolOptimized", { ff: FORCE_FIELD_LABEL[r.force_field], energy: (r.energy * KJ_PER_KCAL).toFixed(2), steps: r.total }));
      return { force_field: r.force_field, estimated: r.estimated, energy_kcal: r.energy, energy_kj: r.energy * KJ_PER_KCAL, steps: r.total, converged: r.converged, stopped: r.cancelled };
    },
  );

  define<{ force_field: string }>(
    "molecule_force_field",
    "gMolecule",
    `Set the force field of the molecule in the builder: uff (any element; the default), mmff94 or mmff94s (organic molecules; a molecule with an element they have no type for needs UFF). The energy shown and every optimization after it use it; an auto-optimization starts again. Energies of different force fields do not compare.`,
    {
      args: obj({ force_field: str("Force field: uff, mmff94 or mmff94s") }, ["force_field"]),
      available: molFree,
      entries: () => FORCE_FIELDS.map((force_field) => ({ title: `${t("c_molecule_force_field")}: ${FORCE_FIELD_LABEL[force_field]}`, args: { force_field } })),
      keywords: "force field uff mmff94 mmff94s molecule 힘장 분자 힘 장",
    },
    (a) => {
      const e = editor();
      if (setField(e, parseField(a.force_field))) autoMol(e);
      app.changed();
      return { force_field: e.forceField, energy_kcal: e.energy, energy_kj: kj(e.energy) };
    },
  );

  define<{ on: boolean }>(
    "molecule_auto",
    "gMolecule",
    "Auto-optimize the molecule in the builder: on starts an optimization now and again after every edit, off stops it (and any optimization that runs) where it got to.",
    {
      args: obj({ on: bool("On or off") }, ["on"]),
      available: hasMol,
      entries: () => [
        { title: t("molAutoOn"), args: { on: true } },
        { title: t("molAutoOff"), args: { on: false } },
      ],
      keywords: "auto optimize stop 자동 최적화 멈추기",
    },
    (a) => {
      const e = editor();
      e.auto = a.on;
      if (a.on) {
        remember(e);
        autoMol(e);
      } else stopMol(e);
      app.changed();
      return { auto: e.auto, running: !!e.running };
    },
  );

  define<{ atoms?: number[]; on: boolean }>(
    "molecule_freeze",
    "gMolecule",
    "Freeze atoms of the molecule in the builder so that optimizations leave them in place, or free them again; the selected atoms when atoms is left out.",
    { args: obj({ atoms: atomList("Atoms; the selection when left out"), on: bool("Freeze, or free") }, ["on"]), available: molFree, entries: () => [] },
    (a) => {
      const e = editor();
      const atoms = a.atoms ?? e.selection;
      if (!atoms.length) throw new Error("select atoms or name them");
      const n = e.structure.elements.length;
      const bad = atoms.find((i) => i >= n);
      if (bad !== undefined) throw new Error(`no atom ${bad}; the molecule has ${n}`);
      changeMol(e, e.structure, e.frozen.map((f, i) => (atoms.includes(i) ? a.on : f)));
      return molSummary(e);
    },
  );

  for (const [id, back, description] of [
    ["molecule_undo", true, "Undo the last change to the molecule in the builder."],
    ["molecule_redo", false, "Redo the change to the molecule in the builder that was undone last."],
  ] as const) {
    define(id, "gMolecule", description, { available: molFree, keywords: back ? "undo molecule 분자 실행 취소" : "redo molecule 분자 다시 실행" }, () => {
      const e = editor();
      if (!e.auto) stopMol(e);
      if (!(back ? undo(e) : redo(e))) throw new Error(back ? "nothing to undo" : "nothing to redo");
      e.energy = energyOf(e.structure, e.forceField);
      e.estimated = [];
      autoMol(e);
      app.changed();
      return molSummary(e);
    });
  }

  define<{ name: string; title?: string }>(
    "molecule_save_guest",
    "gMolecule",
    "Save the molecule in the builder as a guest of the project, about its centre of mass, so that place_guest and build_phase take it like a built-in one. The name is letters and digits and is not a built-in guest's; a guest of the project with that name is replaced. Undo takes it out.",
    { args: obj({ name: str("Guest name", { minLength: 1, maxLength: 20 }), title: str("A line about it", { maxLength: 120 }) }, ["name"]), available: hasMol, entries: () => [] },
    (a) => {
      const e = editor();
      if (engine().guestMolecules().some((m) => m.name === a.name)) throw new Error(`${a.name} is the name of a built-in guest`);
      const guest = engine().molToGuest(e.structure, a.name, a.title ?? e.title);
      const replaced = (project().molecules ?? []).some((m) => m.name === a.name);
      app.store.edit(`guest ${a.name}`, (p) => {
        p.molecules = [...(p.molecules ?? []).filter((m) => m.name !== a.name), guest];
      });
      app.say("info", t("logMolSaved", { name: a.name }));
      return { name: a.name, atoms: guest.elements.length, replaced };
    },
  );

  define<{ format: (typeof MOL_FORMATS)[number] }>(
    "molecule_export",
    "gMolecule",
    "Save the molecule in the builder as a file: PDB with CONECT records, MDL MOL or XYZ.",
    {
      args: obj({ format: str("Format", { enum: [...MOL_FORMATS] }) }, ["format"]),
      available: hasMol,
      entries: () => MOL_FORMATS.map((format) => ({ title: `${t("c_molecule_export")} (.${format})`, args: { format } })),
      keywords: "export save pdb mol xyz 내보내기 저장",
    },
    (a) => {
      const e = editor();
      const text = engine().molWrite(e.structure, a.format, e.title);
      const name = `${e.title.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "molecule"}.${a.format}`;
      host.download(new Blob([text], { type: "text/plain" }), name);
      return { name, bytes: text.length };
    },
  );

  /* ---------- Guests ---------- */

  const TEMPLATES = ["SC_only", "SC_LC", "pure"] as const;
  const searchFree = (a: App): Key | null => (a.search.running ? "whySearchRunning" : null);
  const guestReady = (a: App): Key | null => wideOnly() ?? hasPhase(a) ?? searchFree(a);
  /** The model without its pattern, which the engine does not need to edit it. */
  const bare = (p: Project) => JSON.stringify({ ...p, histogram: { ...p.histogram, data: {} } });
  const shiftOf = (pose: Pose) => Math.hypot(...pose.offset);

  /** Put a model the engine edited in place of the project. */
  function useModel(label: string, before: Project, next: Project, renumbered: boolean) {
    next.histogram.data = before.histogram.data;
    // Atoms were renumbered: flags and uncertainties under their old names no longer fit.
    next.refine = renumbered ? (before.refine ?? []).filter((n) => !/::[A-Za-z]+\d*:\d+$/.test(n)) : before.refine;
    if (renumbered) delete next.last_fit;
    if (renumbered) app.beforeFit = app.poseApplied = null;
    app.store.replace(label, next);
  }

  /** Say so when a guest just placed or moved touches the host. It stays where it was put: the choice is the user's. */
  function warnContact(phase: string, guests: { guest: string; cage: string }[]) {
    const said: string[] = [];
    for (const g of guests) {
      let w: string | null = null;
      try {
        w = engine().guestContact(json(), phase, g.guest, g.cage);
      } catch {
        // A guest that is no cage group of its own has nothing to check.
      }
      if (w && !said.includes(w)) said.push(w);
    }
    for (const w of said) app.say("warn", w);
    return said;
  }

  /** A molecule by name: the project's own before a built-in one, as the engine reads a project. */
  function molecule(name: string): Molecule {
    const m = (project().molecules ?? []).find((x) => x.name === name) ?? app.molecules.find((x) => x.name === name);
    if (!m) throw new Error(`no molecule ${name}; there are ${guestCount(app.guests)}`);
    return m;
  }
  /** How many guests there are, for a description; before the engine is up, only where they are listed. */
  const guestsThere = () => (app.engine ? guestCount(app.guests) : "list_guests names them");
  define<{ query?: string; name?: string }>(
    "list_guests",
    "gProject",
    "The guest molecules place_guest, build_phase and molecule_new take: the built-in library of the loaded engine, then those saved in the project. Each has name, title, formula, atoms and source (built-in or project). The library is a list of ready-made rigid molecules and says nothing about where a guest belongs: the engine puts any molecule into any cage. query keeps the molecules whose name, title or formula has every word of it; name gives one molecule, with geometry (where its coordinates come from) for a built-in one. A molecule that is not listed is made with molecule_new. Changes nothing.",
    {
      args: obj({
        query: str("Words to find in name, title or formula", { maxLength: 80 }),
        name: str("One molecule", { minLength: 1, maxLength: 40 }),
      }),
      available: ready,
      keywords: "guest library molecules list formula 객체 분자 목록",
    },
    (a, ctx) => {
      const all = app.guests;
      const own = all.filter((g) => g.source === "project").length;
      const counts = { built_in: all.length - own, project: own };
      if (a.name !== undefined) {
        const one = all.find((g) => g.name === a.name);
        if (!one) throw new Error(`no molecule ${a.name}; there are ${guestCount(all)}`);
        return { ...counts, count: 1, guests: [guestRecord(one, true)] };
      }
      const found = filterGuests(all, a.query ?? "");
      if (ctx.source !== "agent") app.say("info", t("logGuestLibrary", { n: counts.built_in, own: counts.project }));
      return { ...counts, count: found.length, guests: found.map((g) => guestRecord(g)) };
    },
  );

  define<{ scope: string; text: string }>("guest_filter", "gProject", "Narrow a list of guest molecules of the page to what is typed.", { noAgent: true, entries: () => [], args: obj({ scope: str("List", { enum: ["place", "build", "molecule"] }), text: str("Text", { maxLength: 80 }) }, ["scope", "text"]) }, (a) => {
    app.guestFilter = { ...app.guestFilter, [a.scope]: a.text };
    app.changed();
  });

  define<{ slot: string; name: string }>("guest_pick", "gProject", "Choose a molecule in a list of guest molecules of the page, before its form is sent.", { noAgent: true, entries: () => [], args: obj({ slot: str("List or row", { pattern: "^(place|molecule|build[0-9])$" }), name: str("Molecule; empty for none", { maxLength: 40 }) }, ["slot", "name"]) }, (a) => {
    app.guestPick = { ...app.guestPick, [a.slot]: a.name };
    app.changed();
  });

  define<{ phase?: number; cage?: string; molecule?: string; theta?: number; replace?: boolean; hypothesis?: (typeof TEMPLATES)[number] }>(
    "place_guest",
    "gProject",
    () => `Put a guest molecule into every cage of one kind of a phase with a framework (sI, sII or sH): one rigid body at the cage centre with cage occupancy theta, and its cage group. molecule is a built-in guest such as CH4, CO2 or THF, or a molecule saved in the project from the molecule builder (${guestsThere()}; any molecule goes into any cage); replace first takes out atoms that sit on the cage centre and the guest a built-in reference has in that cage (the THF of sII THF), and the answer's removed counts the atoms it took out; 0 on a phase from a CIF means that the old guest is still there: make its atoms a cage with add_cage first. Or build a mixed-guest model of R22 and N2 with hypothesis: SC_only (R22 in LC, N2 in SC), SC_LC (N2 in LC too, the large cage full), pure (R22 in LC).`,
    {
      args: obj({
        phase: phaseArg,
        cage: str("Cage", { enum: ["SC", "MC", "LC"] }),
        molecule: str("Molecule of the built-in list or of the project"),
        theta: num("Cage occupancy, 0 to 1; 1 when left out"),
        replace: bool("Take out atoms on the cage centre and the guest of a built-in reference first"),
        hypothesis: str("Mixed-guest model of R22 and N2, in place of molecule and cage", { enum: [...TEMPLATES] }),
      }),
      available: guestReady,
      entries: () => [],
      keywords: "guest molecule cage hypothesis 객체 분자 케이지 가설",
    },
    (a) => {
      const before = project();
      const ph = phaseAt(before, a.phase ?? 0);
      let next: Project;
      if (a.hypothesis) next = engine().guestHypothesis(bare(before), ph.name, a.hypothesis, [molecule("R22"), molecule("N2")]);
      else {
        if (!a.cage || !a.molecule) throw new Error("name a molecule and a cage, or a hypothesis");
        next = engine().placeGuest(bare(before), ph.name, a.cage, molecule(a.molecule), a.theta ?? 1, undefined, a.replace ?? false);
      }
      useModel(a.hypothesis ?? `guest ${a.molecule}`, before, next, true);
      if (!a.hypothesis) warnContact(ph.name, [{ guest: a.molecule!, cage: a.cage! }]);
      app.say("info", a.hypothesis ? t("logHypothesis", { name: a.hypothesis, phase: ph.name }) : t("logGuestPlaced", { guest: a.molecule!, cage: a.cage!, phase: ph.name }));
      const at = a.phase ?? 0;
      const now = phaseAt(project(), at);
      const guests = guestRows(project(), now);
      // The form of the page starts again, and with it the molecule chosen in its list.
      const { place: _, ...picks } = app.guestPick;
      app.guestPick = picks;
      if (a.hypothesis) return { guests };
      if (!a.replace) return { guests };
      const names = { cage: a.cage!, phase: ph.name };
      const placed = project().cages.find((g) => g.phase === ph.name && g.cage === a.cage && g.guest === a.molecule)!.atoms.length;
      const removed = ph.atoms.length + placed - now.atoms.length;
      if (removed) app.say("info", t("logGuestTaken", { ...names, n: removed }));
      else {
        const caged = guestAtoms(project(), at);
        const loose = now.atoms.filter((x, i) => !caged.has(i) && !isHostO(x.type) && !isH(x.type)).length;
        if (loose) app.say("warn", t("logNotReplaced", { ...names, n: loose }));
      }
      return { guests, removed };
    },
  );

  define<{ phase?: number; guest: string; cage: string }>("remove_guest", "gProject", "Take a guest out of a cage: its atoms, its rigid body, its cage group and the constraints that name it (undo brings it back).", {
    args: obj({ phase: phaseArg, guest: str("Guest"), cage: str("Cage") }, ["guest", "cage"]),
    available: guestReady,
    entries: () => [],
  }, (a) => {
    const before = project();
    const ph = phaseAt(before, a.phase ?? 0);
    useModel(`remove ${a.guest}`, before, engine().removeGuest(bare(before), ph.name, a.guest, a.cage), true);
    return { guests: guestRows(project(), phaseAt(project(), a.phase ?? 0)) };
  });

  define<{ phase?: number; guest: string; cage: string; start?: "centre" | "current"; seed?: number; steps?: number; restarts?: number; radius?: number }>(
    "search_pose",
    "gFit",
    "Search the start position of a guest molecule in its cage and wait for it: Monte Carlo with simulated annealing over the offset from the cage centre and the orientation, scored by Rwp with the scales solved at every pose. start centre (the default): each restart begins at the cage centre in a random orientation. start current: each restart begins at the pose the guest has now, as pose_from_md and apply_pose or a fit left it, and no pose comes back worse than it. A run repeats with its seed. Returns the distinct poses, best first, with their Rwp, their shift from the cage centre and how many restarts ended there; no pose brings a guest atom within 2 Å of a host oxygen. The project is not changed: apply_pose uses a pose.",
    {
      args: obj({
        phase: phaseArg,
        guest: str("Guest"),
        cage: str("Cage"),
        start: str("Where each restart begins; centre when left out", { enum: ["centre", "current"] }),
        seed: int("Seed; 1 when left out", { minimum: 0, maximum: 2147483647 }),
        steps: int("Moves per restart; 300 when left out", { minimum: 10, maximum: 5000 }),
        restarts: int("Restarts; 4 when left out", { minimum: 1, maximum: 32 }),
        radius: num("Largest move from where a restart begins (Å); 0.8 when left out", { minimum: 0, maximum: 3 }),
      }, ["guest", "cage"]),
      available: (a) => wideOnly() ?? fitReady(a) ?? searchFree(a),
      entries: () => [],
      keywords: "search pose start position monte carlo annealing 탐색 자세 시작 위치",
    },
    async (a) => {
      const ph = phaseAt(project(), a.phase ?? 0);
      const target = { phase: ph.name, guest: a.guest, cage: a.cage };
      const options: SearchOptions = { seed: a.seed ?? 1, steps: a.steps ?? 300, restarts: a.restarts ?? 4, start: a.start ?? "centre", radius: a.radius ?? 0.8 };
      // Starting over puts another state here; what this search still sends is then dropped.
      const state: PoseSearch = (app.search = { running: null, target, options, step: null, result: null, error: null });
      let best: RankedPose | null = null;
      const job = engine().searchPose(json(), [target], options, (e) => {
        if (app.search !== state) return;
        if (e.type === "step") state.step = e;
        else best = { rwp: e.rwp, poses: e.poses, reached: 0 };
        app.changed();
      });
      state.running = job;
      app.bottom = "poses";
      app.say("info", t("logSearchStart", { guest: a.guest, cage: a.cage, seed: options.seed }));
      const gone = { cancelled: true, ranked: [] };
      let result: SearchResult;
      try {
        result = await job.done;
      } catch (e) {
        if (app.search !== state) return gone;
        state.running = null;
        app.changed();
        if (!(e instanceof Cancelled)) {
          state.error = errText(e);
          app.say("error", t("logSearchFail", { err: errText(e) }));
          throw e;
        }
        // The worker was ended before it answered: the last best pose it sent is what is left.
        if (!best) {
          app.say("warn", t("logSearchStop"));
          return gone;
        }
        result = { ranked: [best], done: state.step?.done ?? 0, of: state.step?.of ?? options.steps * options.restarts, seed: options.seed, cancelled: true };
      }
      if (app.search !== state) return gone;
      state.running = null;
      state.result = result;
      app.changed();
      if (!result.ranked.length) app.say("warn", t("logSearchNone"));
      else app.say("info", t(result.cancelled ? "logSearchStopAt" : "logSearchDone", { rwp: result.ranked[0].rwp.toFixed(3), n: result.ranked.length }));
      return {
        seed: result.seed, done: result.done, of: result.of, cancelled: result.cancelled,
        ranked: result.ranked.map((r, rank) => ({ rank, rwp: r.rwp, reached: r.reached, shift: shiftOf(r.poses[0].pose), pose: r.poses[0].pose })),
      };
    },
  );

  /** The undo step of apply_pose. */
  const POSE_STEP = "guest pose";
  define("stop_search", "gFit", "Stop the running pose search; the best pose so far stays in the list.", { available: (a) => (a.search.running ? null : "whyNoSearch"), keywords: "stop cancel search 멈추기 탐색" }, () => {
    app.search.running?.cancel();
    return { stopping: true };
  });

  define<{ phase?: number; guest?: string; cage?: string; from?: "centre" | "search" | "md"; rank?: number; pose?: Pose }>(
    "apply_pose",
    "gProject",
    "Move a guest molecule to a start position (undo takes it back). from centre: the cage centre in the orientation it was built with. from search: pose number rank of the last search_pose, 0 the best. from md: the typical pose of pose_from_md for this guest and cage. Or give pose {offset: [x, y, z] in Å from the cage centre, quaternion: [r, i, j, k]}. centre, md and pose need guest and cage.",
    {
      args: obj({
        phase: phaseArg,
        guest: str("Guest"),
        cage: str("Cage"),
        from: str("Where the pose comes from", { enum: ["centre", "search", "md"] }),
        rank: int("Row of the search list", { minimum: 0 }),
        pose: { type: "object", description: "An explicit pose", properties: { offset: list(num("Å"), "Offset from the cage centre", { minItems: 3, maxItems: 3 }), quaternion: list(num("Component"), "Orientation r, i, j, k", { minItems: 4, maxItems: 4 }) }, required: ["offset", "quaternion"], additionalProperties: false } as Schema,
      }),
      available: guestReady,
      entries: () => [],
      keywords: "pose start position apply 자세 시작 위치 적용",
    },
    (a) => {
      const before = project();
      let moves: { phase: string; guest: string; cage: string; pose: Pose }[];
      if (a.from === "search") {
        const row = app.search.result?.ranked[a.rank ?? 0];
        if (!row || !app.search.target) throw new Error(t("whyNoPose"));
        moves = row.poses.map((x) => ({ phase: app.search.target!.phase, ...x }));
      } else {
        if (!a.guest || !a.cage) throw new Error("name the guest and its cage");
        const phase = phaseAt(before, a.phase ?? 0).name;
        const md = app.mdPoses?.phase === phase ? app.mdPoses.poses.find((x) => x.guest === a.guest && x.cage === a.cage) : undefined;
        if (a.from === "md" && !md) throw new Error(t("whyNoMdPose", { guest: a.guest, cage: a.cage }));
        const pose = a.from === "md" ? md!.pose : a.from === "centre" ? { offset: [0, 0, 0], quaternion: [1, 0, 0, 0] } satisfies Pose : a.pose;
        if (!pose) throw new Error("give from (centre, search or md) or a pose");
        moves = [{ phase, guest: a.guest, cage: a.cage, pose }];
      }
      let next = before;
      for (const m of moves) next = engine().applyPose(bare(next), m.phase, m.guest, m.cage, m.pose);
      useModel(POSE_STEP, before, next, false);
      for (const m of moves) warnContact(m.phase, [m]);
      // What repeats the search goes with the next fit into the results file; another kind of pose is no search.
      const found = a.from === "search" ? app.search : null;
      app.poseApplied = found?.result && found.target
        ? { ...found.target, seed: found.result.seed, steps: found.options?.steps ?? null, restarts: found.options?.restarts ?? null, radius: found.options?.radius ?? null, start: found.options?.start ?? null, rank: a.rank ?? 0, rwp: found.result.ranked[a.rank ?? 0].rwp, reached: found.result.ranked[a.rank ?? 0].reached }
        : null;
      for (const m of moves) app.say("info", t("logPoseApplied", { guest: m.guest, cage: m.cage, shift: shiftOf(m.pose).toFixed(2) }));
      return { applied: moves.map((m) => ({ guest: m.guest, cage: m.cage, shift: shiftOf(m.pose), pose: m.pose })) };
    },
  );

  define<{ on: boolean }>("set_refine_orientation", "gFit", "Whether the structure routine also refines the origin and the orientation of guest molecules that are rigid bodies (off at first). A stage that moves a guest atom more than the limit guest_shift_max from its start, or within 2 Å of a host oxygen, is undone and its block held.", {
    args: obj({ on: bool("Refine them") }, ["on"]),
    available: wideOnly,
    entries: (a) => [{ title: t(a.refineOrientation ? "cmdOrientOff" : "cmdOrientOn"), args: { on: !a.refineOrientation } }],
    keywords: "orientation origin guest rigid body 방향 위치 객체",
  }, (a) => {
    app.refineOrientation = a.on;
    app.changed();
    return { refine_orientation: app.refineOrientation };
  });

  define<{ on: boolean }>("set_refine_background", "gFit", "Whether the structure routine also refines the background terms with the scales against the structure model, after the structure blocks (off at first). Off, the background stays the one estimated before the structure was fitted. On, Rwp usually falls, but a background fitted against the structure can absorb intensity the model lacks, so compare the occupancies with a run without it; the result carries a note that the background was refined.", {
    args: obj({ on: bool("Refine them") }, ["on"]),
    available: wideOnly,
    entries: (a) => [{ title: t(a.refineBackground ? "cmdBackgroundOff" : "cmdBackgroundOn"), args: { on: !a.refineBackground } }],
    keywords: "background chebyshev structure 배경",
  }, (a) => {
    app.refineBackground = a.on;
    app.changed();
    return { refine_background: app.refineBackground };
  });

  define<{ on: boolean }>("set_full_cage_at_one", "gFit", "Whether the structure routine, in a single fit and in a series, fixes a cage of one guest at an occupancy of 1 when the fit asks for more and 1 lies within 3 σ of the asked value (off at first). Off, such a stage is refused and listed as held. On, the stage is undone, the cage is fixed at 1 for the rest of the routine, the stage runs again and the result carries a note with the asked value and its σ. A cage asked further above 1, or one shared by two guests, is refused in both cases.", {
    args: obj({ on: bool("Fix such a cage at 1") }, ["on"]),
    available: wideOnly,
    entries: (a) => [{ title: t(a.fullCageAtOne ? "cmdFullCageOff" : "cmdFullCageOn"), args: { on: !a.fullCageAtOne } }],
    keywords: "cage occupancy full theta 케이지 점유율 동공",
  }, (a) => {
    app.fullCageAtOne = a.on;
    app.changed();
    return { full_cage_at_one: app.fullCageAtOne };
  });

  define<{ on: boolean }>("set_hold_guest_uiso", "gFit", "Whether the structure routine, in a single fit and in a series, holds the Uiso of a guest atom when a fit puts it below zero and zero lies within 3 σ of the fitted value (off at first). Off, such a stage is refused and listed as held. On, the stage is undone, the atom keeps the Uiso it had before that stage for the rest of the routine, with the Uiso tied to it, the stage runs again and the result carries a note with the value kept, the fitted value and its σ. A Uiso further below zero, and a negative Uiso of the host, are refused in both cases.", {
    args: obj({ on: bool("Hold such a Uiso") }, ["on"]),
    available: wideOnly,
    entries: (a) => [{ title: t(a.holdGuestUiso ? "cmdHoldUisoOff" : "cmdHoldUisoOn"), args: { on: !a.holdGuestUiso } }],
    keywords: "uiso displacement thermal negative guest 변위 열진동 음수 객체",
  }, (a) => {
    app.holdGuestUiso = a.on;
    app.changed();
    return { hold_guest_uiso: app.holdGuestUiso };
  });

  const LAMBDAS: Record<string, [number, number?]> = { cuka1: [CU_KA1], cuka12: [CU_KA1, CU_KA2] };
  define<{ radiation?: string; wavelength?: number; preset?: string; polarization?: number }>("set_instrument", "gProject", "Radiation and wavelength of the histogram.", {
    args: obj({
      radiation: str("X-ray or constant-wavelength neutron", { enum: ["xray", "neutron"] }),
      preset: str("Cu Kα1 alone, or Kα1 with Kα2", { enum: ["cuka1", "cuka12"] }),
      wavelength: num("λ (Å)", { minimum: 0.1001, maximum: 4.9999 }),
      polarization: num("Polarization fraction", { minimum: 0, maximum: 1 }),
    }),
    keywords: "wavelength lambda copper neutron 파장 구리 중성자",
    entries: (a) => [
      { title: t("cmdPreset", { name: "Cu Kα1" }), hint: !a.store.project.histogram.instrument.lam2 && a.store.project.histogram.instrument.lam === CU_KA1 ? t("current") : undefined, args: { preset: "cuka1" } },
      { title: t("cmdPreset", { name: "Cu Kα1 + Kα2" }), hint: a.store.project.histogram.instrument.lam2 ? t("current") : undefined, args: { preset: "cuka12" } },
    ],
  }, (a) => {
    app.store.edit("instrument", (p) => {
      let i = p.histogram.instrument;
      if (i.tof) {
        p.histogram.instrument = i = emptyProject().histogram.instrument;
        p.histogram.limits = points(p) ? p.histogram.limits : [5, 60];
      }
      if (a.radiation) i.type = a.radiation === "neutron" ? "PNC" : "PXC";
      if (a.preset) {
        [i.lam, i.lam2] = LAMBDAS[a.preset];
        i.i2_i1 = i.lam2 ? KA2_RATIO : undefined;
      }
      if (a.wavelength !== undefined) {
        i.lam = a.wavelength;
        i.lam2 = i.i2_i1 = undefined;
      }
      if (a.polarization !== undefined) i.polariz = a.polarization;
      if (i.lam2 === undefined) {
        delete i.lam2;
        delete i.i2_i1;
      }
    });
    const i = project().histogram.instrument;
    return { type: i.type, lam: i.lam, lam2: i.lam2 ?? null };
  });

  define<{ limits?: number[]; geometry?: "Bragg-Brentano" | "Debye-Scherrer"; background_terms?: number; name?: string }>("set_histogram", "gProject", "Fit limits, geometry, number of background terms, project name.", {
    args: obj({
      limits: list(num("2θ (°) or TOF (µs)"), "Low and high limit", { minItems: 2, maxItems: 2 }),
      geometry: str("Geometry", { enum: ["Bragg-Brentano", "Debye-Scherrer"] }),
      background_terms: int("Chebyshev terms", { minimum: 1, maximum: 36 }),
      name: str("Project name", { minLength: 1, maxLength: 80 }),
    }),
    entries: () => [],
  }, (a) => {
    if (a.limits && !(a.limits[0] > 0 && a.limits[0] < a.limits[1] && (isTof(project()) || a.limits[1] < 180))) throw new Error("limits must satisfy 0 < low < high < 180");
    if (a.geometry === "Bragg-Brentano" && isTof(project())) throw new Error("time of flight needs Debye-Scherrer");
    app.store.edit("histogram", (p) => {
      const h = p.histogram;
      if (a.limits) h.limits = [a.limits[0], a.limits[1]];
      if (a.geometry) h.geometry = a.geometry;
      if (a.background_terms) h.background.coeffs = Array.from({ length: a.background_terms }, (_, k) => h.background.coeffs[k] ?? 0);
      if (a.name) p.name = a.name;
    });
    return { limits: project().histogram.limits, geometry: project().histogram.geometry, terms: project().histogram.background.coeffs.length, name: project().name };
  });

  /* ---------- Fit ---------- */

  function showResult(r: FitResult) {
    const tick = (x: FitResult["ticks"][number]["ticks"][number]) => ({ hkl: x.hkl, two_theta: x.two_theta, d: x.d, i: x.mult });
    app.calculated = {
      x: r.curves.two_theta, calc: r.curves.y_calc, bkg: r.curves.y_bkg, diff: r.curves.diff,
      ticks: r.ticks.map((p) => ({ phase: p.phase, ticks: p.ticks.map(tick) })),
      bkg0: r.checked?.background.initial,
      unexplained: r.checked?.unexplained.map((u) => u.two_theta),
      revision: app.store.revision,
    };
  }

  const RECIPE_HELP =
    "hydrate_default: the staged hydrate recipe. flagged: one stage of the flagged parameters. identify, quantify, structure: checked routines (constant wavelength) that fit the background and a Le Bail model first, keep every stage only inside the limits of set_limit, and report a status with the blocks they held; identify lists the peaks the phases do not explain, quantify gives weight fractions, structure also refines guest occupancy, Uiso and host positions. irf: the instrument profile (Zero, U, V, W, X, Y) from the pattern of a line-profile standard such as LaB6, with the phase named by standard as the only phase of the fit; the profile is then marked as calibrated and the routines hold it.";
  define<{ recipe?: RecipeKind; max_cycles?: number; standard?: number }>("set_recipe", "gFit", `Which fit run_fit runs. ${RECIPE_HELP}`, {
    available: wideOnly,
    args: obj({ recipe: str("Recipe", { enum: [...RECIPES] }), max_cycles: int("Cycles per stage of hydrate_default and flagged", { minimum: 1, maximum: 100 }), standard: int("Phase that is the standard of irf, from 0", { minimum: 0 }) }),
    entries: (a) => RECIPES.map((r) => ({ title: t("cmdRecipe", { name: t(RECIPE_NAME[r]) }), hint: a.recipe === r ? t("current") : undefined, args: { recipe: r } })),
  }, (a) => {
    if (a.recipe) app.recipe = a.recipe;
    if (a.max_cycles) app.maxCycles = a.max_cycles;
    if (a.standard !== undefined) app.standard = project().phases.indexOf(phaseAt(project(), a.standard));
    app.changed();
    return { recipe: app.recipe, max_cycles: app.maxCycles, standard: app.standard };
  });

  const LIMITS = ["guest_uiso", "host_o_uiso", "host_h_uiso", "microstrain", "size"] as const;
  const SHIFTS = ["host_shift_max", "guest_shift_max"] as const;
  define<{ name?: (typeof LIMITS)[number] | (typeof SHIFTS)[number]; min?: number; max?: number; warn?: number; reset?: boolean }>(
    "set_limit",
    "gFit",
    "A limit of the checked routines: a stage whose value leaves [min, max] is undone and its block held; a value above warn gives a warning. guest_uiso, host_o_uiso, host_h_uiso in Å², microstrain (×10⁻⁶), size (µm); host_shift_max and guest_shift_max (Å, how far a host oxygen or a guest atom may move from its start) take max only. reset puts all defaults back.",
    {
      available: wideOnly,
      args: obj({ name: str("Which limit", { enum: [...LIMITS, ...SHIFTS] }), min: num("Lowest value", { minimum: 0 }), max: num("Highest value", { exclusiveMinimum: 0 }), warn: num("Warn above", { exclusiveMinimum: 0 }), reset: bool("Put the defaults back") }),
      entries: () => [],
    },
    (a) => {
      const given = [a.min, a.max, a.warn].filter((v) => v !== undefined);
      if (given.some((v) => !Number.isFinite(v))) throw new Error("a limit is a number");
      if (!a.reset && (!a.name || !given.length)) throw new Error("name a limit and give min, max or warn; or reset");
      // A limit of zero or below would refuse every stage, also one that moved nothing.
      if ((a.min ?? 0) < 0 || (a.max ?? 1) <= 0 || (a.warn ?? 1) <= 0) throw new Error("min is 0 or more; max and warn are above 0");
      const shift = a.name === "host_shift_max" || a.name === "guest_shift_max";
      if (shift && (a.min !== undefined || a.warn !== undefined)) throw new Error(`${a.name} takes max only`);
      app.store.edit("limits", (p) => {
        if (a.reset) delete p.limits;
        if (!a.name || !given.length) return;
        const limits = (p.limits ??= {});
        if (a.name === "host_shift_max" || a.name === "guest_shift_max") {
          if (a.max === undefined) throw new Error(`${a.name} takes max`);
          limits[a.name] = a.max;
          return;
        }
        const next: Limit = { ...DEFAULT_LIMITS[a.name], ...limits[a.name], ...(a.min !== undefined && { min: a.min }), ...(a.max !== undefined && { max: a.max }), ...(a.warn !== undefined && { warn: a.warn }) };
        if (next.min !== undefined && next.max !== undefined && !(next.min < next.max)) throw new Error(`min ${next.min} must be below max ${next.max}`);
        limits[a.name] = next;
      });
      return { limits: { ...DEFAULT_LIMITS, ...project().limits } };
    },
  );

  const notTof = (a: App): Key | null => (isTof(a.store.project) ? "whyCwOnly" : null);
  define<{ source: ProfileSource }>("set_profile_source", "gFit", "Where the profile widths U, V, W, X, Y come from. instrument: an instrument file (a calibration); the checked routines never refine it, but when its widths are not physical in the fitted range they switch to sample-derived and say so in the notes. sample-derived: no calibration exists; the routines refine the widths on this sample and then fix them, and the result says that the profile is not transferable. standard: the widths were calibrated on a line-profile standard (the irf routine sets this with its note); held like an instrument file. Another source drops the calibration note.", {
    available: (a) => wideOnly() ?? notTof(a),
    args: obj({ source: str("Source", { enum: ["instrument", "sample-derived", "standard"] }) }, ["source"]),
    entries: () => [],
  }, (a) => {
    app.store.edit("histogram", (p) => {
      p.histogram.profile_source = a.source;
      if (a.source !== "standard") delete p.histogram.calibration;
    });
    return { profile_source: a.source };
  });

  define<{ recipe?: RecipeKind; standard?: number }>("run_fit", "gFit", `Run the Rietveld fit and wait for it. Needs a measured pattern and at least one phase. ${RECIPE_HELP}`, {
    args: obj({ recipe: str("Recipe; the chosen one when left out", { enum: [...RECIPES] }), standard: int("For irf: the phase that is the standard, from 0; the chosen one when left out", { minimum: 0 }) }),
    available: (a) => wideOnly() ?? fitReady(a),
    keywords: "fit refine rietveld 피팅 정련 실행",
  }, async (a) => {
    const start = project();
    const kind = a.recipe ?? app.recipe;
    const routine = ROUTINES.includes(kind);
    let input = start;
    let recipe = engine().recipes().find((r) => r.name === (routine ? kind : "hydrate_default"));
    if (kind === "flagged") {
      const f = flaggedRecipe(start, app.maxCycles);
      recipe = f.recipe;
      if (f.hold.length) input = { ...start, constraints: [...start.constraints, { kind: "hold", vars: f.hold, mults: f.hold.map(() => 1) }] };
    }
    if (!recipe) throw new Error(`the engine has no recipe ${kind}`);
    // A checked routine has its own order and its own number of cycles.
    if (!routine) recipe = { ...stagedRecipe(start, recipe), max_cycles: app.maxCycles };
    const switches = routineOptions(app, kind);
    if (Object.keys(switches).length) recipe = { ...recipe, options: { ...recipe.options, ...switches } };
    // The standard is fitted alone: a pattern of a standard holds no other phase.
    const standard = kind === "irf" ? phaseAt(start, a.standard ?? Math.min(app.standard, Math.max(start.phases.length - 1, 0))) : null;
    if (standard) {
      input = { ...start, phases: [standard], cages: [], constraints: [], refine: [] };
      recipe = { ...recipe, options: { ...recipe.options, calibration_date: new Date().toISOString().slice(0, 10) } };
      app.widths = null;
    }
    app.beforeFit = bare(start);
    app.shownPattern = null;
    app.series.shown = null;
    // Starting over puts another state here; what this fit still sends is then dropped.
    const run: FitRun = { recipe: kind, switches, options: recipe.options ?? null, max_cycles: routine ? null : app.maxCycles, standard: standard?.name ?? null, data_file: start.histogram.data.path ?? null, pose_search: app.poseApplied, started: new Date().toISOString(), finished: null };
    const state = (app.fit = { running: null, events: [], result: null, error: null, run } as typeof app.fit);
    let last: FitResult | null = null;
    const job = engine().fit(JSON.stringify(input), recipe, (e) => {
      if (app.fit !== state) return;
      if (e.kind === "curves") {
        last = e.result;
        showResult(e.result);
      } else {
        app.fit.events.push(e);
        if (app.fit.events.length > 2000) app.fit.events.splice(0, 500);
      }
      app.changed();
    });
    app.fit.running = job;
    app.bottom = "results";
    app.view = "plot";
    app.say("info", t("logFitStart", { name: t(RECIPE_NAME[kind]) }));
    let result: FitResult;
    try {
      result = await job.done;
    } catch (e) {
      if (app.fit !== state) return { cancelled: true, rwp: null };
      app.fit.running = null;
      if (!(e instanceof Cancelled)) {
        app.fit.error = errText(e);
        app.calculated = null;
        app.say("error", t("logFitFail", { err: errText(e) }));
        throw e;
      }
      // Stopped inside a stage: the values of the last finished stage are the result.
      if (!last) {
        app.calculated = null;
        app.say("warn", t("logFitStop"));
        return { cancelled: true, rwp: null };
      }
      result = { ...(last as FitResult), cancelled: true, converged: false };
    }
    if (app.fit !== state) return { cancelled: true, rwp: null };
    app.fit.running = null;
    let refined = structuredClone(result.project);
    if (standard) {
      // The profile goes to the project; its other phases stay as they were.
      const at = start.phases.indexOf(standard);
      refined = { ...structuredClone(start), histogram: refined.histogram, last_fit: at === 0 ? refined.last_fit : undefined };
      refined.phases[at] = result.project.phases[0];
      if (!result.cancelled) app.widths = engine().profileWidths(JSON.stringify(result.project), 60);
    }
    refined.histogram.data = start.histogram.data;
    // A routine's own rows (Σ scales = 1, tied guest Uiso, rows of atoms made isotropic) belong to its values.
    if (!routine) refined.constraints = start.constraints;
    refined.refine = kind === "flagged" || standard ? start.refine : tableNames(refined, refined.refine ?? []);
    if (project() !== start) app.say("warn", t("logFitEdited"));
    app.store.replace("fit", refined);
    run.finished = new Date().toISOString();
    app.fit.result = result;
    showResult(result);
    for (const name of [...app.sites.keys()]) keepSites(name);
    const checked = result.checked;
    const warnings = [...new Set([...result.warnings, ...result.occupancy.warnings, ...(checked?.warnings ?? [])])];
    for (const w of warnings) app.say("warn", w);
    for (const x of checked?.held ?? []) app.say("warn", t("logHeld", { stage: x.stage, reason: x.reason }));
    app.say("info", t(result.cancelled ? "logFitStopAt" : "logFitDone", { rwp: result.rwp.toFixed(3) }));
    if (checked) app.say(checked.status === "stable_candidate" ? "info" : "warn", t(checked.status === "stable_candidate" ? "stStable" : "stReview"));
    return {
      rwp: result.rwp, gof: result.gof, converged: result.converged, cancelled: result.cancelled, occupancy: result.occupancy, warnings,
      ...(result.weight_fractions.length > 1 && { weight_fractions: result.weight_fractions }),
      ...(checked && { status: checked.status, held: checked.held, notes: checked.notes, profile_source: checked.profile_source, unexplained: checked.unexplained, background: checked.background.diagnostics }),
      ...(standard && { instrument: project().histogram.instrument, calibration: project().histogram.calibration }),
    };
  });

  /** The flags of a recipe's last stage as names of the parameter table. */
  function tableNames(p: Project, names: string[]): string[] {
    const set = new Set(names);
    return parameters(p).filter((q) => set.has(q.name) || (q.group === "cell" && engineNames(q.name).some((n) => set.has(n)))).map((q) => q.name);
  }

  define("stop_fit", "gFit", "Stop the running fit; the values of the last finished stage stay.", { available: (a) => (a.fit.running ? null : "whyNoFit"), keywords: "stop cancel 멈추기 취소" }, () => {
    app.fit.running?.cancel();
    return { stopping: true };
  });

  /** The calculated pattern of the project as it is, without a fit. */
  function calculate(): Calculated {
    const p = project();
    const rows = engine().exportCsv(json()).trim().split("\n").slice(1).map((l) => l.split(",").map(Number));
    const ticks = p.phases.map((ph, k) => {
      try {
        const info = engine().parseStructure(engine().exportCif(json(), k));
        return { phase: ph.name, ticks: simulateInfo(info.handle, 1).ticks };
      } catch {
        return { phase: ph.name, ticks: [] };
      }
    });
    return { x: rows.map((r) => r[0]), calc: rows.map((r) => r[2]), bkg: rows.map((r) => r[3]), diff: rows.map((r) => r[4]), ticks, revision: app.store.revision };
  }

  async function recalculate() {
    if (!points(project()) || !project().phases.length) return;
    try {
      app.calculated = calculate();
    } catch (e) {
      app.say("warn", errText(e));
    }
    app.changed();
  }

  define("calculate", "gFit", "Calculate the pattern of the project as it is, without fitting.", { available: fitReady, keywords: "calculate simulate 계산" }, () => {
    app.shownPattern = null;
    app.series.shown = null;
    app.calculated = calculate();
    app.view = "plot";
    app.changed();
    const c = app.calculated;
    const y = points(project())!;
    return { points: c.x.length, rwp: weightedR(c, y) };
  });

  function weightedR(c: Calculated, p: { two_theta: number[]; intensity: number[]; sigma?: number[] | null }) {
    const [lo, hi] = project().histogram.limits;
    const keep = p.two_theta.flatMap((x, i) => (x >= lo && x <= hi ? [i] : []));
    if (keep.length !== c.x.length) return null;
    let top = 0;
    let all = 0;
    keep.forEach((i, k) => {
      const w = 1 / (p.sigma ? p.sigma[i] ** 2 : Math.max(p.intensity[i], 1));
      top += w * c.diff[k] ** 2;
      all += w * p.intensity[i] ** 2;
    });
    return 100 * Math.sqrt(top / all);
  }

  function simulateInfo(handle: number, scale: number): SimResult {
    const h = project().histogram;
    if (h.instrument.tof) {
      const x = points(project())?.two_theta;
      const lo = x ? Math.max(x[0], 1) : h.limits[0];
      const hi = x ? x[x.length - 1] : h.limits[1];
      return engine().simulateStructure(handle, { radiation: "tof", instprm: tofInstprm(h.instrument.tof), tof_min: lo, tof_max: hi, step: 0.0005, lattice_scale: scale });
    }
    const i = h.instrument;
    const n = (k: string) => i[k] as number;
    return engine().simulateStructure(handle, { ...simRequest(scale), radiation: i.type === "PNC" ? "neutron" : "xray", polariz: i.polariz, uvw: [n("U"), n("V"), n("W")], xy: [n("X"), n("Y")], shl: n("SH/L") });
  }

  /* ---------- Image ---------- */

  const controlSchema = obj({
    image: imageArg,
    center: list(num("mm"), "Beam centre x, y (mm)", { minItems: 2, maxItems: 2 }),
    distance: num("Sample to detector (mm)", { minimum: 1 }),
    tilt: num("Tilt (°)"),
    rotation: num("Tilt direction (°)"),
    wavelength: num("λ (Å)", { minimum: 0.01, maximum: 10 }),
    pixelSize: list(num("µm"), "Pixel size x, y (µm)", { minItems: 2, maxItems: 2 }),
    IOtth: list(num("°"), "2θ range (°)", { minItems: 2, maxItems: 2 }),
    outChannels: int("Points of the pattern", { minimum: 10, maximum: 20000 }),
    PolaVal: num("Polarization", { minimum: 0, maximum: 1 }),
  });
  define<Args & { image?: string }>("set_image_controls", "gImage", "Geometry of an image for its integration.", { args: controlSchema, available: hasImage, entries: () => [] }, (a) => {
    const { image: id, ...c } = a;
    const i = image(id);
    if (c.PolaVal !== undefined) c.PolaVal = [c.PolaVal, false];
    i.controls = { ...i.controls, ...c };
    i.result = null;
    app.changed();
    return { controls: i.controls };
  });

  define<{ image?: string; use?: boolean }>("integrate_image", "gImage", "Integrate an image to a pattern and, unless use is false, make it the measured pattern of the project.", {
    args: obj({ image: imageArg, use: bool("Make it the measured pattern") }),
    available: (a) => (!a.images.length ? "whyNoImage" : a.images.every(missing) ? "whyNoGeometry" : null),
    keywords: "integrate 2d image 적분 이미지",
  }, (a) => {
    const i = image(a.image);
    if (missing(i)) throw new Error(t("whyNoGeometry"));
    const r = engine().integrateImage(i.data, i.mask?.data, JSON.stringify(i.controls));
    const p = r.patterns[0];
    if (!p) throw new Error("the integration gave no pattern");
    i.result = r;
    app.say("info", t("logIntegrated", { name: i.name, n: r.two_theta.length }));
    if (a.use === false) {
      app.changed();
      return { points: r.two_theta.length, pixels: r.pixels_used };
    }
    const keep = p.sigma.flatMap((s, k) => (s > 0 ? [k] : []));
    const used = usePattern(i.name.replace(/\.tiff?$/i, ".xye"), { two_theta: keep.map((k) => r.two_theta[k]), intensity: keep.map((k) => p.intensity[k]), sigma: keep.map((k) => p.sigma[k]) }, false);
    const lam = i.controls.wavelength as number;
    app.store.edit("wavelength of the image", (q) => {
      const inst = q.histogram.instrument.tof ? (q.histogram.instrument = emptyProject().histogram.instrument) : q.histogram.instrument;
      inst.lam = lam;
      delete inst.lam2;
      delete inst.i2_i1;
    });
    return { ...used, pixels: r.pixels_used };
  });

  /* ---------- MD ---------- */

  const hasTraj = needs((a) => a.trajectories.some((x) => x.topology), "whyNoTraj");
  const mdFree = (a: App): Key | null => (a.mdRun ? "whyMdRunning" : null);
  const mdOptions = {
    phase: int("Phase whose guests are analysed; 0 when left out", { minimum: 0 }),
    trajectories: list(str("Trajectory id"), "Runs; all with a topology when left out", { minItems: 1, maxItems: 32 }),
    start: num("First time (ps)"),
    end: num("Last time (ps)"),
    stride: int("Every n-th frame", { minimum: 1 }),
  };
  type MdArgs = { phase?: number; trajectories?: string[]; start?: number; end?: number; stride?: number };

  function replicates(which?: string[]): Replicate[] {
    const used = app.trajectories.filter((x) => (which ? which.includes(x.id) : x.topology));
    if (!used.length) throw new Error(t("whyNoTraj"));
    return used.map((x) => {
      if (!x.topology) throw new Error(t("mdNoTopology", { name: x.file.name }));
      const gro = x.topology.name.toLowerCase().endsWith(".gro") ? undefined : [...app.shelf.values()].find((f) => f.name.toLowerCase().endsWith(".gro"));
      return { trajectory: x.file, topology: x.topology, align: gro };
    });
  }
  const frameOptions = (a: MdArgs) => ({ ...(a.start !== undefined && { start: a.start }), ...(a.end !== undefined && { end: a.end }), ...(a.stride !== undefined && { stride: a.stride }) });

  async function mdJob<T>(what: string, make: () => Parameters<Engine["trajectory"]>[0]): Promise<T> {
    const job = engine().trajectory(make(), (p) => {
      if (app.mdRun === run) run.progress = p;
      app.changed();
    });
    const run: NonNullable<typeof app.mdRun> = { job, what, progress: null };
    app.mdRun = run;
    app.bottom = "md";
    app.changed();
    try {
      const out = (await job.done) as T;
      // Started over meanwhile.
      if (app.mdRun !== run) throw new Cancelled();
      return out;
    } catch (e) {
      if (app.mdRun === run) app.say(e instanceof Cancelled ? "warn" : "error", `${what}: ${errText(e)}`);
      throw e;
    } finally {
      if (app.mdRun === run) app.mdRun = null;
      app.changed();
    }
  }

  define<MdArgs>("md_uiso", "gMd", "Displacement parameters of the guests of a phase from the loaded trajectories (method A).", {
    args: obj(mdOptions), available: (a) => hasTraj(a) ?? hasPhase(a) ?? mdFree(a), keywords: "uiso thermal md 열진동",
  }, async (a) => {
    const runs = replicates(a.trajectories);
    const r = await mdJob<{ table: UisoTable; replicates: unknown[]; cuts: string[] }>(t("mdUisoRun"), () => ({ kind: "uiso", project: json(), phase: a.phase ?? 0, options: frameOptions(a), replicates: runs }));
    app.uiso = { table: r.table, cuts: r.cuts, runs: r.replicates };
    for (const w of [...r.table.warnings, ...r.cuts]) app.say("warn", w);
    app.changed();
    return { rows: r.table.rows, frames: r.table.frames, warnings: r.table.warnings };
  });

  define<{ mode?: "hold" | "limit" | "start"; width?: number }>(
    "apply_md_uiso",
    "gMd",
    "Put the guest Uiso of the MD table into the project (undo takes it back). mode says how they enter the next fit. hold (the default) keeps them fixed: a powder pattern rarely tells a guest's Uiso from its cage occupancy, and with Uiso held the occupancy is refined against it. limit refines each Uiso inside a window of the MD value times (1 ± width), width 0.5 at first: use it to see how far the occupancy moves when Uiso is let go a little. start only sets the values and refines them freely, for data that determine them. Classical MD has no zero-point motion, so its Uiso are low at low temperature.",
    {
      args: obj({ mode: str("How the values enter the fit; hold at first", { enum: ["hold", "limit", "start"] }), width: num("Half-width of the window of mode limit, as a fraction of each value; 0.5 at first", { exclusiveMinimum: 0, maximum: 2 }) }),
      available: needs((a) => !!a.uiso, "whyNoUiso"),
      keywords: "apply fix hold limit start uiso md 고정 범위 시작값",
    },
    async (a) => {
      const before = project();
      const mode = a.mode ?? "hold";
      if (a.width !== undefined && mode !== "limit") throw new Error("width belongs to mode limit");
      const options = mode === "limit" ? { mode, width: { relative: a.width ?? 0.5 } } : { mode };
      const r = (await engine().trajectory({ kind: "apply", project: json(), table: app.uiso!.table, options }, () => {}).done) as { project: Project; applied: { phase: string; sites: string[]; followers: string[]; warnings: string[] } };
      if (project() !== before) throw new Cancelled();
      r.project.histogram.data = before.histogram.data;
      app.store.replace("Uiso from MD", r.project);
      // Only held values are "from MD" in the results file; the other modes leave them to the fit.
      app.uisoApplied = mode === "hold" ? { phase: r.applied.phase, sites: [...r.applied.sites, ...r.applied.followers] } : null;
      for (const w of r.applied.warnings) app.say("warn", w);
      app.say("info", t(mode === "hold" ? "logUisoApplied" : mode === "limit" ? "logUisoLimited" : "logUisoStarted", { sites: r.applied.sites.join(", "), width: String(Math.round((a.width ?? 0.5) * 100)) }));
      return { mode, ...r.applied };
    },
  );

  define<MdArgs>("md_average", "gMd", "Frame-averaged structure factors of the guests on the fixed host of a phase (method B).", {
    args: obj(mdOptions), available: (a) => hasTraj(a) ?? hasPhase(a) ?? mdFree(a), keywords: "structure factor average 구조 인자 평균",
  }, async (a) => {
    const runs = replicates(a.trajectories);
    const r = await mdJob<{ average: HostAverage; cuts: string[] }>(t("mdAverageRun"), () => ({ kind: "average", project: json(), phase: a.phase ?? 0, options: frameOptions(a), replicates: runs }));
    app.average = r.average;
    for (const w of [...r.average.warnings, ...r.cuts]) app.say("warn", w);
    app.changed();
    return { frames: r.average.factors.frames, rwp: r.average.pattern?.rwp ?? null, warnings: r.average.warnings };
  });

  define<MdArgs>("md_box_pattern", "gMd", "Frame-averaged pattern of the whole box of one trajectory, as an overlay.", {
    args: obj({ trajectories: mdOptions.trajectories, start: mdOptions.start, end: mdOptions.end, stride: mdOptions.stride }),
    available: (a) => hasTraj(a) ?? (isTof(a.store.project) ? "whyTof" : mdFree(a)), keywords: "box pattern average 상자 평균",
  }, async (a) => {
    const run = replicates(a.trajectories)[0];
    const r = simRequest(1);
    const request = { ...r, include_h: true, uiso: 0 };
    const out = await mdJob<{ average: SimResult & { frames: number } }>(t("mdBoxRun"), () => ({ kind: "average", phase: 0, options: { request, ...frameOptions(a) }, replicates: [run] }));
    app.boxPattern = { name: run.trajectory.name, sim: out.average, frames: out.average.frames };
    app.view = "plot";
    app.changed();
    return { frames: out.average.frames };
  });

  define<{ phase?: number; guests?: string[]; trajectories?: string[] }>("pose_from_md", "gMd", "The typical pose of the guest molecules of a phase in their cages, from the loaded trajectories: the medoid of each molecule's poses, with their spread (Å) and the share that lies within 0.5 Å of it. A guest without a preferred pose is said to rotate freely. apply_pose with from md uses a pose.", {
    args: obj({ phase: mdOptions.phase, guests: list(str("Guest"), "Guests; all of the phase when left out", { minItems: 1, maxItems: 16 }), trajectories: mdOptions.trajectories }),
    available: (a) => wideOnly() ?? hasTraj(a) ?? hasPhase(a) ?? mdFree(a),
    keywords: "pose md trajectory start position 자세 궤적 시작 위치",
  }, async (a) => {
    const runs = replicates(a.trajectories);
    const phase = phaseAt(project(), a.phase ?? 0).name;
    const r = await mdJob<{ poses: MdPose[]; cuts: string[] }>(t("mdPoseRun"), () => ({ kind: "pose", project: bare(project()), phase: a.phase ?? 0, guests: a.guests, replicates: runs }));
    app.mdPoses = { phase, poses: r.poses };
    for (const w of [...r.poses.flatMap((x) => (x.warning ? [`${x.guest} ${x.cage}: ${x.warning}`] : [])), ...r.cuts]) app.say("warn", w);
    app.bottom = "poses";
    app.changed();
    return { poses: r.poses.map((x) => ({ ...x, shift: shiftOf(x.pose) })) };
  });

  define("stop_md", "gMd", "Stop the running trajectory analysis.", { available: (a) => (a.mdRun ? null : "whyNoMdRun"), keywords: "stop cancel 멈추기" }, () => {
    app.mdRun?.job.cancel();
    return { stopping: true };
  });

  /* ---------- Export ---------- */

  const base = () => project().name.replace(/[^\w.-]+/g, "_") || "clavisxrd";
  const save = (data: BlobPart, type: string, name: string) => {
    host.download(new Blob([data], { type }), name);
    app.say("info", t("logSaved", { name }));
    return { file: name };
  };
  define("export_project", "gExport", "Save the project as clavisxrd.project/v1 JSON.", { keywords: "save project json 저장 프로젝트" }, () => {
    const file = save(app.store.toJson(), "application/json", `${base()}.clavisxrd.json`);
    app.store.markSaved();
    return file;
  });
  define("export_bundle", "gExport", "Save a bundle (.zip) with CIF, data, instrument file and a script that rebuilds the GSAS-II project.", { available: (a) => hasData(a) ?? hasPhase(a), keywords: "gsas bundle zip 번들" }, () =>
    save(engine().exportBundle(json()) as BlobPart, "application/zip", `${base()}_bundle.zip`),
  );
  define<{ phase?: number }>("export_cif", "gExport", "Save a phase as CIF.", {
    args: obj({ phase: phaseArg }), available: hasPhase, keywords: "cif save 저장",
    entries: (a) => a.store.project.phases.map((p, i) => ({ title: t("cmdExportCif", { name: p.name }), args: { phase: i } })),
  }, (a) => {
    const ph = phaseAt(project(), a.phase ?? 0);
    return save(engine().exportCif(json(), a.phase ?? 0), "chemical/x-cif", `${base()}_${ph.name.replace(/[^\w.-]+/g, "_")}.cif`);
  });
  define("export_instprm", "gExport", "Save the instrument values as a GSAS-II .instprm file. A sample-derived profile says in its first line that it is not a calibrated instrument profile.", { available: (a) => ready(a) ?? notTof(a), keywords: "instprm instrument profile 장비 프로파일 저장" }, () =>
    save(engine().exportInstprm(app.store.toJson()), "text/plain", `${base()}${project().histogram.profile_source === "sample-derived" ? "_sample-derived" : ""}.instprm`),
  );
  define("export_csv", "gExport", "Save observed, calculated, background and difference as CSV.", { available: (a) => hasData(a) ?? hasPhase(a), keywords: "csv save 저장" }, () => save(engine().exportCsv(json()), "text/csv", `${base()}_fit.csv`));
  define("export_reflections", "gExport", "Save the reflections of every phase as CSV: h, k, l, multiplicity, d, position, and observed and calculated |F|² of the model as it is now. The observed |F|² share overlapping intensity as the model does (Rietveld's partition), so they lean towards the model.", { available: (a) => hasData(a) ?? hasPhase(a), keywords: "reflections hkl structure factors bragg csv 반사 구조인자 저장" }, () => save(engine().exportReflections(json()), "text/csv", `${base()}_reflections.csv`));
  define("export_powder_cif", "gExport", "Save the refinement as one powder CIF (pdCIF) for deposition or a paper's supporting information: the measured, calculated and background pattern with Rp, Rwp, Rexp and GOF, and per phase the structure with its uncertainties, the weight fraction, the Bragg R factors and the reflections. Constant-wavelength patterns.", { available: (a) => hasData(a) ?? hasPhase(a), keywords: "powder cif pdcif deposit supporting information 분말 CIF 논문 저장" }, () => save(engine().exportPowderCif(json()), "chemical/x-cif", `${base()}_powder.cif`));
  define<{ format?: ResultFormat }>("export_results", "gExport", "Save the results of the last fit with their provenance as one file: csv (one row per value, in full precision), json (the report get_results takes its values from, with the rows of a series when one has run) or md (a table for reading, σ in brackets on the last digits). It holds Rwp, Rp, Rexp, χ² and GOF; per phase the cell with σ, the weight fraction and the hydration number; θ with σ per cage and guest; Uiso with σ per atom and its source (refined, tied, held, MD or unknown); the status of a checked routine and every held block with its gate code and message; and the provenance: program version, recipe, switches, limits, the seed of a pose search that was applied, wavelength, fit range, data file and times. A value the fit did not give is left empty.", {
    args: obj({ format: str("Format; csv when left out", { enum: [...RESULT_FORMATS] }) }),
    available: (a) => (a.fit.result ? null : "whyNoResult"),
    keywords: "results table report provenance occupancy uiso csv json markdown 결과 표 보고서 출처 저장",
    entries: () => RESULT_FORMATS.map((f) => ({ title: t("cmdExportResults", { name: f === "md" ? "Markdown" : f.toUpperCase() }), args: { format: f } })),
  }, (a) => {
    const format = a.format ?? "csv";
    const f = resultsFile(report(), format);
    return save(f.text, f.type, `${base()}_results.${format}`);
  });
  define<{ format?: string; width?: string; layout?: string; style?: string }>("export_figure", "gExport", "Save the plot as PNG (300 dpi), SVG or CSV.", {
    args: obj({ format: str("Format", { enum: ["png", "svg", "csv"] }), width: str("One or two columns", { enum: ["single", "double"] }), layout: str("Layout", { enum: ["overlay", "stack"] }), style: str("Style", { enum: ["journal", "theme"] }) }),
    available: () => (host.hasPlot() ? null : "exEmpty"),
    keywords: "figure png svg 그림 저장",
    entries: () => ["png", "svg", "csv"].map((f) => ({ title: t("cmdExportFigure", { name: f.toUpperCase() }), args: { format: f } })),
  }, async (a) => {
    const f = await host.figure(a.format ?? "png", a.width ?? "single", a.layout ?? "overlay", a.style ?? "journal");
    host.download(f.blob, f.name);
    app.say("info", t("logSaved", { name: f.name }));
    return { file: f.name };
  });

  /* ---------- Series, phase builder, sites ---------- */

  /** Fits of finished patterns kept for the plot. */
  const SERIES_KEPT = 200;
  const seriesIdle = (a: App): Key | null => (a.series.running ? "whySeriesRunning" : null);
  const forget = () => {
    const s = app.series;
    Object.assign(s, { rows: s.patterns.map(() => null), state: null, template: null, shown: null, error: null, stage: null, frame: null });
    s.results.clear();
    app.shownPattern = null;
  };
  const seriesRows = (rows: (SeriesRow | null)[]) =>
    rows.flatMap((r) => (r ? [{ index: r.index, name: r.name, time: r.time ?? null, status: r.status, rwp: r.rwp ?? null, gof: r.gof ?? null, held: r.held, message: r.message ?? null, fractions: r.fractions, theta: r.theta, cells: r.cells, profile_source: r.profile_source ?? null }] : []));

  define<{ files?: string[]; times?: number[]; clear?: boolean }>("series_add", "gSeries", "Add measured patterns (.xy, .xye, .dat, .txt, .csv) to the series, in the order they will be refined, and/or give every pattern of the series its time. Adding a pattern or a time forgets the rows of an earlier run.", {
    args: obj({
      files: list(str("Name of a file of list_files"), "Pattern files. Left out, the user chooses them.", { minItems: 1, maxItems: 5000 }),
      times: list(num("Time"), "One time per pattern, in the order of the series (any one unit)", { minItems: 1, maxItems: 5000 }),
      clear: bool("Forget the patterns and rows of the series first"),
    }),
    available: (a) => wideOnly() ?? ready(a) ?? seriesIdle(a),
    keywords: "series in situ patterns frames times 시리즈 인시츄 패턴 시간",
  }, async (a, ctx) => {
    if (a.clear) {
      app.series = { ...newSeries(), routine: app.series.routine, carry: app.series.carry, atOne: app.series.atOne, holdUiso: app.series.holdUiso, orientation: app.series.orientation, background: app.series.background, carryAborted: app.series.carryAborted };
      app.shownPattern = null;
    }
    const s = app.series;
    let files: File[] = [];
    if (a.files) {
      files = a.files.map((name) => {
        const f = app.shelf.get(name);
        if (!f) throw new Error(`no file ${name}; the files are ${[...app.shelf.keys()].join(", ") || "none yet"}`);
        return f;
      });
    } else if (!a.times && !a.clear) {
      if (ctx.source === "agent") throw new Error("name files of list_files; the user adds files by dropping them on the page");
      files = await host.pickMany(ACCEPT.load_data);
      for (const f of files) app.shelf.set(f.name, f);
    }
    const added: SeriesPattern[] = [];
    const skipped: { name: string; why: string }[] = [];
    for (const f of files) {
      if ([...s.patterns, ...added].some((p) => p.name === f.name)) {
        skipped.push({ name: f.name, why: `pattern ${f.name} is in the series already` });
        continue;
      }
      try {
        const d = engine().parseExperimental(await f.text());
        if (d.two_theta.length < 2) throw new Error("fewer than two points");
        added.push({ name: f.name, x: d.two_theta, y: d.intensity, ...(d.sigma && { sigma: d.sigma }) });
      } catch (e) {
        skipped.push({ name: f.name, why: t("readFail", { name: f.name, err: errText(e) }) });
      }
    }
    // The readable patterns are added and the others named; with nothing readable, or with times to match, it is an error.
    if (skipped.length && (!added.length || a.times)) throw new Error(skipped.map((k) => k.why).join("; "));
    if (a.times && a.times.length !== s.patterns.length + added.length) throw new Error(`${a.times.length} times for ${s.patterns.length + added.length} patterns: one time per pattern`);
    if (files.length) s.skipped = skipped.map((k) => k.why);
    for (const k of skipped) app.say("warn", t("logSeriesSkipped", { why: k.why }));
    s.patterns.push(...added);
    if (a.times) s.patterns.forEach((p, i) => (p.time = a.times![i]));
    if (added.length || a.times) forget();
    if (added.length) app.say("info", t("logSeriesAdded", { n: added.length, total: s.patterns.length }));
    app.bottom = "series";
    app.changed();
    return { patterns: s.patterns.map((p) => ({ name: p.name, time: p.time ?? null, points: p.x.length })), skipped: skipped.map((k) => k.name) };
  });

  define<{ routine?: "quantify" | "structure"; carry?: "template" | "previous"; restart?: boolean; carry_over_aborted?: boolean }>(
    "series_run",
    "gSeries",
    "Refine the patterns of the series one after another and wait: every pattern on the project as it is when the series starts (its phases, instrument, limits and fit range; the project's own pattern is not used), with the routine quantify or structure. carry template starts every pattern from that project; previous starts from the scales, cells, occupancies and Uiso of the last pattern in which no value was refused by a limit. A pattern that cannot be refined is recorded as failed and the series goes on. With the structure routine the series takes the switches of the single fit (set_refine_orientation, set_refine_background, set_full_cage_at_one, set_hold_guest_uiso) as they are when it starts. carry_over_aborted lets carry previous also start from a pattern in which a stage stopped without an accepted step, which changed no value (off at first). A stopped series goes on where it ended, with the project it began with, unless restart is set or the routine, carry, a switch or carry_over_aborted is another one. The project is not changed.",
    {
      args: obj({ routine: str("Routine; quantify at first", { enum: ["quantify", "structure"] }), carry: str("Where a pattern starts from; template at first", { enum: ["template", "previous"] }), restart: bool("Start with the first pattern again"), carry_over_aborted: bool("With carry previous: also start from a pattern in which a stage stopped without an accepted step; as in the last run when left out") }),
      available: (a) => wideOnly() ?? hasPhase(a) ?? jobFree(a) ?? (a.series.patterns.length ? null : "whyNoSeries"),
      keywords: "series run resume in situ 시리즈 실행 이어서",
    },
    async (a) => {
      const s = app.series;
      const [routine, carry] = [a.routine ?? s.routine, a.carry ?? s.carry];
      // The switches of the single fit, read once: a series runs the routine a single fit would.
      const options = routineOptions(app, routine);
      const [orientation, background, atOne, holdUiso] = [!!options.refine_orientation, !!options.refine_background, !!options.full_cage_at_one, !!options.hold_guest_uiso];
      const carryAborted = a.carry_over_aborted ?? s.carryAborted;
      if (a.restart || !s.state || !s.template || routine !== s.routine || carry !== s.carry || atOne !== s.atOne || holdUiso !== s.holdUiso || orientation !== s.orientation || background !== s.background || carryAborted !== s.carryAborted || s.rows.every(Boolean)) {
        forget();
        s.template = bare(project());
      }
      Object.assign(s, { routine, carry, atOne, holdUiso, orientation, background, carryAborted, error: null, stage: null, frame: null });
      const total = s.patterns.length;
      const job = engine().series(s.template!, s.patterns, { routine, carry, ...(Object.keys(options).length > 0 && { options }), ...(carryAborted && { carry_over_aborted: true }) }, s.state, (e) => {
        if (app.series !== s) return;
        if (e.kind === "fit") {
          s.frame = e.frame;
          if (e.event.kind === "stage") s.stage = e.event;
        } else {
          s.rows[e.row.index] = e.row;
          s.state = e.state;
          if (e.result) s.results.set(e.row.index, e.result);
          if (s.results.size > SERIES_KEPT) s.results.delete(s.results.keys().next().value!);
          if (e.row.status === "failed") app.say("warn", t("logSeriesFailed", { name: e.row.name, err: e.row.message ?? "" }));
        }
        app.changed();
      });
      s.running = job;
      app.bottom = "series";
      app.say("info", t("logSeriesStart", { n: total - s.rows.filter(Boolean).length, name: t(RECIPE_NAME[routine]) }));
      let out: SeriesResult | null = null;
      try {
        out = await job.done;
      } catch (e) {
        if (app.series !== s) return { cancelled: true };
        Object.assign(s, { running: null, frame: null, stage: null });
        if (!(e instanceof Cancelled)) {
          s.error = errText(e);
          app.say("error", t("logSeriesFail", { err: s.error }));
          throw e;
        }
        // Stopped inside a pattern: the rows that came with the finished ones are the result.
      }
      if (app.series !== s) return { cancelled: true };
      Object.assign(s, { running: null, frame: null, stage: null });
      if (out) {
        for (const r of out.rows) s.rows[r.index] = r;
        s.state = out.state;
      }
      const done = s.rows.filter(Boolean).length;
      app.say("info", t(done === total ? "logSeriesDone" : "logSeriesStop", { done, of: total }));
      app.changed();
      return { done, of: total, cancelled: done < total, rows: seriesRows(s.rows) };
    },
  );

  define("series_stop", "gSeries", "Stop the running series; the finished patterns keep their rows and series_run goes on after them.", { available: (a) => (a.series.running ? null : "whyNoSeriesRun"), keywords: "stop cancel series 멈추기 시리즈" }, () => {
    app.series.running?.cancel();
    return { stopping: true };
  });

  define("series_csv", "gExport", "Save the summary of the series as CSV: one row per finished pattern with its status, Rwp, GOF, held blocks, seconds, weight fractions, cage occupancies, cell lengths and where its peak widths came from.", {
    available: (a) => ready(a) ?? (a.series.state && a.series.template ? null : "whyNoSeriesRows"),
    keywords: "series csv save 시리즈 저장",
  }, () => {
    const s = app.series;
    return save(engine().seriesCsv(s.state!, s.template!, s.patterns), "text/csv", `${base()}_series.csv`);
  });

  define<{ index?: number; quantity?: string }>("series_show", "gSeries", "Show the fit of one finished pattern of the series in the plot (index from 0; -1 shows the project's own pattern again), or choose the quantity the series chart draws over time: rwp, gof, wfrac:<phase>, theta:<phase/cage/guest>, a:<phase>, b:<phase> or c:<phase>.", {
    args: obj({ index: int("Pattern, from 0; -1 for the project's own pattern", { minimum: -1 }), quantity: str("Quantity of the chart") }),
    available: (a) => (a.series.patterns.length ? null : "whyNoSeries"),
    entries: () => [],
  }, (a) => {
    const s = app.series;
    if (a.quantity !== undefined) {
      const known = quantities(s.rows).map((q) => q.key);
      if (!known.includes(a.quantity)) throw new Error(`no quantity ${a.quantity}; there are ${known.join(", ") || "none before a pattern is refined"}`);
      s.quantity = a.quantity;
    }
    if (a.index === -1) {
      s.shown = app.shownPattern = null;
      if (app.fit.result) showResult(app.fit.result);
      else app.calculated = null;
    } else if (a.index !== undefined) {
      const [pattern, result] = [s.patterns[a.index], s.results.get(a.index)];
      if (!pattern) throw new Error(`the series has ${s.patterns.length} patterns; there is no pattern ${a.index}`);
      if (!result) throw new Error(`pattern ${a.index} (${pattern.name}) has no fit to show: ${s.rows[a.index]?.message ?? "it is not refined yet, or its fit was not kept"}`);
      s.shown = a.index;
      app.shownPattern = { name: pattern.name, two_theta: pattern.x, intensity: pattern.y };
      showResult(result);
      app.view = "plot";
    }
    app.changed();
    return { shown: s.shown, quantity: s.quantity };
  });

  const BUILD_FRAMEWORKS = ["sI", "sII", "sH", "TBAB", "TBPB"];
  define<BuildRequest>(
    "build_phase",
    "gProject",
    () => `Add a hydrate phase built from a framework: sI, sII or sH with guests, or the semiclathrates TBAB and TBPB as they are. Each guest is a built-in molecule such as CH4, CO2 or THF, or one saved in the project (${guestsThere()}), in a cage (SC, MC, LC) with its cage occupancy theta; guests of one cage share it, their theta adding up to at most 1, and full says they fill it. Without a cell the framework's own is used; a cell keeps the framework's symmetry and lies within 0.8 to 1.25 times its own. hypothesis builds a mixed-guest model of R22 and N2 (SC_only, SC_LC, pure) in place of guests. The phase comes with its cage groups and constraints.`,
    {
      args: obj(
        {
          framework: str("Framework", { enum: BUILD_FRAMEWORKS }),
          name: str("Phase name; the framework's when left out", { minLength: 1, maxLength: 60 }),
          cell: list(num("Cell value"), "a, b, c (Å), α, β, γ (degrees)", { minItems: 1, maxItems: 6 }),
          guests: list(obj({ molecule: str("Molecule"), cage: str("Cage", { enum: ["SC", "MC", "LC"] }), theta: num("Cage occupancy, 0 to 1", { minimum: 0, maximum: 1 }), full: bool("The guests of this cage fill it") }, ["molecule", "cage", "theta"]), "Guests", { maxItems: 8 }),
          hypothesis: str("Mixed-guest model of R22 and N2, in place of guests", { enum: [...TEMPLATES] }),
        },
        ["framework"],
      ),
      available: (a) => wideOnly() ?? ready(a) ?? searchFree(a),
      entries: () => [],
      keywords: "build new phase hydrate builder 새 상 하이드레이트 만들기",
    },
    (a) => {
      const before = project();
      app.builderError = null;
      let next: Project;
      try {
        if (a.cell && a.cell.length !== 6) throw new Error(`cell: ${a.cell.length} values given; six are needed: a, b, c (Å), α, β, γ (degrees)`);
        // An unknown molecule is refused here, with the count of the library in place of the engine's list of every name.
        if (!a.hypothesis) for (const g of a.guests ?? []) molecule(g.molecule);
        next = engine().buildStructure(bare(before), a, before.molecules ?? []);
      } catch (e) {
        app.builderError = builderError(errText(e), a.guests);
        app.changed();
        throw e;
      }
      useModel(`build ${a.name ?? a.framework}`, before, next, false);
      const at = project().phases.length - 1;
      const ph = project().phases[at];
      app.selected = `phase:${at}`;
      app.say("info", t("logBuilt", { phase: ph.name, n: ph.atoms.length }));
      const contacts = warnContact(ph.name, (a.guests ?? []).map((g) => ({ guest: g.molecule, cage: g.cage })));
      return { phase: at, name: ph.name, atoms: ph.atoms.length, cell: ph.cell, guests: guestRows(project(), ph), ...(contacts.length && { warnings: contacts }) };
    },
  );

  /** The site table of a phase, compared with the model before the last fit when that has the phase. */
  function sitesOf(name: string): SiteReport {
    const now = bare(project());
    const had = app.beforeFit && (JSON.parse(app.beforeFit) as Project).phases.some((ph) => ph.name === name);
    return engine().siteReport(now, name, had ? app.beforeFit! : undefined);
  }
  /** Keep the table of a phase with the project as it is; a phase that is gone loses its table. */
  function keepSites(name: string): SiteReport | null {
    if (!project().phases.some((ph) => ph.name === name)) {
      app.sites.delete(name);
      return null;
    }
    const report = sitesOf(name);
    app.sites.set(name, { revision: app.store.revision, report });
    return report;
  }
  define<{ phase?: number }>("site_report", "gProject", "Where the atoms of a phase sit: the number of sites per cell at each atom's position and the number the project stores, the Wyckoff letter, the site symmetry and, for an atom of a guest, the nearest cage centre and its distance; with the cause as a sentence when a count is not the expected one. After a fit, changes lists the atoms whose site is another one than before it.", {
    args: obj({ phase: phaseArg }),
    available: hasPhase,
    keywords: "sites wyckoff multiplicity symmetry 자리 다중도 대칭",
  }, (a) => {
    const ph = phaseAt(project(), a.phase ?? 0);
    const report = keepSites(ph.name)!;
    app.changed();
    return { phase: ph.name, ...report };
  });

  /* ---------- View and settings ---------- */

  define<{ view?: View; side?: Side; bottom?: Bottom; ribbon?: Ribbon; ribbonOpen?: boolean; select?: string; fold?: string; filter?: string; plot?: PlotMode }>("show_view", "gView", "Switch the centre view, the side panel, the bottom panel, the ribbon tab (and whether its commands show), the selected item of the tree, or what the plot shows (fit: the fit curves; background: the pattern, the first and the final background and their difference).", {
    args: obj({ plot: str("Plot curves", { enum: [...PLOT_MODES] }), view: str("Centre", { enum: [...VIEWS] }), side: str("Side panel", { enum: [...SIDES] }), bottom: str("Bottom panel", { enum: [...BOTTOMS] }), ribbon: str("Ribbon tab", { enum: [...RIBBONS] }), ribbonOpen: bool("Show the commands of the ribbon tab (default true); false shows the tabs only"), select: str("Tree item: project, histogram, phase:N, builder (the form of build_phase), molecule (the molecule builder), a reference id, cif:N, md, image:N, traj:N, results"), fold: str("Tree group to fold or unfold"), filter: str("Text that the parameter table shows only") }),
    keywords: "view panel 보기 패널",
    entries: () => [
      ...VIEWS.map((v) => ({ title: t("cmdShow", { name: t(`view_${v}`) }), args: { view: v } })),
      ...SIDES.map((v) => ({ title: t("cmdShow", { name: t(`side_${v}`) }), args: { side: v } })),
      ...BOTTOMS.map((v) => ({ title: t("cmdShow", { name: t(`bottom_${v}`) }), args: { bottom: v } })),
    ],
  }, (a) => {
    if (a.view) app.view = a.view;
    if (a.plot) app.plotMode = a.plot;
    if (a.side) app.side = a.side;
    if (a.bottom) app.bottom = a.bottom;
    if (a.ribbon) app.ribbon = a.ribbon;
    if (a.ribbon || a.ribbonOpen !== undefined) app.ribbonOpen = a.ribbonOpen ?? true;
    if (a.filter !== undefined) app.filter = a.filter;
    if (a.fold && !app.folded.delete(a.fold)) app.folded.add(a.fold);
    if (a.select) {
      app.selected = a.select;
      if (!a.side) app.side = "inspect";
      if (!a.view && a.select.startsWith("image:")) app.view = "image";
      if (!a.view && (a.select.startsWith("phase:") || a.select.startsWith("cif:")) && app.view === "image") app.view = "structure";
      if (a.select === "results") app.bottom = "results";
    }
    app.changed();
    return { view: app.view, side: app.side, bottom: app.bottom, ribbon: app.ribbon, ribbonOpen: app.ribbonOpen, selected: app.selected };
  });

  define<{ axis: "tth" | "q" | "d" }>("set_axis", "gView", "x axis of the plot: 2θ (or TOF), Q or d.", {
    args: obj({ axis: str("Axis", { enum: ["tth", "q", "d"] }) }, ["axis"]),
    keywords: "axis 축",
    entries: (a) => (["tth", "q", "d"] as const).map((x) => ({ title: t("cmdAxis", { name: x === "tth" ? (isTof(a.store.project) ? "TOF" : "2θ") : x === "q" ? "Q" : "d" }), hint: a.axis === x ? t("current") : undefined, args: { axis: x } })),
  }, (a) => {
    app.axis = a.axis;
    app.changed();
    return { axis: a.axis };
  });

  define("reset_zoom", "gView", "Show the whole range of the plot.", { keywords: "zoom 확대" }, () => {
    app.zoomReset++;
    app.changed();
    return {};
  });

  const scaleName = { linear: "plScaleLinear", sqrt: "plScaleSqrt", log: "plScaleLog" } as const;
  define<{ scale: PlotScale }>("set_plot_scale", "gView", "Intensity axis of the plot: linear, square root (sqrt) or logarithmic (log).", {
    args: obj({ scale: str("Axis", { enum: [...PLOT_SCALES] }) }, ["scale"]),
    keywords: "intensity scale log sqrt 세기 축 로그 제곱근",
    entries: (a) => PLOT_SCALES.map((x) => ({ title: t("cmdScale", { name: t(scaleName[x]) }), hint: a.plotScale === x ? t("current") : undefined, args: { scale: x } })),
  }, (a) => {
    app.plotScale = a.scale;
    app.changed();
    return { scale: a.scale };
  });
  const diffName = { plain: "plDiffPlain", weighted: "plWeighted" } as const;
  define<{ diff: PlotDiff }>("set_plot_diff", "gView", "The difference curve of the plot: plain (obs − calc) or weighted ((obs − calc) / σ).", {
    args: obj({ diff: str("Difference", { enum: [...PLOT_DIFFS] }) }, ["diff"]),
    keywords: "difference residual weighted sigma 차이 잔차",
    entries: (a) => PLOT_DIFFS.map((x) => ({ title: t("cmdDiff", { name: t(diffName[x]) }), hint: a.plotDiff === x ? t("current") : undefined, args: { diff: x } })),
  }, (a) => {
    app.plotDiff = a.diff;
    app.changed();
    return { diff: a.diff };
  });
  define("toggle_cumulative_chi2", "gView", "Show or hide the cumulative χ² over the pattern, as a share of the whole on a right axis.", { keywords: "cumulative chi 누적" }, () => {
    app.cumulative = !app.cumulative;
    app.changed();
    return { cumulative: app.cumulative };
  });
  const presetName = { brand: "presetBrand", gsas: "presetGsas", fullprof: "presetFullprof" } as const;
  define<{ preset: Preset }>("set_plot_preset", "gView", "Colours and markers of the plot: brand (the page's own), gsas (blue crosses, green line, red background, cyan difference) or fullprof (red points, black line, blue difference, green ticks).", {
    args: obj({ preset: str("Preset", { enum: [...PRESETS] }) }, ["preset"]),
    keywords: "colour color preset gsas fullprof 색",
    entries: (a) => PRESETS.map((x) => ({ title: t("cmdPlotPreset", { name: t(presetName[x]) }), hint: a.settings.preset === x ? t("current") : undefined, args: { preset: x } })),
  }, (a) => {
    host.applySettings({ preset: a.preset });
    return { preset: a.preset };
  });
  const fitted = (a: App): Key | null => (a.fit.result ? null : "whyNoResult");
  define("show_covariance", "gView", "Open the correlation matrix of the last fit: the covariance of the values of its last stage, scaled by their σ. Returns the names and the strongest pairs.", { available: fitted, keywords: "covariance correlation matrix 공분산 상관" }, () => {
    const c = app.fit.result!.correlation;
    app.bottom = "covariance";
    app.changed();
    return { values: c.names.length, of: c.total, names: c.names, strongest: strongest(c, 0.5, 20) };
  });
  define("export_covariance", "gExport", "Save the correlation matrix of the last fit as CSV, with the value and σ of every row.", { available: fitted, keywords: "covariance correlation csv 공분산 상관 저장" }, () =>
    save(correlationCsv(app.fit.result!.correlation), "text/csv", `${base()}_correlation.csv`),
  );
  define("reset_layout", "gSettings", "Put the panel sizes and the chosen tabs back to their defaults.", { keywords: "layout panel reset 배치 패널 초기화" }, () => {
    host.resetLayout();
    app.view = "plot";
    app.side = "inspect";
    app.bottom = "results";
    app.ribbon = "file";
    app.ribbonOpen = true;
    app.changed();
    return {};
  });

  define("undo", "gProject", "Take back the last change of the project.", { available: (a) => (a.store.canUndo ? null : "whyNoUndo"), keywords: "undo 되돌리기" }, () => {
    const undone = app.store.undo();
    if (undone === POSE_STEP) app.poseApplied = null;
    return { undone };
  });
  define("redo", "gProject", "Bring back the change undone last.", { available: (a) => (a.store.canRedo ? null : "whyNoUndo"), keywords: "redo 다시" }, () => ({ redone: app.store.redo() }));

  const VALUES: Record<string, (string | boolean)[]> = { theme: ["system", "dark", "light"], lang: ["en", "ko"], motion: ["auto", "on", "off"], ticks: [true, false], scene: [true, false], lens: [true, false], toured: [true, false] };
  define<{ key: string; value: string }>("set_setting", "gSettings", "Change a display setting: theme (system, dark, light), lang (en, ko), motion (auto, on, off), ticks, scene, lens or toured (true, false).", {
    args: obj({ key: str("Setting", { enum: Object.keys(VALUES) }), value: str("Value") }, ["key", "value"]),
    keywords: "theme language motion setting 테마 언어 움직임 설정",
    entries: (a) => {
      const cur = (k: keyof Settings, v: string): Pick<Entry, "hint"> => ({ hint: String(a.settings[k]) === v ? t("current") : undefined });
      const themes = [["system", "themeAuto"], ["dark", "themeNight"], ["light", "themeDay"]] as const;
      const motions = [["auto", "motionAuto"], ["on", "motionOn"], ["off", "motionOff"]] as const;
      return [
        ...themes.map(([v, k]) => ({ title: t("cmdTheme", { name: t(k) }), ...cur("theme", v), args: { key: "theme", value: v } })),
        { title: t("cmdLang", { name: "한국어" }), ...cur("lang", "ko"), args: { key: "lang", value: "ko" } },
        { title: t("cmdLang", { name: "English" }), ...cur("lang", "en"), args: { key: "lang", value: "en" } },
        ...motions.map(([v, k]) => ({ title: t("cmdMotion", { name: t(k) }), ...cur("motion", v), args: { key: "motion", value: v } })),
        ...(["ticks", "scene", "lens"] as const).map((k) => ({ title: t(k), hint: t(a.settings[k] ? "on" : "off"), args: { key: k, value: String(!a.settings[k]) } })),
      ];
    },
  }, (a) => {
    const value = VALUES[a.key].find((v) => String(v) === a.value);
    if (value === undefined) throw new Error(`${a.key} takes ${VALUES[a.key].join(", ")}`);
    host.applySettings({ [a.key]: value } as Partial<Settings>);
    return { [a.key]: value };
  });
  define("reset_settings", "gSettings", "Put the display settings back to their defaults.", { destructive: true, keywords: "reset 초기화" }, () => {
    host.resetSettings();
    return {};
  });
  /* ---------- Agent link ---------- */

  define<{ code: string; port?: number }>("link_pair", "gAgent", "Link the agent CLI that gave this code.", { noAgent: true, entries: () => [], keywords: "agent mcp claude codex link pair 에이전트 연결", args: obj({ code: str("Code", { minLength: 1, maxLength: 40 }), port: int("Port", { minimum: 1, maximum: 65535 }) }, ["code"]) }, async (a) => {
    await app.link.pair(a.code, a.port ?? DEFAULT_PORT, reg);
    return { linked: true };
  });
  define("link_unlink", "gAgent", "Unlink the agent; the bridge forgets this page.", { noAgent: true, available: (a) => (a.link.status === "off" ? "whyNoLink" : null), keywords: "agent mcp disconnect unlink 에이전트 연결 끊기" }, () => app.link.unlink());
  define<{ text: string }>("copy_text", "gAgent", "Copy a setup line.", { noAgent: true, entries: () => [], args: obj({ text: str("Text", { maxLength: 4000 }) }, ["text"]) }, async (a) => {
    await navigator.clipboard.writeText(a.text);
    app.say("info", t("lkCopied"));
    return {};
  });

  define<{ cli: AgentCli }>("link_cli", "gAgent", "Choose the agent CLI the Agent link tab explains.", { noAgent: true, entries: () => [], args: obj({ cli: str("Agent CLI", { enum: [...AGENT_CLIS] }) }, ["cli"]) }, (a) => {
    app.agentCli = a.cli;
    app.changed();
    return {};
  });
  define<{ step?: number }>("connect_guide", "gAgent", "Open the guide to connecting an agent, at a step.", { noAgent: true, keywords: "agent mcp guide connect claude codex antigravity agy opencode 에이전트 연결 안내", args: obj({ step: int("Step", { minimum: 0, maximum: 4 }) }) }, (a) => {
    app.connectStep = a.step ?? 0;
    app.changed();
    return {};
  });

  define("start_tour", "gHelp", "Start the guided tour of the page.", { keywords: "tutorial guide help 둘러보기 도움말", noAgent: true }, () => {
    host.startTour();
    return {};
  });

  define("clear", "gProject", "Start over: forget the project, its history, the overlays, images, trajectories and results.", { destructive: true, keywords: "clear new reset 새로 비우기 지우기" }, () => {
    app.fit.running?.cancel();
    app.mdRun?.job.cancel();
    app.mdRun = null;
    app.shelf.clear();
    app.cifs = [];
    app.md = app.mdSim = app.calculated = app.uiso = app.average = app.boxPattern = app.baseline = app.poseApplied = app.uisoApplied = null;
    app.mdError = null;
    app.images = [];
    app.trajectories = [];
    app.fit = { running: null, events: [], result: null, error: null };
    app.series.running?.cancel();
    app.series = newSeries();
    app.shownPattern = app.widths = app.beforeFit = app.builderError = null;
    app.sites.clear();
    app.search.result = null;
    app.mdPoses = null;
    for (const r of app.refs) {
      r.on = false;
      r.scale = 1;
    }
    app.axis = "tth";
    app.selected = "project";
    app.view = "plot";
    app.store.reset();
    app.say("info", t("logCleared"));
    return {};
  });

  /* ---------- Overlay patterns, for the views ---------- */

  const cache = new Map<string, SimResult | null>();
  let wanted = "";
  let have = "";
  /** The pattern of an overlay at the project's instrument, or null; cached, so drawing again costs nothing. */
  const pattern = (id: string): SimResult | null => {
    const ref = app.refs.find((r) => r.id === id);
    const cif = app.cifs.find((c) => c.id === id);
    const h = project().histogram;
    if (ref && (h.instrument.tof || h.instrument.type === "PNC")) return null;
    const scale = (ref ?? cif)?.scale ?? 1;
    const key = JSON.stringify([id, scale, h.instrument, rangeFor(points(project())?.two_theta ?? null), h.instrument.tof ? h.limits : 0]);
    let sim = cache.get(key);
    if (sim === undefined) {
      try {
        sim = ref ? engine().simulateReference(id, simRequest(scale)) : cif ? simulateCif(cif, scale) : null;
      } catch (e) {
        app.say("error", `${ref?.label ?? cif?.name}: ${errText(e)}`);
        sim = null;
      }
      if (cache.size > 64) cache.clear();
      cache.set(key, sim);
    }
    return sim;
  };

  /** The engine keeps the last 16 structures; one that left is read again. */
  function simulateCif(cif: CifOverlay, scale: number): SimResult {
    try {
      return simulateInfo(cif.info.handle, scale);
    } catch {
      cif.info = engine().parseStructure(cif.text);
      return simulateInfo(cif.info.handle, scale);
    }
  }

  /** Ask for the pattern of the .gro overlay; only the newest request runs next. */
  const requestMd = () => {
    const md = app.md;
    if (!md || !md.on || isTof(project())) return;
    const r = simRequest(md.scale);
    const req = { ...buildMdRequest("cuka1", 0, { min: r.two_theta_min, max: r.two_theta_max, step: r.step }, md.scale, 0, md.includeH, md.uiso), ...r };
    const key = JSON.stringify([md.load, md.frame, req]);
    if (key === wanted) return;
    wanted = key;
    if (app.mdBusy) return;
    app.mdBusy = true;
    void (async () => {
      while (have !== wanted) {
        const now = wanted;
        const [load, frame, body] = JSON.parse(now) as [number, number, typeof req];
        try {
          const sim = await engine().simulateMd(frame, body);
          if (app.md?.load === load) {
            app.mdSim = sim;
            app.mdError = null;
          }
        } catch (e) {
          if (app.md?.load === load) {
            app.mdSim = null;
            app.mdError = errText(e);
          }
        }
        have = now;
      }
      app.mdBusy = false;
      app.changed();
    })();
  };

  let peaks: { two_theta: number; i: number }[] | null = null;
  /** The sI methane peaks that the empty plot's animation draws. */
  const scenePeaks = () => {
    if (!peaks) {
      const { ticks } = engine().simulateReference("sI-CH4", { wavelengths: [[CU_KA1, 1]], two_theta_min: 5, two_theta_max: 60, step: 0.02, lattice_scale: 1, zero_shift: 0 });
      const top = Math.max(...ticks.map((k) => k.i));
      peaks = ticks.filter((k) => k.i >= 0.01 * top).map((k) => ({ two_theta: k.two_theta, i: k.i }));
    }
    return peaks;
  };

  return { reg, pattern, requestMd, scenePeaks };
}

/** Reference overlays of an engine, all off. */
export function referenceOverlays(engine: Engine): App["refs"] {
  return engine.references().map((info, i) => ({
    id: info.id,
    label: info.label,
    cell: info.cell,
    on: false,
    scale: 1,
    color: COLORS[i % COLORS.length],
    dash: DASHES[(i + Math.floor(i / COLORS.length)) % DASHES.length],
  }));
}

/** Palette lines of the commands that can run now. */
export function paletteEntries(reg: Registry<App>, app: App) {
  return reg.list().flatMap((c) => {
    if (c.available(app)) return [];
    const lines: Entry[] = c.entries ? c.entries(app) : [{ title: t(c.title), args: {} }];
    return lines.map((e, i) => ({ id: `${c.id}-${i}`, command: c.id, args: e.args, group: t(c.group), title: e.title, hint: e.hint, keywords: `${c.keywords ?? ""} ${t(c.title)} ${getLang()}` }));
  });
}
