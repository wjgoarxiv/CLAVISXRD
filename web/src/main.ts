// SPDX-License-Identifier: Apache-2.0
// The page around the app: draws the views, hands files and dialogs to the commands.
import "uplot/dist/uPlot.min.css";
import "./brand/css/tokens.css";
import "./brand/css/components.css";
import "./brand/css/fonts.css";
import "./brand/css/terminal.css";
import "./brand/css/scene.css";
import "./style.css";
import { App, BOTTOMS, RIBBONS, SIDES, VIEWS } from "./app";
import { initTerminalcore } from "./brand/js/kinetic.js";
import { createCommands, paletteEntries, referenceOverlays, type Host } from "./commands/core";
import type { Args, Source } from "./commands/registry";
import { loadEngine } from "./engine-wasm";
import { download, figureCsv, figureSvg, svgToPng, type FigOpts } from "./figure";
import { applyStatic, setLang, t, type Key } from "./i18n";
import { initPalette } from "./palette";
import { points } from "./project";
import { fetchSample, SAMPLES } from "./samples";
import { startScene } from "./scene";
import { ribbonBody, ribbonTabs } from "./ribbon";
import { deskTabs, layoutToStore, loadLayout, saveLayout, SIZES, type Layout } from "./prefs";
import { defaults as defaultSettings, load as loadSettings, motionReduced, onSystemMotion, save as saveSettings } from "./settings";
import { startTour, type Step } from "./tour";
import { TOUR_PHASE, tourActions } from "./tour-actions";
import { moveWithKeys, splitter } from "./ui/keys";
import { plotKeyCommand } from "./ui/plot-keys";
import { delegate, h, render, type VNode } from "./ui/vdom";
import { guideView } from "./views/guide";
import { linkView } from "./views/link";
import { btn, icon, segmented, tabs, whyLine, withIcon, type Ctx } from "./views/common";
import { AGENT_CONFIRM_MS } from "./link";
import { imageView, logView, mdView, posesView, structureView } from "./views/data";
import { covarianceView, fitView, paramsView, resultsView } from "./views/fit";
import { inspectView, settingsView } from "./views/inspect";
import { cssVar, Plot, plotModel } from "./views/plot";
import { seriesView } from "./views/series";
import { treeView } from "./views/tree";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const errText = (e: unknown) => String((e as Error)?.message ?? e);
const phone = matchMedia("(max-width: 767px)");

const app = new App(loadSettings());
const reduced = () => motionReduced(app.settings);

/* ---------- Layout: panel sizes and tabs, kept between visits ---------- */

const SIZE_VARS = { tree: "--w-tree", side: "--w-side", bottom: "--h-bottom" } as const;
const stored: Layout = loadLayout({ view: VIEWS, sideTab: SIDES, bottomTab: BOTTOMS, ribbon: RIBBONS });
// A project is not kept between visits, so only the views that need none come back.
if (stored.view === "plot" || stored.view === "settings") app.view = stored.view;
if (stored.sideTab) app.side = stored.sideTab as typeof app.side;
if (stored.bottomTab) app.bottom = stored.bottomTab as typeof app.bottom;
if (stored.ribbon) app.ribbon = stored.ribbon as typeof app.ribbon;
if (stored.ribbonOpen !== undefined) app.ribbonOpen = stored.ribbonOpen;
/** Sizes someone set by hand; the others stay the stylesheet's. */
const sized: Layout = { tree: stored.tree, side: stored.side, bottom: stored.bottom };
let keptLayout = "";
/** Each splitter's way to read its size again after the sizes went back to the stylesheet's. */
const splitterSync: (() => void)[] = [];
/** The side and bottom tabs the desk had when the phone layout began. */
let deskKept: { side: typeof app.side; bottom: typeof app.bottom } | null = null;
function keepLayout() {
  // The phone layout has one side tab and no splitters; it is not what a desk visit should restore.
  const now = layoutToStore(phone.matches, { ...sized, view: app.view, sideTab: app.side, bottomTab: app.bottom, ribbon: app.ribbon, ribbonOpen: app.ribbonOpen });
  if (!now) return;
  const text = JSON.stringify(now);
  if (text === keptLayout) return;
  keptLayout = text;
  saveLayout(now);
}

const host: Host = {
  pick: (accept) => {
    const input = $<HTMLInputElement>("picker");
    input.accept = accept;
    input.multiple = false;
    input.value = "";
    return new Promise((resolve) => {
      input.onchange = () => resolve(input.files?.[0] ?? null);
      input.oncancel = () => resolve(null);
      input.click();
    });
  },
  pickMany: (accept) => {
    const input = $<HTMLInputElement>("picker");
    input.accept = accept;
    input.multiple = true;
    input.value = "";
    return new Promise((resolve) => {
      input.onchange = () => resolve([...(input.files ?? [])]);
      input.oncancel = () => resolve([]);
      input.click();
    });
  },
  download,
  sample: fetchSample,
  applySettings: (patch) => {
    app.settings = { ...app.settings, ...patch };
    saveSettings(app.settings);
    applySettings();
  },
  resetSettings: () => host.applySettings({ ...defaultSettings(), theme: "system", toured: app.settings.toured }),
  resetLayout: () => {
    const space = $("workspace");
    for (const k of ["tree", "side", "bottom"] as const) {
      delete sized[k];
      space.style.removeProperty(SIZE_VARS[k]);
    }
    keptLayout = "";
    saveLayout(null);
    for (const sync of splitterSync) sync();
  },
  startTour: () => runTour(),
  figure: async (format, width, layout, style) => {
    const d = plot.figure();
    if (!d) throw new Error(t("exEmpty"));
    const name = `${app.store.project.name.replace(/[^\w.-]+/g, "_")}_pxrd.${format}`;
    if (format === "csv") return { blob: new Blob([figureCsv(d)], { type: "text/csv" }), name };
    const fig = figureSvg(d, { width, layout, style } as FigOpts, figureTheme());
    const blob = format === "svg" ? new Blob([fig.svg], { type: "image/svg+xml" }) : await svgToPng(fig.svg, fig.widthPt, fig.heightPt, 300);
    return { blob, name };
  },
  hasPlot: () => !plot.empty,
  reducedScreen: () => phone.matches,
};

const { reg, pattern, requestMd, scenePeaks } = createCommands(app, host);
const plot = new Plot($("plot"));
const ctx: Ctx = { app, reg };

/* ---------- Running commands ---------- */

async function run(id: string, args: Args = {}, source: Source = "ui"): Promise<boolean> {
  return (await reg.run(id, args, source)).ok;
}

reg.confirm = (command, args, source) => {
  const dialog = $<HTMLDialogElement>("confirm");
  if (dialog.open) return Promise.resolve(false);
  $("confirm-title").textContent = t("confirmTitle");
  $("confirm-what").textContent = t(command.title);
  // Red only for a command that deletes something; allowing a file is an ordinary yes.
  $("confirm-yes").className = `ui-btn ${command.destructive ? "ui-btn--danger" : "ui-btn--primary"}`;
  const vars: Record<string, string> = command.id === "add_file" ? { path: String(args.path), size: (Number(args.size) / 1e6).toFixed(1) } : {};
  $("confirm-text").textContent = t(`confirm_${command.id}` as Key, vars) + (source === "agent" ? ` ${t("confirmAgent")}` : "");
  dialog.returnValue = "";
  dialog.showModal();
  // An agent's question closes unanswered before the bridge gives up on the call.
  const late = source === "agent" ? setTimeout(() => dialog.open && dialog.close(""), AGENT_CONFIRM_MS) : undefined;
  return new Promise((resolve) => dialog.addEventListener("close", () => (clearTimeout(late), resolve(dialog.returnValue === "yes")), { once: true }));
};

reg.onCall = ({ id, args, source, result }) => {
  if (source === "agent") app.say(result.ok ? "info" : "warn", `agent: ${id} ${JSON.stringify(args).slice(0, 200)} → ${result.ok ? "ok" : result.error.message}`);
  if (source === "agent" || result.ok || result.error.code === "declined") {
    // Looking around, as finding or choosing a guest in a list, leaves a refusal on the page standing.
    if (result.ok && source !== "agent" && !["show_view", "guest_filter", "guest_pick"].includes(id)) showError(null);
    return;
  }
  app.say("error", result.error.message);
  showError(result.error.message);
};

function showError(msg: string | null) {
  $("status").hidden = msg === null;
  $("status-text").textContent = msg ?? "";
}

/* ---------- Files ---------- */

/** What comes first when several files arrive together: images before their masks, trajectories before their topologies. */
const ORDER = ["instprm", "prm", "gpx", "json", "xy", "xye", "dat", "txt", "csv", "cif", "tif", "tiff", "imctrl", "bmp", "trr", "xtc", "tpr", "gro", "pdb", "mol", "sdf", "xyz"];

async function openFiles(files: Iterable<File>) {
  const ext = (f: File) => ORDER.indexOf(f.name.split(".").pop()?.toLowerCase() ?? "");
  for (const f of [...files].sort((a, b) => ext(a) - ext(b))) {
    app.shelf.set(f.name, f);
    await run("open_file", { file: f.name });
  }
}

function wireFiles() {
  const input = $<HTMLInputElement>("files");
  input.addEventListener("change", () => {
    void openFiles([...(input.files ?? [])]).then(() => (input.value = ""));
  });
  let depth = 0;
  const mark = (d: number) => {
    depth = Math.max(0, d);
    document.documentElement.classList.toggle("xrd-dragging", depth > 0);
  };
  const has = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
  document.addEventListener("dragenter", (e) => has(e) && mark(depth + 1));
  document.addEventListener("dragleave", (e) => has(e) && mark(depth - 1));
  document.addEventListener("dragover", (e) => has(e) && e.preventDefault());
  document.addEventListener("drop", (e) => {
    if (!has(e)) return;
    e.preventDefault();
    mark(0);
    void openFiles([...(e.dataTransfer?.files ?? [])]);
  });
}

/* ---------- Drawing ---------- */

function toolbar(): VNode[] {
  const running = !!app.fit.running;
  const series = !!app.series.running;
  // The phone has no fit; what it says instead is in the notice of the page.
  const runWhy = running || series || phone.matches ? null : ctx.reg.available("run_fit");
  return [
    // Undo and Redo are known by their arrows; the name is the title and the accessible name.
    btn(ctx, "undo", {}, icon("undo-2"), "ui-btn--quiet xrd-icon-btn", { "aria-label": t("undoBtn"), ...(ctx.reg.available("undo") ? {} : { title: t("undoBtn") }) }),
    btn(ctx, "redo", {}, icon("redo-2"), "ui-btn--quiet xrd-icon-btn", { "aria-label": t("redoBtn"), ...(ctx.reg.available("redo") ? {} : { title: t("redoBtn") }) }),
    running ? btn(ctx, "stop_fit", {}, withIcon("square", t("stopFit")), "ui-btn--danger", { key: "stop" }) : series ? btn(ctx, "series_stop", {}, withIcon("square", t("seStop")), "ui-btn--danger", { key: "stop-series" }) : btn(ctx, "run_fit", {}, withIcon("play", t("runFit")), "ui-btn--primary xrd-run", { key: "run" }),
    h(
      "details",
      { class: "xrd-menu", key: "save" },
      h("summary", { class: "ui-btn ui-btn--sm" }, withIcon("save", t("exMenu"))),
      h("div", { class: "xrd-menu__list" }, btn(ctx, "export_project"), btn(ctx, "export_bundle"), app.store.project.phases.map((p, i) => btn(ctx, "export_cif", { phase: i }, t("cmdExportCif", { name: p.name }))), btn(ctx, "export_csv"), btn(ctx, "export_figure", { format: "png" })),
    ),
    whyLine("toolbar-why", runWhy ? t(runWhy) : ""),
  ];
}

function plotTools(): VNode[] {
  const tof = !!app.store.project.histogram.instrument.tof;
  // The background view is drawn on a linear axis whatever the chosen scale is.
  const linearOnly = !!app.calculated && app.plotMode === "background";
  return [
    segmented("axis", t("plAxis"), app.axis, [["tth", tof ? "TOF" : "2θ"], ["q", "Q"], ["d", "d"]], (axis) => ({ id: "set_axis", args: { axis } }), "xrd-seg--row"),
    segmented("plotscale", t("plScale"), linearOnly ? "linear" : app.plotScale, [["linear", t("plScaleLin")], ["sqrt", t("plScaleSqrt")], ["log", t("plScaleLog")]], (scale) => ({ id: "set_plot_scale", args: { scale } }), "xrd-seg--row", linearOnly ? t("plScaleBkg") : ""),
    ...(app.calculated && app.plotMode === "fit"
      ? [
          segmented("plotdiff", t("plDiffMode"), app.plotDiff, [["plain", t("plDiffDelta")], ["weighted", t("plDiffWeighted")]], (diff) => ({ id: "set_plot_diff", args: { diff } }), "xrd-seg--row"),
          h("button", { type: "button", class: "ui-btn ui-btn--sm", id: "plot-cumulative", "aria-pressed": String(app.cumulative), title: t("plCumulative"), cmd: { id: "toggle_cumulative_chi2", args: {} } }, t("plCumToggle")),
        ]
      : []),
    ...(app.calculated ? [segmented("plotmode", t("plMode"), app.plotMode, [["fit", t("plModeFit")], ["background", t("plModeBkg")]], (plot) => ({ id: "show_view", args: { plot } }), "xrd-seg--row")] : []),
    btn(ctx, "reset_zoom", {}, t("plReset")),
  ];
}

const SIDE = { inspect: inspectView, params: paramsView, fit: fitView, agent: linkView } as const;
const BOTTOM = { results: resultsView, covariance: covarianceView, series: seriesView, poses: posesView, md: mdView, log: logView } as const;

let lastShown = "";
function drawAll() {
  // A turn of the phone to a wide screen brings back the desk's tabs, not the ones the phone forced.
  const tabsNow = deskTabs(phone.matches, { side: app.side, bottom: app.bottom }, deskKept);
  deskKept = tabsNow.kept;
  app.side = tabsNow.show.side;
  app.bottom = tabsNow.show.bottom;
  const sides = phone.matches ? (["inspect"] as const) : SIDES;
  if (!sides.some((s) => s === app.side)) app.side = "inspect";
  const bottoms = phone.matches ? BOTTOMS.filter((b) => b !== "poses" && b !== "series") : BOTTOMS;
  if (!bottoms.some((b) => b === app.bottom)) app.bottom = "results";
  keepLayout();
  render($("tree"), treeView(ctx));
  render($("toolbar"), toolbar());
  render($("ribbon-tabs"), ribbonTabs(app));
  const ribbon = $("ribbon");
  ribbon.setAttribute("aria-labelledby", `ribbon-${app.ribbon}`);
  ribbon.hidden = !app.ribbonOpen;
  // The phone shows no ribbon, so it does not build one.
  render(ribbon, app.ribbonOpen && !phone.matches ? ribbonBody(ctx) : null);
  render($("view-tabs"), tabs(t("viewsAria"), VIEWS, app.view, "view", "view-panel", "view"));
  render($("side-tabs"), tabs(t("sideAria"), sides, app.side, "side", "side-panel", "side"));
  render($("bottom-tabs"), tabs(t("bottomAria"), bottoms, app.bottom, "bottom", "bottom-panel", "bottom"));
  $("view-panel").setAttribute("aria-labelledby", `view-${app.view}`);
  $("side-panel").setAttribute("aria-labelledby", `side-${app.side}`);
  $("bottom-panel").setAttribute("aria-labelledby", `bottom-${app.bottom}`);
  render($("side-panel"), SIDE[app.side](ctx));
  const shown = `${app.side} ${app.selected}`;
  if (shown !== lastShown) $("side-panel").scrollTop = 0;
  lastShown = shown;
  render($("bottom-panel"), BOTTOM[app.bottom](ctx));
  const guide = $<HTMLDialogElement>("connect");
  if (app.connectStep !== null) {
    render($("connect-body"), guideView(ctx));
    if (!guide.open) guide.showModal();
  } else if (guide.open) guide.close();
  const local = $("local");
  // Said only when it matters: once an agent is linked, what it reads leaves the page.
  local.hidden = !app.link.linked;
  local.textContent = app.link.linked ? t("filesAgent") : "";
  const isPlot = app.view === "plot";
  $("plot-view").hidden = !isPlot;
  $("other-view").hidden = isPlot;
  render($("other-view"), app.view === "structure" ? structureView(ctx) : app.view === "image" ? imageView(ctx) : app.view === "settings" ? settingsView(ctx) : null);
  if (isPlot) drawPlot();
}

function drawPlot() {
  if (!app.engine) {
    $("plot-why").textContent = "";
    setEmpty(true);
    return;
  }
  render($("plot-tools"), plotTools());
  // In the first line of the plot head, which is there whatever the tools are: the plot keeps its place.
  $("plot-why").textContent = app.calculated && app.plotMode === "background" ? t("plScaleBkg") : "";
  requestMd();
  const model = plotModel(app, pattern);
  const isEmpty = !model.x.length;
  setEmpty(isEmpty);
  $("plot").hidden = isEmpty;
  $("plot-tools").hidden = isEmpty;
  $("open-export").hidden = isEmpty;
  const curves = model.series.length;
  const name = { tth: "2θ", q: "Q", d: "d", tof: "TOF" }[model.axis];
  $("plot-coord").textContent = isEmpty ? t("plotEmpty") : `${t(curves === 1 ? "plotCurves1" : "plotCurvesN", { n: curves, axis: name })}${app.calculated && !app.fresh && !app.fit.running ? ` · ${t("plStale")}` : ""}${app.mdError ? ` · MD: ${app.mdError}` : ""}`;
  plot.draw(model, { ticks: app.settings.ticks, reset: app.zoomReset, key: plotKey(model), preset: app.settings.preset });
}

const ids = new WeakMap<object, number>();
let nextId = 0;
/** Changes whenever a curve does: arrays by identity, the rest by value. */
function plotKey(model: ReturnType<typeof plotModel>): string {
  const id = (o: object | null | undefined) => {
    if (!o) return 0;
    if (!ids.has(o)) ids.set(o, ++nextId);
    return ids.get(o);
  };
  const p = app.store.project;
  return JSON.stringify([
    model.axis, model.yScale, model.weighted, !!model.cumulative, model.lambda, id(points(p)), id(app.shownPattern), id(app.calculated), id(app.mdSim), id(app.boxPattern), app.settings.ticks, app.settings.lang, document.documentElement.dataset.theme ?? "", matchMedia("(prefers-color-scheme: dark)").matches,
    model.series.map((s) => [s.id, s.label, s.scale, s.ticks[0]?.x ?? 0, s.ticks.length]),
  ]);
}

let stopScene: (() => void) | null = null;
/** The signature scene fills the plot while nothing is plotted; it restarts when it reappears so it measures its box. */
function setEmpty(empty: boolean) {
  const scene = $("scene");
  const peaks = empty && app.settings.scene && app.engine ? scenePeaks() : [];
  const want = peaks.length > 0;
  const wasHidden = scene.hidden;
  scene.hidden = !want;
  $("empty-hint").hidden = !empty;
  // An empty plot offers the first step: a pattern of one's own, or the sample.
  render($("empty-hint"), empty ? [h("p", { class: "ui-meta" }, t(app.engine || app.engineError ? "emptyHint" : "emptyLoading")), h("div", { class: "xrd-row" }, btn(ctx, "load_data", {}, t("rbData"), "ui-btn--primary"), btn(ctx, "load_sample", { name: SAMPLES.pattern }, t("tourSamplePattern")))] : null);
  if (!want) {
    stopScene?.();
    stopScene = null;
    return;
  }
  if (stopScene && !wasHidden) return;
  stopScene?.();
  stopScene = startScene(scene, peaks, reduced);
}

/* ---------- Settings ---------- */

let stopLens: (() => void) | null = null;

function applySettings() {
  const s = app.settings;
  const root = document.documentElement;
  if (s.theme === "system") delete root.dataset.theme;
  else root.dataset.theme = s.theme;
  setLang(s.lang);
  root.lang = s.lang;
  root.dataset.lang = s.lang;
  root.dataset.motion = reduced() ? "reduce" : "full";
  const lens = s.lens && !reduced();
  if (lens && !stopLens) stopLens = initTerminalcore();
  if (!lens && stopLens) {
    stopLens();
    stopLens = null;
  }
  applyStatic();
  $("engine").textContent = app.engine ? t("engineReady") : app.engineError ? t("engineFailed") : t("engineLoading");
  $("welcome").hidden = s.toured;
  app.changed();
}

/* ---------- Tour ---------- */

let tourEnd: (() => void) | null = null;
function runTour() {
  if (tourEnd) return;
  const select = (args: Args) => () => void run("show_view", args);
  const load = (name: string) => async () => {
    const r = await reg.run("load_sample", { name });
    if (!r.ok) throw new Error(r.error.message);
    return t("logLoaded", { name });
  };
  const hands = tourActions(app, async (id, args) => {
    if (!app.engine) await app.engineUp;
    const r = await reg.run(id, args ?? {});
    if (!r.ok) throw new Error(r.error.message);
    return r.value;
  });
  // Phones have no parameter, fit or agent panel to show.
  const wide: Step[] = [
    { title: "t4Title", body: "t4Body", target: () => $("side"), before: select({ side: "params" }) },
    { title: "t5Title", body: "t5Body", target: () => $("side"), before: select({ side: "fit" }), actions: [{ label: "tourFitRun", primary: true, run: hands.fit }] },
  ];
  const overlayOn = async () => {
    if (!app.engine) await app.engineUp;
    return (await run("set_overlay", { id: TOUR_PHASE, on: true })) ? t("tourRefDone") : t("whyEngine");
  };
  const pose: Step = { title: "tPoseTitle", body: "tPoseBody", target: () => $("side"), before: select({ side: "inspect", select: "phase:0" }), reveal: () => document.querySelector<HTMLElement>("#side-panel .xrd-guests"), actions: [{ label: "tourSearchRun", primary: true, run: hands.search }] };
  const agent: Step = { title: "t7Title", body: "t7Body", target: () => $("side"), before: select({ side: "agent" }) };
  const molecule: Step = { title: "tMolTitle", body: "tMolBody", target: () => $("side"), before: select({ side: "inspect", select: "molecule" }), reveal: () => document.querySelector<HTMLElement>("#side-panel .xrd-mol__canvas"), actions: [{ label: "tourMolBuild", primary: true, run: hands.molecule }, { label: "tourMolOpt", run: hands.optimize }] };
  const steps: Step[] = [
    { title: "t0Title", body: "t0Body", before: select({ view: "plot", side: "inspect", select: "project" }) },
    { title: "t1Title", body: "t1Body", target: () => $("open-files"), actions: [{ label: "tourSamplePattern", primary: true, run: load(SAMPLES.pattern) }, { label: "tourSampleGro", run: load(SAMPLES.gro) }] },
    { title: "t2Title", body: "t2Body", target: () => $("tree"), actions: phone.matches ? [{ label: "tourRefOn", primary: true, run: overlayOn }] : [{ label: "tourPhaseAdd", primary: true, run: hands.phase }, { label: "tourRefOn", run: overlayOn }] },
    { title: "t3Title", body: "t3Body", target: () => $("view"), before: select({ view: "plot" }) },
    ...(phone.matches ? [] : [...wide, pose]),
    { title: "t6Title", body: "t6Body", target: () => $("bottom"), before: select({ bottom: "results" }) },
    ...(phone.matches ? [] : [molecule, agent]),
    { title: "t8Title", body: "t8Body", target: () => $("open-palette"), before: select({ side: "inspect" }) },
  ];
  tourEnd = startTour(steps, {
    reduced,
    onEnd: () => {
      tourEnd = null;
      host.applySettings({ toured: true });
    },
  });
}

/* ---------- Figure dialog ---------- */

const figureTheme = () => ({ bg: cssVar("--c-surface"), ink: cssVar("--c-ink"), font: '"Meslo LGS NF", ui-monospace, monospace' });

function figureChoice() {
  const pick = (name: string) => document.querySelector<HTMLInputElement>(`input[name="ex-${name}"]:checked`)!.value;
  return { format: pick("format"), width: pick("width"), layout: pick("layout"), style: pick("style") };
}

function previewFigure() {
  const d = plot.figure();
  if (!d) return;
  const { format, ...opts } = figureChoice();
  const fig = figureSvg(d, opts as FigOpts, figureTheme());
  const box = $("export-preview");
  const img = box.querySelector("img") ?? box.appendChild(document.createElement("img"));
  img.alt = t("exPreview");
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(fig.svg)}`;
  const mm = (pt: number) => Math.round((pt * 25.4) / 72);
  const px = (pt: number) => Math.round((pt / 72) * 300);
  $("export-size").textContent =
    format === "csv" ? `${d.x.length} × ${d.series.length + 1}` : format === "png" ? `${px(fig.widthPt)} × ${px(fig.heightPt)} px` : `${mm(fig.widthPt)} × ${mm(fig.heightPt)} mm`;
}

function wireFigure() {
  const dialog = $<HTMLDialogElement>("export");
  $("open-export").addEventListener("click", () => {
    previewFigure();
    dialog.showModal();
  });
  $("export-form").addEventListener("change", previewFigure);
  $("export-cancel").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => e.target === dialog && dialog.close());
  $("export-go").addEventListener("click", () => void run("export_figure", figureChoice()).then(() => dialog.close()));
}

/* ---------- Start ---------- */

function wire() {
  for (const id of ["tree", "toolbar", "ribbon-tabs", "ribbon", "view-tabs", "plot-tools", "empty-hint", "other-view", "side-tabs", "side-panel", "bottom-tabs", "bottom-panel", "connect-body"]) delegate($(id), run);
  // Esc, the close button or a click beside the guide closes it; the page forgets the step.
  const guide = $<HTMLDialogElement>("connect");
  guide.addEventListener("close", () => {
    // Opened again before this close event ran: the new step stays.
    if (guide.open) return;
    app.connectStep = null;
    app.changed();
  });
  // Only a press that also began beside the guide closes it, not a text selection dragged out of it.
  let downOn: EventTarget | null = null;
  guide.addEventListener("pointerdown", (e) => (downOn = e.target));
  guide.addEventListener("click", (e) => e.target === guide && downOn === guide && guide.close());
  render($("open-icon"), icon("folder-open"));
  moveWithKeys($("workspace"));
  moveWithKeys($("ribbon-tabs"));
  wireFiles();
  wireFigure();
  const resized = () => app.changed();
  const space = $("workspace");
  for (const k of ["tree", "side", "bottom"] as const) if (sized[k] !== undefined) space.style.setProperty(SIZE_VARS[k], `${sized[k]}px`);
  const split = (k: "tree" | "side" | "bottom", sign: 1 | -1) =>
    splitter($(`split-${k}`), space, SIZE_VARS[k], { min: SIZES[k][0], max: SIZES[k][1], sign, vertical: k === "bottom" }, () => {
      const v = parseFloat(space.style.getPropertyValue(SIZE_VARS[k]));
      if (Number.isFinite(v)) sized[k] = v;
      resized();
    });
  splitterSync.push(split("tree", 1), split("side", -1), split("bottom", -1));
  // The single keys of the plot: only while the plot itself has the focus.
  const plotView = $("plot-view");
  $("plot").tabIndex = 0;
  plotView.addEventListener("pointerdown", (e) => {
    if (!(e.target as Element).closest("button, input, select, textarea, label, a")) $("plot").focus({ preventScroll: true });
  });
  document.addEventListener("keydown", (e) => {
    const el = document.activeElement as HTMLElement | null;
    const typing = !!el && (el.matches("input, textarea, select") || el.isContentEditable);
    const cmd = plotKeyCommand(e, { inPlot: app.view === "plot" && !!el && plotView.contains(el), typing }, { scale: app.plotScale, diff: app.plotDiff, axis: app.axis, mode: app.plotMode, fitted: !!app.calculated });
    if (!cmd) return;
    e.preventDefault();
    void run(cmd.id, cmd.args as Args);
  });
  new ResizeObserver(resized).observe($("plot-view"));
  // The workspace fills the window below whatever stands above it.
  let top = "";
  const fitSpace = () =>
    requestAnimationFrame(() => {
      const now = `${Math.round($("workspace").getBoundingClientRect().top + scrollY)}px`;
      if (now !== top) document.documentElement.style.setProperty("--ws-top", (top = now));
    });
  const above = new ResizeObserver(fitSpace);
  for (const el of [document.querySelector(".xrd-bar")!, $("ribbon"), $("welcome"), $("status"), $("whys")]) above.observe(el);
  // A menu of the ribbon near the right edge opens towards the left.
  document.addEventListener(
    "toggle",
    (e) => {
      const menu = e.target as HTMLDetailsElement;
      if (!menu.classList?.contains("xrd-ribbon__menu") || !menu.open) return;
      // An attribute the vnode does not set, so a redraw while the menu is open keeps it.
      menu.removeAttribute("data-end");
      const list = menu.querySelector(".xrd-menu__list")!.getBoundingClientRect();
      if (list.right > document.documentElement.clientWidth - 8) menu.setAttribute("data-end", "");
    },
    true,
  );
  const palette = initPalette(() => paletteEntries(reg, app).map((e) => ({ ...e, run: () => void run(e.command, e.args, "palette") })));
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  $("kbd-hint").textContent = mac ? "⌘K" : "Ctrl K";
  $("open-palette").addEventListener("click", () => palette.open());
  $("open-tour").addEventListener("click", () => void run("start_tour"));
  $("welcome-start").addEventListener("click", () => void run("start_tour"));
  $("welcome-dismiss").addEventListener("click", () => void run("set_setting", { key: "toured", value: "true" }));
  $("status-close").addEventListener("click", () => showError(null));
  document.addEventListener("click", (e) => {
    const menu = document.querySelector<HTMLDetailsElement>(".xrd-menu[open]");
    if (menu && (!menu.contains(e.target as Node) || (e.target as Element).closest(".xrd-menu__list button"))) menu.open = false;
  });
  onSystemMotion(applySettings);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applySettings);
  phone.addEventListener("change", resized);
  // The browser asks in its own words; the project lives in this page alone until it is saved.
  addEventListener("beforeunload", (e) => {
    if (app.store.unsaved) e.preventDefault();
  });
  const clock = $("clock");
  const tick = () => (clock.textContent = new Date().toTimeString().slice(0, 8));
  tick();
  setInterval(tick, 1000);
  let frame = 0;
  app.onChange(() => {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        drawAll();
      });
  });
}

async function main() {
  wire();
  applySettings();
  app.engine = await loadEngine();
  app.refs = referenceOverlays(app.engine);
  app.engineStarted();
  $("engine-dot").dataset.ok = "true";
  applySettings();
}

main().catch((e) => {
  app.engineError = errText(e);
  app.engineStarted();
  applySettings();
  showError(t("startFail", { err: errText(e) }));
});
