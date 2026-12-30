// SPDX-License-Identifier: Apache-2.0
// The commands on the built WASM, with a page that records what it is asked for.
// @ts-expect-error the page code has no Node types
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import init, * as wasm from "../../pkg/clavisxrd.js";
import start from "../../../fixtures/golden/refine/syn_si_ch4/start.json?raw";
import tofStart from "../../../fixtures/golden/tof/fit/start.json?raw";
import tofData from "../../../fixtures/golden/tof/fit/data.csv?raw";
import data from "../../../fixtures/golden/refine/syn_si_ch4/data.csv?raw";
import guestTruth from "../../../fixtures/golden/guests/a_truth.json?raw";
import guestData from "../../../fixtures/golden/guests/a_data.csv?raw";
import cif from "../../../fixtures/structures/sI-CH4.cif?raw";
import thfCif from "../../../fixtures/structures/sII-THF.cif?raw";
import shCif from "../../../fixtures/structures/sH-Xe-NH.cif?raw";
import iceCif from "../../../fixtures/structures/Ih.cif?raw";
import cu1 from "../../../fixtures/golden/instrument_cu1.instprm?raw";
import irfStart from "../../../fixtures/golden/irf/start.json?raw";
import irfData from "../../../fixtures/golden/irf/data.csv?raw";
import robustTruth from "../../../fixtures/golden/robust/truth.json?raw";
import robustData from "../../../fixtures/golden/robust/data.csv?raw";
import pnt from "../../../fixtures/golden/tof/instrument_pnt.instprm?raw";
import { App } from "../app";
import type { BraggTable, Engine, FitEvent, FitResult, MolFile, MolStructure, Molecule, OptimizeResult, Pose, SearchResult, SeriesEvent, SeriesResult, SimResult, SiteReport } from "../engine";
import { serve, type FitReply } from "../fit-worker";
import { serve as serveSearch, type SearchReply } from "../search-worker";
import { serve as serveMol, type MolReply } from "../mol-worker";
import { en, ko } from "../i18n";
import { engineNames, flaggedRecipe, guestAtoms, guestRows, parameters, setParameter, type Recipe } from "../params";
import { parseProject, type Project } from "../project";
import type { Settings } from "../settings";
import { TOUR_GUEST, TOUR_RECIPE, tourActions } from "../tour-actions";
import { CSV_HEAD, type ResultsReport } from "../results";
import { createCommands, paletteEntries, referenceOverlays, routineOptions, type Host } from "./core";

const engine = (): Engine => ({
  version: wasm.version(),
  references: () => wasm.list_references(),
  referenceCif: async (id) => ({ "sI-CH4": cif, "sII-THF": thfCif, "sH-Xe-NH": shCif, Ih: iceCif })[id] ?? Promise.reject(new Error(`no structure for ${id}`)),
  simulateReference: (id, req) => wasm.simulate(id, req) as SimResult,
  parseStructure: (c, block) => wasm.parse_structure(c, block),
  simulateStructure: (handle, req) => wasm.simulate_structure(handle, req) as SimResult,
  parseExperimental: (text) => wasm.parse_experimental(text),
  recipes: () => wasm.list_recipes() as Recipe[],
  parseImage: (d) => wasm.parse_image(d),
  parseImctrl: (text) => wasm.parse_imctrl(text),
  integrateImage: (tif, mask, controls) => wasm.integrate_image(tif, mask, controls),
  parseGpx: (d, h) => wasm.parse_gpx(d, h),
  normalize: (json) => JSON.parse(wasm.project_to_json(wasm.project_from_json(json))) as Project,
  toPseudo: (json, which) => JSON.parse(wasm.to_pseudo(json, which)) as Project,
  exportCif: wasm.export_cif,
  exportCsv: wasm.export_csv,
  reflectionTable: (json) => ((wasm as { reflection_table?: (json: string) => unknown }).reflection_table?.(json) as BraggTable[] | undefined) ?? null,
  exportReflections: (json) => wasm.export_reflections(json),
  exportPowderCif: (json) => wasm.export_powder_cif(json),
  exportInstprm: wasm.export_instprm,
  exportBundle: wasm.export_bundle,
  loadMd: async () => ({ frames: 1, atoms: 1, elements: {}, cell: [], dropped_virtual: 0 }),
  simulateMd: async () => ({ two_theta: [], y: [], ticks: [] }),
  guestMolecules: () => wasm.guest_molecules() as Molecule[],
  guestFromPdb: (name, text) => wasm.guest_from_pdb(name, text) as Molecule,
  placeGuest: (json, phase, cage, molecule, theta, pose, replace) => JSON.parse(wasm.place_guest(json, phase, cage, molecule, theta, pose, replace ?? false)) as Project,
  removeGuest: (json, phase, guest, cage) => JSON.parse(wasm.remove_guest(json, phase, guest, cage)) as Project,
  guestHypothesis: (json, phase, name, molecules) => JSON.parse(wasm.guest_hypothesis(json, phase, name, molecules)) as Project,
  guestPose: (json, phase, guest, cage) => wasm.guest_pose(json, phase, guest, cage) as Pose,
  applyPose: (json, phase, guest, cage, pose) => JSON.parse(wasm.apply_pose(json, phase, guest, cage, pose)) as Project,
  projectNotes: (json) => ((wasm as { project_notes?: (json: string) => unknown }).project_notes?.(json) as string[] | undefined) ?? [],
  guestContact: (json, phase, guest, cage) => ((wasm as { guest_contact?: (...a: string[]) => unknown }).guest_contact?.(json, phase, guest, cage) as string | null | undefined) ?? null,
  searchPose: (project, targets, options, on) => {
    const handle = serveSearch((r: SearchReply) => {
      if ("event" in r) on(r.event);
      else if (r.ok) settle.resolve(r.value);
      else settle.reject(new Error(r.error));
    });
    const settle = {} as { resolve: (v: SearchResult) => void; reject: (e: Error) => void };
    const done = new Promise<SearchResult>((resolve, reject) => Object.assign(settle, { resolve, reject }));
    void handle({ kind: "search", id: 1, project, targets, options });
    return { done, cancel: () => void handle({ kind: "cancel", id: 1 }) };
  },
  fit: (project, recipe, on) => ({
    cancel() {},
    done: new Promise<FitResult>((resolve, reject) => {
      void serve((r: FitReply) => {
        if ("event" in r) on(r.event as FitEvent);
        else if (r.ok) resolve(r.value as FitResult);
        else reject(new Error(r.error));
      })({ kind: "fit", id: 1, project, recipe });
    }),
  }),
  series: (template, patterns, options, state, on) => {
    const settle = {} as { resolve: (v: SeriesResult) => void; reject: (e: Error) => void };
    const done = new Promise<SeriesResult>((resolve, reject) => Object.assign(settle, { resolve, reject }));
    const handle = serve((r: FitReply) => {
      if ("event" in r) on(r.event as SeriesEvent);
      else if (r.ok) settle.resolve(r.value as SeriesResult);
      else settle.reject(new Error(r.error));
    });
    void handle({ kind: "series", id: 1, template, patterns, options, state });
    return { done, cancel: () => void handle({ kind: "cancel", id: 1 }) };
  },
  seriesCsv: (state, template, patterns) => {
    const handle = wasm.series_resume(state, template, patterns);
    try {
      return wasm.series_csv(handle);
    } finally {
      wasm.series_free(handle);
    }
  },
  buildStructure: (json, request, molecules) => JSON.parse(wasm.build_structure(json, request, molecules ?? [])) as Project,
  siteReport: (json, phase, before) => wasm.site_report(json, phase, before) as SiteReport,
  profileWidths: (json, points) => wasm.profile_widths(json, points) as [number, number][],
  trajectory: () => ({ cancel() {}, done: Promise.reject(new Error("not here")) }),
  molRead: (text, format) => wasm.mol_read(text, format) as MolFile,
  molWrite: (structure, format, title) => wasm.mol_write(structure, format, title),
  molEdit: (structure, edit) => wasm.mol_edit(structure, edit) as { structure: MolStructure; added: number[] },
  molEnergy: (structure, forceField) => wasm.mol_energy(structure, forceField),
  molMeasure: (structure, atoms) => wasm.mol_measure(structure, new Uint32Array(atoms)),
  molFromGuest: (molecule) => wasm.mol_from_guest(molecule) as MolStructure,
  molToGuest: (structure, name, title) => wasm.mol_to_guest(structure, name, title) as Molecule,
  molFromSmiles: async (smiles) => wasm.mol_embed_smiles(smiles) as OptimizeResult,
  molOptimize: (structure, options, on) => {
    const settle = {} as { resolve: (v: OptimizeResult & { total: number; cancelled: boolean }) => void; reject: (e: Error) => void };
    const done = new Promise<OptimizeResult & { total: number; cancelled: boolean }>((resolve, reject) => Object.assign(settle, { resolve, reject }));
    const handle = serveMol((r: MolReply) => {
      if ("event" in r) on(r.event);
      else if (r.ok) settle.resolve(r.value);
      else settle.reject(new Error(r.error));
    });
    void handle({ kind: "optimize", id: 1, structure, options });
    return { done, cancel: () => void handle({ kind: "cancel", id: 1 }) };
  },
});

const bytes = (path: string): Uint8Array => readFileSync(new URL(`../../../fixtures/${path}`, import.meta.url));
const settings: Settings = { theme: "system", lang: "en", motion: "auto", ticks: true, scene: true, lens: true, preset: "brand", toured: true };

let app: App;
let cmds: ReturnType<typeof createCommands>;
let asked: string[];
let saved: string[];
const blobs = new Map<string, Blob>();
let answer: boolean;
let small: boolean;
let picked: File[];
let layoutResets = 0;

beforeAll(async () => {
  await init({ module_or_path: bytes("../web/pkg/clavisxrd_bg.wasm") });
});

beforeEach(() => {
  app = new App({ ...settings });
  asked = [];
  saved = [];
  answer = true;
  small = false;
  picked = [];
  const host: Host = {
    pick: async () => null,
    pickMany: async () => picked,
    download: (b, name) => {
      saved.push(name);
      blobs.set(name, b);
    },
    sample: async (name) => new File([readFileSync(new URL(`../../public/samples/${name}`, import.meta.url))], name),
    applySettings: (p) => void (app.settings = { ...app.settings, ...p }),
    resetSettings: () => void (app.settings = { ...settings }),
    resetLayout: () => void layoutResets++,
    startTour: () => {},
    figure: async (format) => ({ blob: new Blob(["x"]), name: `plot.${format}` }),
    hasPlot: () => true,
    reducedScreen: () => small,
  };
  cmds = createCommands(app, host);
  cmds.reg.confirm = async (c) => {
    asked.push(c.id);
    return answer;
  };
  app.engine = engine();
  app.refs = referenceOverlays(app.engine);
});

const file = (name: string, body: BlobPart) => app.shelf.set(name, new File([body], name));
async function ok(id: string, args = {}, source: "ui" | "agent" = "ui") {
  const r = await cmds.reg.run(id, args, source);
  if (!r.ok) throw new Error(`${id}: ${r.error.code} ${r.error.message}`);
  return r.value as Record<string, never>;
}
async function openSynthetic() {
  const p = JSON.parse(start);
  p.histogram.data.points = wasm.parse_experimental(data);
  file("syn.json", JSON.stringify(p));
  await ok("open_project", { file: "syn.json" });
}

describe("every command", () => {
  it("has a title in both languages, a description and an object schema", () => {
    expect(cmds.reg.list().length).toBeGreaterThan(50);
    for (const c of cmds.reg.list()) {
      expect(en[c.title], c.id).toBeTruthy();
      expect(ko[c.title], c.id).toBeTruthy();
      expect(c.description.length, c.id).toBeGreaterThan(10);
      expect(c.args, c.id).toMatchObject({ type: "object", additionalProperties: false });
    }
  });

  it("refuses an unknown argument and a missing one with a structured error", async () => {
    for (const c of cmds.reg.list()) {
      const r = await cmds.reg.run(c.id, { no_such_argument: 1 });
      expect(r, c.id).toMatchObject({ ok: false, error: { code: "invalid_args" } });
      expect(!r.ok && r.error.details?.some((d) => d.path === "no_such_argument"), c.id).toBe(true);
      for (const name of c.args.required ?? []) {
        const miss = await cmds.reg.run(c.id, {});
        expect(!miss.ok && miss.error.details?.some((d) => d.path === name), `${c.id} ${name}`).toBe(true);
      }
    }
  });

  it("refuses a value of the wrong kind", async () => {
    expect(await cmds.reg.run("set_parameter", { name: ":0:Zero", value: "0.1" })).toMatchObject({ ok: false, error: { code: "invalid_args", details: [{ path: "value", message: "must be a finite number" }] } });
    expect(await cmds.reg.run("set_histogram", { limits: [1] })).toMatchObject({ ok: false, error: { code: "invalid_args", details: [{ path: "limits" }] } });
    expect(await cmds.reg.run("set_axis", { axis: "x" })).toMatchObject({ ok: false, error: { code: "invalid_args" } });
    expect(await cmds.reg.run("nothing")).toMatchObject({ ok: false, error: { code: "unknown_command" } });
  });

  it("refuses a number on a bound its schema leaves out", async () => {
    expect(await cmds.reg.run("set_limit", { name: "guest_uiso", max: 0 })).toMatchObject({ ok: false, error: { code: "invalid_args", details: [{ path: "max", message: "must be above 0" }] } });
    expect(await cmds.reg.run("set_limit", { name: "guest_uiso", warn: 0 })).toMatchObject({ ok: false, error: { code: "invalid_args", details: [{ path: "warn", message: "must be above 0" }] } });
    // A bound that includes its value still takes it.
    expect(await cmds.reg.run("set_limit", { name: "guest_uiso", min: 0 })).toMatchObject({ ok: true });
  });

  it("asks before it runs when it is destructive, for agents too, and only then", async () => {
    const destructive = cmds.reg.list().filter((c) => c.destructive).map((c) => c.id);
    expect(destructive).toEqual(["reset_settings", "clear"]);
    await openSynthetic();
    answer = false;
    expect(await cmds.reg.run("clear", {}, "agent")).toMatchObject({ ok: false, error: { code: "declined" } });
    expect(app.store.project.phases).toHaveLength(1);
    answer = true;
    await ok("clear", {}, "agent");
    expect(app.store.project.phases).toHaveLength(0);
    expect(asked).toEqual(["clear", "clear"]);
    asked = [];
    await ok("set_axis", { axis: "q" });
    expect(asked).toEqual([]);
  });

  it("is in the palette when it can run, with valid arguments", async () => {
    await openSynthetic();
    const entries = paletteEntries(cmds.reg, app);
    expect(entries.length).toBeGreaterThan(50);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
    const { validate } = await import("./schema");
    for (const e of entries) expect(validate(cmds.reg.get(e.command)!.args, e.args), e.id).toEqual([]);
    expect(entries.some((e) => e.command === "stop_fit")).toBe(false);
  });
});

describe("the Agent link", () => {
  it("offers the agent the page's commands but not the link's own", () => {
    const names = cmds.reg.tools().map((x) => x.name);
    expect(names).toContain("calculate");
    expect(names).toContain("get_results");
    for (const own of ["link_pair", "link_unlink", "copy_text", "start_tour"]) expect(names).not.toContain(own);
    expect(cmds.reg.available("link_unlink")).toBe("whyNoLink");
  });
});

describe("the ribbon", () => {
  it("shows a tab, folds and unfolds it, and goes back to File with the layout", async () => {
    expect([app.ribbon, app.ribbonOpen]).toEqual(["file", true]);
    await ok("show_view", { ribbon: "fit" });
    expect([app.ribbon, app.ribbonOpen]).toEqual(["fit", true]);
    await ok("show_view", { ribbon: "fit", ribbonOpen: false });
    expect([app.ribbon, app.ribbonOpen]).toEqual(["fit", false]);
    await ok("show_view", { ribbon: "view" });
    expect([app.ribbon, app.ribbonOpen]).toEqual(["view", true]);
    expect((await cmds.reg.run("show_view", { ribbon: "nowhere" })).ok).toBe(false);
    await ok("reset_layout");
    expect([app.ribbon, app.ribbonOpen]).toEqual(["file", true]);
  });

  it("holds only registered commands, each with labels in both languages", async () => {
    const { RIBBON, TAB_ICONS } = await import("../ribbon");
    const { RIBBONS } = await import("../app");
    const { ICONS } = await import("../icons/icons");
    expect(Object.keys(RIBBON)).toEqual([...RIBBONS]);
    for (const tab of RIBBONS) {
      expect([en[`rb_${tab}`], ko[`rb_${tab}`]].every(Boolean), tab).toBe(true);
      expect(ICONS[TAB_ICONS[tab]], `${tab} icon`).toBeDefined();
      for (const g of RIBBON[tab]) for (const it of g.items) expect(ICONS[it.icon], `${"id" in it ? it.id : it.menu} icon`).toBeDefined();
      for (const g of RIBBON[tab]) {
        expect([en[g.label], ko[g.label]].every(Boolean), g.label).toBe(true);
        for (const it of g.items) {
          const id = "id" in it ? it.id : it.menu;
          const c = cmds.reg.get(id);
          expect(c, id).toBeDefined();
          if ("menu" in it) expect(c!.entries, `${id} has palette lines`).toBeDefined();
          if (it.label) expect([en[it.label], ko[it.label]].every(Boolean), it.label).toBe(true);
        }
      }
    }
  });

  it("runs what it shows: buttons and menu lines are commands with valid arguments; what cannot run is disabled", async () => {
    const { ribbonBody, ribbonTabs } = await import("../ribbon");
    const { RIBBONS } = await import("../app");
    const { commandsIn, textOf } = await import("../ui/vdom");
    const ctx = { app, reg: cmds.reg };
    const disabled = (n: import("../ui/vdom").VNode): string[] => [...(n.props.disabled ? [textOf(n)] : []), ...n.kids.flatMap((k) => (typeof k === "string" ? [] : disabled(k)))];
    expect(commandsIn(ribbonTabs(app)).map((c) => c.args)).toEqual(RIBBONS.map((r) => ({ ribbon: r, ribbonOpen: r !== "file" })));
    for (const tab of RIBBONS) {
      app.ribbon = tab;
      const body = { tag: "div", props: {}, kids: ribbonBody(ctx) };
      for (const c of commandsIn(body)) {
        const r = await cmds.reg.run(c.id, c.args as Record<string, unknown>, "ui").catch(() => null);
        expect(r === null || r.ok || r.error.code !== "invalid_args", `${tab}: ${c.id} ${JSON.stringify(c.args)}`).toBe(true);
      }
    }
    // A new project has no data: the fit cannot be calculated, and the ribbon says so by a disabled button.
    // An on/off line is a pressed or unpressed button; a menu marks only the current line.
    const { h } = await import("../ui/vdom");
    const find = (n: import("../ui/vdom").VNode, cls: string): import("../ui/vdom").VNode[] => [...(String(n.props.class ?? "").includes(cls) ? [n] : []), ...n.kids.flatMap((k) => (typeof k === "string" ? [] : find(k, cls)))];
    app.ribbon = "fit";
    app.refineOrientation = false;
    const toggle = find(h("div", null, ribbonBody(ctx)), "xrd-ribbon__toggle")[0];
    expect([toggle.props["aria-pressed"], (toggle.props.cmd as unknown as { args: { on: boolean } }).args.on]).toEqual(["false", true]);
    app.ribbon = "view";
    const lines = find(h("div", null, ribbonBody(ctx)), "xrd-ribbon__line").filter((n) => n.props["aria-current"] === "true");
    expect(lines.every((n) => textOf(n).includes(en.current))).toBe(true);
    app.ribbon = "fit";
    expect(disabled({ tag: "div", props: {}, kids: ribbonBody(ctx) }).map((s) => s.trim())).toContain(en.rbCalculate);
    // A disabled button keeps its reason under the pointer; an enabled one with a short label shows its full name.
    const calc = find(h("div", null, ribbonBody(ctx)), "ui-btn").find((n) => textOf(n).trim() === en.rbCalculate)!;
    const why = cmds.reg.available("calculate")!;
    expect([calc.props.disabled, calc.props.title, calc.props["aria-label"]]).toEqual([true, en[why as keyof typeof en], en.rbCalculate]);
    app.ribbon = "view";
    const zoom = find(h("div", null, ribbonBody(ctx)), "ui-btn").find((n) => textOf(n).trim() === en.rbResetZoom)!;
    expect([zoom.props.disabled, zoom.props.title]).toEqual([false, en[cmds.reg.get("reset_zoom")!.title as keyof typeof en]]);
    app.ribbon = "fit";
    // Each tab leads with the step it is for, drawn larger; only that one.
    const mains = Object.fromEntries(
      RIBBONS.map((tab) => {
        app.ribbon = tab;
        const found = find(h("div", null, ribbonBody(ctx)), "xrd-ribbon__main");
        return [tab, found.map((n) => (n.tag === "details" ? textOf(n.kids[0] as import("../ui/vdom").VNode) : textOf(n)).trim())];
      }),
    );
    expect(mains).toEqual({ file: [en.rbData], phases: [`${en.rbAddPhase} ▾`], fit: [en.rbRunFit], analyze: [en.rbSeriesAdd], export: [en.rbSaveProject], view: [en.rbResetZoom] });
    // Every button, menu and tab carries an icon and a name for those who cannot see it.
    const named = (n: import("../ui/vdom").VNode) => n.kids.some((k) => typeof k !== "string" && k.tag === "svg") && (!!n.props["aria-label"] || textOf(n).trim() !== "");
    for (const tab of RIBBONS) {
      app.ribbon = tab;
      const body = h("div", null, ribbonBody(ctx));
      const controls = [...find(body, "ui-btn")].filter((n) => !String(n.props.class).includes("xrd-ribbon__line"));
      expect(controls.length, tab).toBeGreaterThan(0);
      expect(controls.filter((n) => !named(n)).map(textOf), tab).toEqual([]);
    }
    expect(ribbonTabs(app).kids.every((k) => typeof k !== "string" && named(k))).toBe(true);
    app.ribbon = "file";
  });
});

describe("the project", () => {
  it("round-trips through its JSON and through the engine", async () => {
    await openSynthetic();
    const again = parseProject(app.store.toJson());
    expect(again).toEqual(app.store.project);
    const engineForm = app.engine!.normalize(app.store.toJson());
    expect(app.engine!.normalize(JSON.stringify(engineForm))).toEqual(engineForm);
    expect(engineForm.phases[0].atoms.map((a) => a.label)).toEqual(app.store.project.phases[0].atoms.map((a) => a.label));
    await ok("export_project");
    await ok("export_bundle");
    await ok("export_cif", { phase: 0 });
    await ok("export_csv");
    expect(saved).toHaveLength(4);
  });

  it("counts as saved when it was opened or saved as a project, and not when only a part of it was exported", async () => {
    expect(app.store.unsaved).toBe(false);
    await openSynthetic();
    expect(app.store.unsaved).toBe(false);
    await ok("set_parameter", { name: ":0:Zero", value: 0.02 });
    expect(app.store.unsaved).toBe(true);
    await ok("export_cif", { phase: 0 });
    expect(app.store.unsaved).toBe(true);
    await ok("export_project");
    expect(app.store.unsaved).toBe(false);
    await ok("add_phase", { structure: "Ih" });
    expect(app.store.unsaved).toBe(true);
    await ok("clear");
    expect(app.store.unsaved).toBe(false);
  });

  it("undoes and redoes", async () => {
    await openSynthetic();
    const before = app.store.project;
    await ok("set_parameter", { name: ":0:Zero", value: 0.02 });
    expect(app.store.project.histogram.instrument.Zero).toBe(0.02);
    expect(before.histogram.instrument.Zero).not.toBe(0.02);
    await ok("undo");
    expect(app.store.project).toBe(before);
    await ok("redo");
    expect(app.store.project.histogram.instrument.Zero).toBe(0.02);
    expect(await cmds.reg.run("redo")).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("is refused when it is not a project", () => {
    expect(() => parseProject("{}")).toThrow("clavisxrd.project/v1");
    expect(() => parseProject("null")).toThrow("clavisxrd.project/v1");
  });

  it("sets every listed parameter to its own value without a change", async () => {
    await openSynthetic();
    const p = app.store.project;
    const draft = structuredClone(p);
    for (const q of parameters(p)) setParameter(draft, q.name, q.value);
    expect(parameters(draft)).toEqual(parameters(p));
    expect(() => setParameter(draft, "0::Afrac:99", 1)).toThrow("no parameter");
    expect(() => setParameter(draft, ":0:Nope", 1)).toThrow("no parameter");
    setParameter(draft, "0::a", 12);
    expect(draft.phases[0].cell.slice(0, 3)).toEqual([12, 12, 12]);
  });

  it("names its parameters as the engine does", async () => {
    await openSynthetic();
    const p = app.store.project;
    const known = new Set(parameters(p).flatMap((q) => [q.name, ...engineNames(q.name)]));
    for (const v of p.constraints.flatMap((c) => c.vars)) expect(known.has(v), v).toBe(true);
    for (const v of JSON.parse(start).refine ?? []) expect(known.has(v), v).toBe(true);
  });
});

describe("starting over", () => {
  /** A job that answers late: after it was cancelled, as a worker may. */
  function late<T>() {
    let finish!: (v: T) => void;
    const done = new Promise<T>((ok) => (finish = ok));
    return { job: { done, cancel: () => {} }, finish };
  }

  it("keeps a late fit out of the cleared project", async () => {
    await openSynthetic();
    const result = { project: structuredClone(app.store.project), rwp: 5, warnings: [], occupancy: { cages: [], hydration: [], warnings: [] }, curves: { two_theta: [1], y_obs: [1], y_calc: [1], y_bkg: [0], diff: [0] }, ticks: [] } as unknown as FitResult;
    const l = late<FitResult>();
    let send!: (e: FitEvent) => void;
    app.engine = { ...engine(), fit: (_p, _r, on) => ((send = on), l.job) };
    const run = cmds.reg.run("run_fit");
    await ok("clear");
    const empty = app.store.project;
    send({ kind: "curves", result } as FitEvent);
    expect(app.calculated).toBeNull();
    l.finish(result);
    expect(await run).toMatchObject({ ok: true, value: { cancelled: true } });
    expect(app.store.project).toBe(empty);
    expect(app.store.canUndo).toBe(false);
    expect(app.fit.result).toBeNull();
  });

  it("keeps late MD results out of the cleared project", async () => {
    await openSynthetic();
    const l = late<unknown>();
    app.engine = { ...engine(), trajectory: () => l.job };
    app.uiso = { table: { rows: [], warnings: [] }, cuts: [], runs: [] } as unknown as typeof app.uiso;
    const run = cmds.reg.run("apply_md_uiso");
    const project = structuredClone(app.store.project);
    await ok("clear");
    const empty = app.store.project;
    l.finish({ project, applied: { phase: "", sites: [], followers: [], warnings: [] } });
    expect(await run).toMatchObject({ ok: false });
    expect(app.store.project).toBe(empty);

    file("a.gro", "");
    file("a.xtc", "");
    app.trajectories.push({ id: "t1", file: new File([""], "a.xtc"), topology: new File([""], "a.gro"), index: null } as unknown as (typeof app.trajectories)[number]);
    await openSynthetic();
    const m = late<unknown>();
    app.engine = { ...engine(), trajectory: () => m.job };
    const uiso = cmds.reg.run("md_uiso", { trajectories: ["t1"] });
    await ok("clear");
    m.finish({ table: { rows: [], frames: 0, warnings: [] }, replicates: [], cuts: [] });
    expect(await uiso).toMatchObject({ ok: false });
    expect(app.uiso).toBeNull();
    expect(app.mdRun).toBeNull();

    const i = late<unknown>();
    app.engine = { ...engine(), trajectory: () => i.job };
    file("b.xtc", "");
    const load = cmds.reg.run("load_trajectory", { file: "b.xtc" });
    await new Promise((r) => setTimeout(r));
    expect(app.mdRun).not.toBeNull();
    await ok("clear");
    i.finish([{ frames: [], cut: null }]);
    expect(await load).toMatchObject({ ok: false });
    expect(app.trajectories).toEqual([]);
  });
});

describe("pseudo atoms", () => {
  it("replace the guests, keep the pattern, drop flags of renumbered atoms, and undo", async () => {
    app.engine = engine();
    app.store.replace("open", parseProject(start));
    const was = app.store.project;
    Object.defineProperty(app, "fresh", { value: true });
    app.fit.result = { rwp: 5, occupancy: { cages: [{ phase: "sI-CH4", cage: "SC", theta: 0.8, sigma: 0.01 }] } } as unknown as FitResult;
    await ok("set_refine", { name: "0::a", on: true });
    await ok("set_refine", { name: "0::AUiso:0", on: true });
    await ok("use_pseudo_atoms", { which: "guests" });
    const now = app.store.project;
    expect(now.phases[0].atoms.filter((a) => a.type === "Me")).toHaveLength(2);
    expect(now.phases[0].atoms.length).toBeLessThan(was.phases[0].atoms.length);
    expect(now.histogram.data).toEqual(was.histogram.data);
    expect(now.refine).toEqual(["0::a"]);
    expect(now.constraints.length).toBeGreaterThan(0);
    expect(app.baseline).toMatchObject({ rwp: 5 });
    expect(await cmds.reg.run("use_pseudo_atoms", { which: "guests" })).toMatchObject({ ok: false });
    await ok("undo");
    expect(app.store.project.phases[0].atoms).toEqual(was.phases[0].atoms);
  });
});

describe("a phone", () => {
  it("shows and compares, and refuses fits and the agent", async () => {
    small = true;
    app.engine = engine();
    app.store.replace("open", parseProject(start));
    expect(cmds.reg.available("run_fit")).toBe("phoneNotice");
    expect(await cmds.reg.run("run_fit", {})).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(cmds.reg.available("set_overlay")).toBeNull();
  });
});

describe("a fit", () => {
  it("needs data and a phase, and says which", async () => {
    expect(await cmds.reg.run("run_fit")).toMatchObject({ ok: false, error: { code: "unavailable", message: en.whyNoData } });
    file("syn.csv", data);
    await ok("load_data", { file: "syn.csv" });
    expect(await cmds.reg.run("run_fit")).toMatchObject({ ok: false, error: { code: "unavailable", message: en.whyNoPhase } });
  });

  it("recovers the occupancies of the synthetic pattern and keeps the pattern", async () => {
    await openSynthetic();
    const pts = app.store.project.histogram.data.points;
    const r = (await ok("run_fit", { recipe: "hydrate_default" }, "agent")) as unknown as { rwp: number; converged: boolean };
    expect(r.converged).toBe(true);
    expect(r.rwp).toBeLessThan(5);
    const theta = app.fit.result!.occupancy.cages.map((c) => [c.cage, c.theta]);
    expect(theta[0][1]).toBeCloseTo(0.8, 1);
    expect(theta[1][1]).toBeCloseTo(0.95, 1);
    expect(app.store.project.histogram.data.points).toBe(pts);
    expect(app.store.project.last_fit?.rwp).toBe(r.rwp);
    expect(app.fresh).toBe(true);
    expect(app.calculated!.x.length).toBeGreaterThan(100);
    expect((app.store.project.refine ?? []).length).toBeGreaterThan(0);
    const sigmas = (await ok("get_parameters", { filter: "0::a" }) as unknown as { name: string; sigma: number }[]).find((q) => q.name === "0::a");
    expect(sigmas!.sigma).toBeGreaterThan(0);
    await ok("set_parameter", { name: ":0:Scale", value: 2 });
    expect(app.fresh).toBe(false);
  }, 60_000);

  it("runs the checked structure routine unless another recipe is chosen, and the staged recipe on time of flight", async () => {
    await openSynthetic();
    expect([app.recipeChoice, app.recipe]).toEqual([null, "structure"]);
    expect((await ok("set_recipe", {})) as unknown).toMatchObject({ recipe: "structure" });
    await ok("run_fit", {});
    // The default gives a verdict and the occupancies of the synthetic pattern.
    expect(app.fit.run!.recipe).toBe("structure");
    expect(app.fit.result!.checked?.status).toMatch(/^(stable_candidate|needs_review)$/);
    const theta = app.fit.result!.occupancy.cages.map((c) => c.theta);
    expect(theta[0]).toBeCloseTo(0.8, 1);
    expect(theta[1]).toBeCloseTo(0.95, 1);
    // A choice stays, and comes first in the list the page shows.
    await ok("set_recipe", { recipe: "hydrate_default" });
    expect([app.recipeChoice, app.recipe]).toEqual(["hydrate_default", "hydrate_default"]);
    const { RECIPES } = await import("../app");
    expect(RECIPES[0]).toBe("structure");
    // The checked routines are for constant wavelength: a time-of-flight pattern starts with the staged recipe.
    app.recipeChoice = null;
    const p = structuredClone(app.store.project);
    p.histogram.instrument.tof = (JSON.parse(tofStart) as Project).histogram.instrument.tof;
    app.store.replace("tof", p);
    expect(app.recipe).toBe("hydrate_default");
  }, 60_000);

  it("saves the reflections, a powder CIF and the Bragg R factors of a fit", async () => {
    await openSynthetic();
    await ok("run_fit", {});
    await ok("export_reflections");
    const csv = (await blobs.get("syn_si_ch4_reflections.csv")!.text()).trim().split("\n");
    expect(csv[0]).toBe("phase,h,k,l,multiplicity,d,two_theta,f2_obs,f2_calc");
    expect(csv.length).toBeGreaterThan(50);
    await ok("export_powder_cif");
    const cif = await blobs.get("syn_si_ch4_powder.cif")!.text();
    for (const key of ["_pd_proc_ls_prof_wR_factor", "_pd_meas_2theta_scan", "_refine_ls_R_F_factor", "_refln_F_squared_meas", "_atom_site_label", "_pd_phase_mass_%"]) expect(cif, key).toContain(key);
    expect(cif.match(/^data_/gm)).toHaveLength(1 + app.store.project.phases.length);
    // Rwp of the file is that of the fit, as a fraction.
    const wr = Number(/_pd_proc_ls_prof_wR_factor (\S+)/.exec(cif)![1]);
    expect(100 * wr).toBeCloseTo(app.fit.result!.rwp, 1);
    await ok("export_results", { format: "json" });
    const r = JSON.parse(await blobs.get("syn_si_ch4_results.json")!.text()) as ResultsReport;
    const ph = r.fit!.phases[0];
    expect(ph.reflections).toBe(csv.length - 1);
    expect(ph.r_f).toBeGreaterThan(0);
    expect(ph.r_f).toBeLessThan(25);
    expect(ph.r_f2).toBeGreaterThan(0);
    await ok("export_results", { format: "md" });
    expect(await blobs.get("syn_si_ch4_results.md")!.text()).toContain("RF (%)");
  }, 60_000);

  it("keeps the limits and the profile source in the project", async () => {
    await openSynthetic();
    expect(await ok("set_limit", { name: "guest_uiso", max: 0.035 })).toMatchObject({ limits: { guest_uiso: { min: 0, max: 0.035, warn: 0.15 }, size: { max: 9.99 } } });
    await ok("set_limit", { name: "host_shift_max", max: 0.3 });
    expect(app.store.project.limits).toEqual({ guest_uiso: { min: 0, max: 0.035, warn: 0.15 }, host_shift_max: 0.3 });
    expect(await cmds.reg.run("set_limit", { name: "size", min: 20 })).toMatchObject({ ok: false, error: { message: "min 20 must be below max 9.99" } });
    expect(await cmds.reg.run("set_limit", { name: "size" })).toMatchObject({ ok: false });
    for (const bad of [{ name: "host_shift_max", max: -1 }, { name: "host_h_uiso", max: 0 }, { name: "guest_uiso", warn: -0.1 }, { name: "size", min: -1 }, { name: "host_shift_max", max: 0.3, warn: 1 }])
      expect(await cmds.reg.run("set_limit", bad), JSON.stringify(bad)).toMatchObject({ ok: false });
    expect(app.store.project.limits).toEqual({ guest_uiso: { min: 0, max: 0.035, warn: 0.15 }, host_shift_max: 0.3 });
    expect(await cmds.reg.run("set_limit", { name: "nothing", max: 1 })).toMatchObject({ ok: false, error: { code: "invalid_args" } });
    // The engine reads what the page wrote.
    expect(app.engine!.normalize(app.store.toJson()).limits).toMatchObject({ guest_uiso: { max: 0.035 }, host_shift_max: 0.3 });
    await ok("set_limit", { reset: true });
    expect(app.store.project.limits).toBeUndefined();

    await ok("set_profile_source", { source: "sample-derived" });
    expect(app.store.project.histogram.profile_source).toBe("sample-derived");
    expect(app.engine!.normalize(app.store.toJson()).histogram.profile_source).toBe("sample-derived");
    await ok("export_instprm");
    expect(saved).toEqual(["syn_si_ch4_sample-derived.instprm"]);
    expect(wasm.export_instprm(app.store.toJson())).toContain("NOT a calibrated instrument profile");
    await ok("set_profile_source", { source: "instrument" });
    expect(wasm.export_instprm(app.store.toJson())).not.toContain("NOT a calibrated");

    small = true;
    for (const id of ["set_limit", "set_profile_source", "set_recipe", "run_fit"]) expect(cmds.reg.available(id), id).toBe("phoneNotice");
  });

  it("runs a checked routine and shows its status, held blocks and background", async () => {
    await openSynthetic();
    // The profile the pattern was simulated with; the start file's is off on purpose.
    app.store.edit("profile", (p) => void Object.assign(p.histogram.instrument, { U: 3, V: -3, W: 5, X: 0.5, Y: 4 }));
    await ok("set_limit", { name: "guest_uiso", max: 0.035 });
    await ok("set_recipe", { recipe: "structure" });
    const r = (await ok("run_fit", {}, "agent")) as unknown as { status: string; held: { code: string }[]; warnings: string[]; background: { flags: string[] } };
    expect(r.status).toBe("needs_review");
    expect(r.held.map((h) => h.code)).toContain("guest_uiso_max");
    expect(Array.isArray(r.warnings) && Array.isArray(r.background.flags)).toBe(true);
    const guests = app.store.project.phases[0].atoms.filter((a) => a.type === "C");
    expect(Math.max(...guests.map((a) => a.uiso ?? 0))).toBeLessThanOrEqual(0.035);
    expect(app.store.project.histogram.background.coeffs).toHaveLength(36);
    expect(app.calculated!.bkg0).toHaveLength(app.calculated!.x.length);
    expect(app.log.some((l) => l.level === "warn" && l.text.startsWith("Held "))).toBe(true);
    expect(app.fit.events.some((e) => e.kind === "step")).toBe(true);

    const { textOf } = await import("../ui/vdom");
    const { fitView, resultsView } = await import("../views/fit");
    const { inspectView } = await import("../views/inspect");
    const { plotModel } = await import("../views/plot");
    const ctx = { app, reg: cmds.reg };
    const results = textOf(resultsView(ctx));
    // A stage the routine undid has no Rwp of its own.
    expect(app.fit.result!.stages.some((s) => !Number.isFinite(s.rwp))).toBe(true);
    for (const view of [results, textOf(fitView(ctx))]) expect(view).not.toContain("NaN");
    for (const text of [en.stReview, en.reHeld, "guest_uiso_max", en.reCheck, en.psInstrument, "U 3, V -3, W 5, X 0.5, Y 4", en.reShowBkg]) expect(results).toContain(text);
    for (const text of [en.recipeIdentify, en.fiQuantifyNote, en.fiStructureNote, en.fiRoutineNote]) expect(textOf(fitView(ctx))).toContain(text);
    app.selected = "project";
    expect(textOf(inspectView(ctx))).toContain(en.inLimits);
    const curveIds = () => plotModel(app, () => null).series.map((s) => s.id);
    expect(curveIds()).toEqual(["obs", "calc", "bkg", "diff"]);

    // Agreement factors, the correlation matrix and the grouped histogram settings.
    const fit = app.fit.result!;
    for (const text of [en.reRwp, en.reRp, en.reRexp, en.reChi2, en.reGof, en.defRexp, en.reHeldHelp, en.reStatusHelp]) expect(results).toContain(text);
    expect(fit.chi2).toBeCloseTo((fit.rwp / fit.r_exp) ** 2, 9);
    const { covarianceView } = await import("../views/fit");
    const cov = (await ok("show_covariance")) as unknown as { values: number; names: string[]; strongest: { r: number }[] };
    expect(app.bottom).toBe("covariance");
    expect(cov.values).toBe(fit.correlation.names.length);
    expect(cov.strongest.every((p, i, all) => Math.abs(p.r) >= 0.5 && (i === 0 || Math.abs(all[i - 1].r) >= Math.abs(p.r)))).toBe(true);
    for (const text of [en.coTitle, en.coSave, fit.correlation.names[0]]) expect(textOf(covarianceView(ctx))).toContain(text);
    await ok("export_covariance");
    expect(saved[saved.length - 1]).toMatch(/_correlation\.csv$/);
    app.selected = "histogram";
    const histogram = textOf(inspectView(ctx));
    const at = [en.hgLimits, en.hgBackground, en.hgInstrument, en.hgSample].map((title) => histogram.indexOf(title));
    expect(at.every((v, i) => v >= 0 && (i === 0 || v > at[i - 1]))).toBe(true);
    app.selected = "project";

    // Each plot command changes what is drawn and leaves the curve ids alone.
    const drawn = () => JSON.stringify(plotModel(app, () => null).series.map((s) => s.y.slice(0, 40)));
    const linear = drawn();
    for (const scale of ["sqrt", "log"] as const) {
      await ok("set_plot_scale", { scale });
      expect(plotModel(app, () => null).yScale).toBe(scale);
      expect(drawn()).not.toBe(linear);
      expect(curveIds()).toEqual(["obs", "calc", "bkg", "diff"]);
    }
    await ok("set_plot_scale", { scale: "linear" });
    expect(drawn()).toBe(linear);
    await ok("set_plot_diff", { diff: "weighted" });
    const weighted = plotModel(app, () => null);
    expect(weighted.weighted && weighted.series[3].label === en.plWeighted && drawn() !== linear).toBe(true);
    expect(curveIds()).toEqual(["obs", "calc", "bkg", "diff"]);
    await ok("set_plot_diff", { diff: "plain" });
    expect(plotModel(app, () => null).cumulative).toBeNull();
    await ok("toggle_cumulative_chi2");
    const cum = plotModel(app, () => null).cumulative!.filter((v): v is number => v !== null);
    expect(cum[cum.length - 1]).toBeCloseTo(1, 12);
    expect(cum.every((v, i) => i === 0 || v >= cum[i - 1])).toBe(true);
    expect(curveIds()).toEqual(["obs", "calc", "bkg", "diff"]);
    await ok("toggle_cumulative_chi2");
    await ok("set_plot_preset", { preset: "gsas" });
    expect(app.settings.preset).toBe("gsas");
    expect(curveIds()).toEqual(["obs", "calc", "bkg", "diff"]);
    expect(plotModel(app, () => null).rows[0].hkl![0].hkl).toHaveLength(3);
    await ok("set_plot_preset", { preset: "brand" });
    app.bottom = "log";
    await ok("reset_layout");
    expect([layoutResets > 0, app.view, app.side, app.bottom]).toEqual([true, "plot", "inspect", "results"]);

    await ok("show_view", { plot: "background" });
    expect(plotModel(app, () => null).series.map((s) => s.id)).toEqual(["obs", "bkg0", "bkg", "obs_bkg"]);
    small = true;
    expect(textOf(inspectView(ctx))).not.toContain(en.inLimits);
  }, 240_000);

  it("saves the results with their provenance as CSV, JSON and Markdown, and reads the same back", async () => {
    await openSynthetic();
    expect(await cmds.reg.run("export_results")).toMatchObject({ ok: false, error: { code: "unavailable", message: en.whyNoResult } });
    expect(await ok("get_results")).toMatchObject({ fit: null, series: null, provenance: { program: "CLAVISXRD", version: wasm.version(), recipe: null, limits: null } });
    app.store.edit("profile", (p) => void Object.assign(p.histogram.instrument, { U: 3, V: -3, W: 5, X: 0.5, Y: 4 }));
    await ok("set_limit", { name: "guest_uiso", max: 0.035 });
    await ok("set_refine_background", { on: true });
    const before = Date.now();
    const fit = (await ok("run_fit", { recipe: "structure" }, "agent")) as unknown as { rwp: number; status: string; held: { code: string }[] };
    // Switches changed after the fit are not the ones it ran with.
    await ok("set_refine_background", { on: false });
    await ok("set_hold_guest_uiso", { on: true });

    expect(await ok("export_results")).toEqual({ file: "syn_si_ch4_results.csv" });
    expect(await ok("export_results", { format: "json" }, "agent")).toEqual({ file: "syn_si_ch4_results.json" });
    expect(await ok("export_results", { format: "md" })).toEqual({ file: "syn_si_ch4_results.md" });
    expect((await cmds.reg.run("export_results", { format: "pdf" })).ok).toBe(false);
    const r = JSON.parse(await blobs.get("syn_si_ch4_results.json")!.text()) as ResultsReport;
    const result = app.fit.result!;
    expect(r.fit!.r_factors).toEqual({ rwp: result.rwp, rp: result.rp, r_exp: result.r_exp, chi2: result.chi2, gof: result.gof, chisq: result.chisq, nobs: result.nobs });
    expect(r.fit!.r_factors.rwp).toBe(fit.rwp);
    expect(r.fit!.verdict).toEqual({ status: "needs_review", text: "needs review" });
    expect(r.fit!.held).toEqual(result.checked!.held);
    expect(r.fit!.held.map((x) => x.code)).toContain("guest_uiso_max");
    expect(r.fit!.held.every((x) => x.stage && x.code && x.reason)).toBe(true);
    // The cell of the cubic phase with one σ; θ and the hydration number as the fit gave them.
    const ph = r.fit!.phases[0];
    expect(ph.cell).toEqual(result.project.phases[0].cell);
    expect(ph.cell_sigma[0]).toBeGreaterThan(0);
    expect(ph.cell_sigma).toEqual([ph.cell_sigma[0], ph.cell_sigma[0], ph.cell_sigma[0], null, null, null]);
    expect(ph.hydration_number).toBe(result.occupancy.hydration[0].number);
    expect(r.fit!.occupancy.map((c) => [c.cage, c.theta, c.sigma])).toEqual(result.occupancy.cages.map((c) => [c.cage, c.theta, c.sigma]));
    // Every isotropic atom has a row; the host oxygens and hydrogens follow O1 by the routine's own equations.
    expect(r.fit!.uiso.map((u) => u.atom)).toEqual(result.project.phases[0].atoms.map((a) => a.label));
    const source = Object.fromEntries(r.fit!.uiso.map((u) => [u.atom, u.source]));
    expect([source.O1, source.O4, source.H11]).toEqual(["refined", "tied", "tied"]);
    expect(r.fit!.uiso.find((u) => u.atom === "O1")!.sigma).toBeGreaterThan(0);
    expect(r.fit!.uiso.find((u) => u.atom === "SMC")!.site).toBe("SC");
    expect(r.provenance).toMatchObject({
      program: "CLAVISXRD", version: wasm.version(), project: "syn_si_ch4", recipe: "structure", switches: { refine_background: true }, options: { refine_background: true }, max_cycles: null, standard: null, pose_search: null,
      limits: { guest_uiso: { min: 0, max: 0.035, warn: 0.15 }, host_shift_max: 0.5 }, instrument_type: "PXC", radiation: "X-ray", wavelength: result.project.histogram.instrument.lam, two_theta_limits: result.project.histogram.limits, tof_limits: null, profile_source: "instrument",
    });
    expect(r.provenance.switches).toEqual({ refine_background: true });
    expect(r.provenance.data_file).toBe(app.store.project.histogram.data.path ?? null);
    for (const at of [r.provenance.fit_started!, r.provenance.fit_finished!, r.provenance.exported]) expect(Date.parse(at)).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(r.provenance.fit_finished!)).toBeGreaterThanOrEqual(Date.parse(r.provenance.fit_started!));

    // The agent reads the same report: one builder for the file and for get_results.
    const got = (await ok("get_results", {}, "agent")) as unknown as { fit: Record<string, unknown>; series: unknown; provenance: Record<string, unknown> };
    expect(got.fit).toMatchObject({ ...r.fit!.r_factors, status: "needs_review", verdict: "needs review", held: r.fit!.held, notes: r.fit!.notes, unexplained: r.fit!.unexplained, profile_source: "instrument", phases: r.fit!.phases, uiso: r.fit!.uiso, not_refined: [] });
    expect({ ...got.provenance, exported: "" }).toEqual({ ...r.provenance, exported: "" });
    expect(got.series).toBeNull();

    const csv = (await blobs.get("syn_si_ch4_results.csv")!.text()).trimEnd().split("\n");
    expect(csv[0]).toBe(CSV_HEAD.join(","));
    expect(csv).toContain(`r_factors,,,Rwp,${result.rwp},,%,,`);
    expect(csv).toContain(`r_factors,,,Rexp,${result.r_exp},,%,,`);
    expect(csv).toContain("status,,,verdict,needs_review,,,,needs review");
    expect(csv).toContain(`cell,sI-CH4,,a,${ph.cell[0]},${ph.cell_sigma[0]},Å,,`);
    expect(csv.filter((l) => l.startsWith("held,")).length).toBe(r.fit!.held.length);
    expect(csv).toContain(`provenance,,,version,${wasm.version()},,,,`);
    expect(csv).toContain("provenance,,switches,refine_background,true,,,,");
    expect(csv).toContain("provenance,,,pose_search,,,,,");
    const md = await blobs.get("syn_si_ch4_results.md")!.text();
    expect(md).toContain("Status: needs review");
    expect(md).toContain("guest_uiso_max");
    expect(md).toMatch(/\| sI-CH4 \| P m -3 n \| \d+\.\d+\(\d+\) \|/);

    // The Export tab and the palette offer the three formats; a part of the results is not the project saved.
    const { RIBBON } = await import("../ribbon");
    expect(RIBBON.export.flatMap((g) => g.items).some((it) => "menu" in it && it.menu === "export_results")).toBe(true);
    expect(cmds.reg.get("export_results")!.entries!(app).map((e) => e.args)).toEqual([{ format: "csv" }, { format: "json" }, { format: "md" }]);
    expect(cmds.reg.tools().map((x) => x.name)).toContain("export_results");

    // Another pattern or project takes the result away, and the file with it.
    file("again.json", JSON.stringify(app.store.project));
    await ok("open_project", { file: "again.json" });
    expect(await cmds.reg.run("export_results")).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await ok("get_results")).toMatchObject({ fit: null, provenance: { recipe: null, switches: null, fit_started: null } });
  }, 240_000);

  it("marks a Uiso the MD table holds as from MD, until another project is opened", async () => {
    await openSynthetic();
    app.store.edit("profile", (p) => void Object.assign(p.histogram.instrument, { U: 3, V: -3, W: 5, X: 0.5, Y: 4 }));
    const real = app.engine!;
    const at = app.store.project.phases[0].atoms.findIndex((a) => a.label === "LMC");
    // The engine's answer to the MD table: the value set and one hold row.
    app.engine = {
      ...real,
      trajectory: (job) => {
        const p = JSON.parse((job as unknown as { project: string }).project) as Project;
        p.phases[0].atoms[at].uiso = 0.05;
        p.constraints.push({ kind: "hold", vars: [`0::AUiso:${at}`], mults: [1] });
        return { cancel() {}, done: Promise.resolve({ project: p, applied: { phase: "sI-CH4", sites: ["LMC"], followers: [], warnings: [] } }) };
      },
    };
    app.uiso = { table: { rows: [] } as never, cuts: [], runs: [] };
    // The mode goes to the engine as asked: a window of ±50 % for limit, nothing held for start.
    const sent: unknown[] = [];
    const stub = app.engine!;
    app.engine = { ...stub, trajectory: (job, on) => (sent.push((job as { options?: unknown }).options), stub.trajectory(job, on)) };
    expect(await ok("apply_md_uiso", { mode: "limit" })).toMatchObject({ mode: "limit" });
    expect(app.uisoApplied).toBeNull();
    await ok("undo");
    await ok("apply_md_uiso", { mode: "limit", width: 0.2 });
    await ok("undo");
    await ok("apply_md_uiso", { mode: "start" });
    expect(app.uisoApplied).toBeNull();
    await ok("undo");
    expect(await cmds.reg.run("apply_md_uiso", { mode: "start", width: 0.2 })).toMatchObject({ ok: false, error: { message: "width belongs to mode limit" } });
    await ok("apply_md_uiso");
    expect(sent).toEqual([{ mode: "limit", width: { relative: 0.5 } }, { mode: "limit", width: { relative: 0.2 } }, { mode: "start" }, { mode: "hold" }]);
    expect(app.log.map((l) => l.text)).toEqual(expect.arrayContaining([en.logUisoLimited.replace("{sites}", "LMC").replace("{width}", "20"), en.logUisoStarted.replace("{sites}", "LMC")]));
    expect(app.uisoApplied).toEqual({ phase: "sI-CH4", sites: ["LMC"] });
    app.engine = real;
    await ok("run_fit", { recipe: "structure" });
    await ok("export_results", { format: "json" });
    const r = JSON.parse(await blobs.get("syn_si_ch4_results.json")!.text()) as ResultsReport;
    expect(r.fit!.uiso.find((u) => u.atom === "LMC")).toMatchObject({ uiso: 0.05, sigma: null, source: "MD", site: "LC" });
    expect(r.fit!.uiso.find((u) => u.atom === "SMC")!.source).toBe("refined");
    file("again.json", JSON.stringify(app.store.project));
    await ok("open_project", { file: "again.json" });
    expect(app.uisoApplied).toBeNull();
  }, 240_000);

  it("marks the peaks a missing phase leaves", async () => {
    const p = JSON.parse(readFileSync(new URL("../../../fixtures/golden/refine/syn_two_phase/start.json", import.meta.url), "utf8"));
    Object.assign(p.histogram.instrument, { U: 3, V: -3, W: 5, X: 0.5, Y: 4 });
    p.histogram.data.points = wasm.parse_experimental(readFileSync(new URL("../../../fixtures/golden/refine/syn_two_phase/data.csv", import.meta.url), "utf8"));
    file("two.json", JSON.stringify(p));
    await ok("open_project", { file: "two.json" });
    const r = (await ok("run_fit", { recipe: "quantify" }, "agent")) as unknown as { weight_fractions: { phase: string; fraction: number }[]; unexplained: unknown[] };
    expect(r.weight_fractions.map((w) => w.phase)).toEqual(["sI-CH4", "Ih"]);
    expect(r.weight_fractions[0].fraction).toBeCloseTo(0.97, 1);
    expect(r.unexplained).toEqual([]);
    const { plotModel } = await import("../views/plot");
    expect(plotModel(app, () => null).rows.map((x) => x.label)).toEqual(["sI-CH4", "Ih"]);
    app.calculated!.unexplained = [22.8];
    expect(plotModel(app, () => null).rows.map((x) => x.label)).toEqual(["sI-CH4", "Ih", en.plUnexplained]);
  }, 240_000);

  it("varies only the flagged parameters", async () => {
    await openSynthetic();
    const start = structuredClone(app.store.project);
    app.store.edit("no flags", (p) => void (p.refine = []));
    expect(await cmds.reg.run("run_fit", { recipe: "flagged" })).toMatchObject({ ok: false, error: { code: "failed", message: "no parameter is flagged for refinement" } });
    await ok("set_refine", { name: ":0:Back;0", on: true });
    await ok("set_refine", { name: ":0:Back;1", on: true });
    await ok("set_refine", { name: "0::a", on: true });
    expect(flaggedRecipe(app.store.project, 5).hold).toContain(":0:Back;2");
    await ok("run_fit", { recipe: "flagged" });
    const p = app.store.project;
    expect(p.histogram.background.coeffs[0]).not.toBe(start.histogram.background.coeffs[0]);
    expect(p.histogram.background.coeffs[2]).toBe(start.histogram.background.coeffs[2]);
    expect(p.phases[0].cell[0]).not.toBe(start.phases[0].cell[0]);
    expect(p.constraints).toEqual(start.constraints);
    expect(p.refine).toEqual([":0:Back;0", ":0:Back;1", "0::a"]);
    // A parameter with no recipe block (a guest's position) cannot be flagged; size and strain can.
    const guest = [...guestAtoms(p, 0)][0];
    expect(await cmds.reg.run("set_refine", { name: `0::Ax:${guest}`, on: true })).toMatchObject({ ok: false, error: { code: "failed" } });
    await ok("set_refine", { name: "0:0:Size;i", on: true });
    expect(flaggedRecipe(app.store.project, 5).recipe.stages[0].blocks).toContain("size");
  }, 60_000);

  it("runs the staged recipe on a time-of-flight pattern", async () => {
    const p = JSON.parse(tofStart);
    const rows = tofData.trim().split("\n").slice(1).map((l) => l.split(",").map(Number)).filter((r) => r[0] > 6000 && r[0] < 9000);
    p.histogram.data.points = { two_theta: rows.map((r) => r[0]), intensity: rows.map((r) => r[1]), sigma: rows.map((r) => r[2]) };
    p.histogram.limits = [6000, 9000];
    file("tof.json", JSON.stringify(p));
    await ok("open_project", { file: "tof.json" });
    await ok("run_fit");
    expect(app.fit.result!.stages.map((s) => s.stage)).toEqual(expect.arrayContaining(["lattice_scan", "sig-1", "final"]));
    expect(app.fit.result!.gof).toBeLessThan(1.5);
  }, 120_000);

  it("calculates without fitting", async () => {
    await openSynthetic();
    const r = (await ok("calculate")) as unknown as { rwp: number; points: number };
    expect(r.rwp).toBeGreaterThan(5);
    expect(app.calculated!.ticks[0].ticks.length).toBeGreaterThan(20);
  });

  it("removes a phase from its row in the tree", async () => {
    const { treeView } = await import("../views/tree");
    const { commandsIn } = await import("../ui/vdom");
    file("syn.csv", data);
    await ok("load_data", { file: "syn.csv" });
    await ok("add_phase", { structure: "sI-CH4" });
    const remove = commandsIn(treeView({ app, reg: cmds.reg })).filter((c) => c.id === "remove_phase");
    expect(remove).toEqual([{ id: "remove_phase", args: { phase: 0 } }]);
    await ok(remove[0].id, remove[0].args as Record<string, unknown>);
    expect(app.store.project.phases).toEqual([]);
    expect(commandsIn(treeView({ app, reg: cmds.reg })).some((c) => c.id === "remove_phase")).toBe(false);
  });

  it("starts from a pattern and a reference with its cages and constraints", async () => {
    file("syn.csv", data);
    await ok("load_data", { file: "syn.csv" });
    await ok("add_phase", { structure: "sI-CH4" });
    const p = app.store.project;
    expect(p.cages.map((g) => [g.cage, g.cages_per_cell, g.atoms.length])).toEqual([["SC", 2, 5], ["LC", 6, 5]]);
    expect(p.constraints.length).toBeGreaterThan(8);
    const r = (await ok("run_fit")) as unknown as { rwp: number };
    expect(r.rwp).toBeLessThan(30);
    expect(app.fit.result!.occupancy.cages.map((c) => c.cage)).toEqual(["SC", "LC"]);
    await ok("remove_phase", { phase: 0 });
    expect(app.store.project.constraints).toEqual([]);
    expect(app.store.project.cages).toEqual([]);
  }, 60_000);
});

describe("a new phase of a reference", () => {
  const theta = (p: Project) =>
    p.cages.map((g) => {
      const ph = p.phases.find((x) => x.name === g.phase)!;
      const first = ph.atoms.find((x) => x.label === g.atoms[0])!;
      return (first.occ * first.mult) / g.cages_per_cell;
    });

  it("starts with no cage above 1 and a Gaussian microstrain", async () => {
    for (const structure of ["sI-CH4", "sII-THF", "sH-Xe-NH"]) await ok("add_phase", { structure });
    const p = app.store.project;
    expect(theta(p)).toHaveLength(6);
    for (const t of theta(p)) expect(t).toBeLessThan(1 + 1e-9);
    // The full cages stay full: only the rounding of the file is taken out.
    expect(theta(p)[2]).toBeCloseTo(1, 9);
    await ok("build_phase", { framework: "sI" });
    const all = app.store.project.phases;
    expect(all).toHaveLength(4);
    expect(all.map((ph) => ph.mustrain)).toEqual(all.map(() => ({ model: "isotropic", value: 1000, mix: 0 })));
  });

  it("goes through a default fit and then the checked routines", async () => {
    await ok("load_sample", { name: "pure_THF_0026.dat" });
    await ok("add_phase", { structure: "sII-THF" });
    await ok("run_fit", { recipe: "hydrate_default" });
    // The value the guide shows.
    expect(app.fit.result!.rwp).toBeCloseTo(6.36, 1);
    const fitted = app.fit.result!.rwp;
    for (const recipe of ["quantify", "structure"]) {
      await ok("run_fit", { recipe });
      console.log(`${recipe} after a default fit: Rwp ${app.fit.result!.rwp.toFixed(3)} %, ${fitted.toFixed(3)} % before`);
      expect(app.fit.result!.checked!.status).toBe("needs_review");
      expect(app.fit.result!.rwp).toBeLessThan(8);
    }
  }, 120_000);
});

describe("cage occupancies in the results", () => {
  it("carry a warning above 1, and a phase that was not refined shows its start values as such", async () => {
    const { textOf } = await import("../ui/vdom");
    const { resultsView } = await import("../views/fit");
    const { setLang } = await import("../i18n");
    const shown = () => textOf(resultsView({ app, reg: cmds.reg }));
    await ok("load_sample", { name: "pure_THF_0026.dat" });
    await ok("add_phase", { structure: "sII-THF" });
    await ok("run_fit", { recipe: "hydrate_default" });
    const r = app.fit.result!;
    const cage = r.occupancy.cages[0];
    expect(cage.theta - 1).toBeGreaterThan(cage.sigma!);
    expect(cage.above_one).toBe(true);
    const says = (dict: typeof en) => dict.reAboveOne.split("{theta}")[1];
    try {
      expect(shown()).toContain(says(en));
      setLang("ko");
      expect(shown()).toContain(says(ko as typeof en));
    } finally {
      setLang("en");
    }
    expect(await ok("get_results")).toMatchObject({ fit: { not_refined: [], occupancy: { cages: [{ above_one: true }] } } });
    app.fit.result = { ...r, occupancy: { ...r.occupancy, cages: [{ ...cage, theta: 0.98, above_one: undefined }] } };
    expect(shown()).not.toContain(says(en));

    // What a checked routine reports for a phase under the weight limit.
    const label = en.reNotRefined.replace("{value} ", "");
    expect(shown()).not.toContain(label);
    const diagnostics = { over_subtraction: 0, under_subtraction: 0, peak_free_points: 0, absorbed: [], flags: [] };
    app.fit.result = {
      ...app.fit.result,
      checked: { purpose: "structure", status: "needs_review", held: [], warnings: [], notes: [], profile_source: "instrument", fixed: [], background: { initial: [], updates: [], diagnostics }, unexplained: [], shares: [], minor_profile: [], minor_structure: ["sII-THF"], loops: 0, loop_end: "" },
    };
    expect(shown().split(label)).toHaveLength(1 + 4);
    expect(await ok("get_results")).toMatchObject({ fit: { not_refined: ["sII-THF"] } });
  }, 120_000);
});

describe("the tour", () => {
  const actions = () => tourActions(app, (id, args) => ok(id, args));

  it("goes from an empty page to a finished fit with its three actions", async () => {
    const a = actions();
    expect(await a.pattern()).toContain("pure_THF_0026.dat");
    expect(await a.phase()).toContain("THF");
    expect(app.store.project.phases).toHaveLength(1);
    const t0 = performance.now();
    const line = await a.fit();
    console.log(`tour fit (${TOUR_RECIPE}): ${line}, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    expect(line).toMatch(/Rwp \d+\.\d\d %/);
    expect(app.fit.result!.rwp).toBeLessThan(15);
    expect(app.fit.result!.stages.length).toBeGreaterThan(3);
  }, 120_000);

  it("opens the molecule builder with ethanol from SMILES and leaves the project as it was", async () => {
    const before = JSON.stringify(app.store.project);
    const line = await actions().molecule();
    expect(line).toBe(en.tourMolDone.replace("{formula}", "C2H6O").replace("{atoms}", "9"));
    expect(app.selected).toBe("molecule");
    expect(app.editor!.title).toBe("CCO");
    expect(JSON.stringify(app.store.project)).toBe(before);
  });

  it("optimizes ethanol in the builder, building it first when the builder is empty, and reports steps and energy", async () => {
    const before = JSON.stringify(app.store.project);
    const line = await actions().optimize();
    expect(app.editor!.title).toBe("CCO");
    expect(app.editor!.energy).not.toBeNull();
    const steps = app.editor!.last!.steps;
    const kj = (app.editor!.energy! * 4.184).toFixed(2);
    expect(line).toBe(en.tourMolOptDone.replace("{steps}", String(steps)).replace("{energy}", kj));
    expect(JSON.stringify(app.store.project)).toBe(before);
  });

  it("puts THF in the large cage, fits, then searches from the pose the fit left, and changes no pose", async () => {
    const line = await actions().search();
    const ph = app.store.project.phases[0];
    // The THF ring sII THF brought is taken out, so one THF sits in the large cage at a θ near 1.
    expect(ph.atoms.filter((x) => x.label.startsWith("Rb"))).toEqual([]);
    expect(app.store.project.cages.filter((g) => g.cage === "LC").map((g) => g.guest)).toEqual([TOUR_GUEST]);
    expect(guestRows(app.store.project, ph)[0].theta).toBeGreaterThan(0.95);
    expect(guestRows(app.store.project, ph)[0].theta).toBeLessThan(1.05);
    expect(app.fit.result!.converged).toBe(true);
    expect(guestRows(app.store.project, ph).map((g) => `${g.guest} ${g.cage}`)).toContain(`${TOUR_GUEST} LC`);
    expect(app.fit.result!.rwp).toBeLessThan(15);
    expect(app.search.options).toMatchObject({ start: "current" });
    const best = app.search.result!.ranked[0].rwp;
    expect(line).toBe(en.tourSearchDone.replace("{rwp}", best.toFixed(2)).replace("{n}", String(app.search.result!.ranked.length)));
    const before = JSON.stringify(app.store.project);
    await actions().search();
    expect(guestRows(app.store.project, ph).filter((g) => g.guest === TOUR_GUEST)).toHaveLength(1);
    expect(JSON.stringify(app.store.project)).toBe(before);
  }, 240_000);

  it("runs the fit from an empty page, loading what is missing, and adds nothing twice", async () => {
    const a = actions();
    await a.fit();
    expect(app.store.project.phases).toHaveLength(1);
    await a.phase();
    await a.pattern();
    expect(app.store.project.phases).toHaveLength(1);
  }, 120_000);
});

describe("files", () => {
  it("are named by agents, not chosen", async () => {
    expect(await cmds.reg.run("load_data", {}, "agent")).toMatchObject({ ok: false, error: { code: "failed" } });
    expect(await cmds.reg.run("load_data", { file: "none.xy" }, "agent")).toMatchObject({ ok: false, error: { message: expect.stringContaining("none.xy") } });
    expect(await ok("load_data")).toEqual({ loaded: null });
  });

  it("open by what their names end with", async () => {
    file("a.cif", cif);
    await ok("open_file", { file: "a.cif" });
    expect(app.cifs).toHaveLength(1);
    expect(cmds.pattern("cif:0")!.two_theta.length).toBeGreaterThan(100);
    file("a.instprm", cu1);
    await ok("open_file", { file: "a.instprm" });
    expect(app.store.project.histogram.instrument.type).toBe("PXC");
    file("t.instprm", pnt);
    await ok("open_file", { file: "t.instprm" });
    expect(app.store.project.histogram.instrument.tof!.difC).toBeGreaterThan(0);
    file("syn.gpx", bytes("golden/gpx/syn.gpx") as BlobPart);
    await ok("open_file", { file: "syn.gpx" });
    expect(app.store.project.phases).toHaveLength(2);
    file("x.docx", "");
    expect(await cmds.reg.run("open_file", { file: "x.docx" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("x.docx") } });
  });

  it("a detector image is integrated into the project", async () => {
    file("syn.tif", bytes("golden/image/syn.tif") as BlobPart);
    await ok("open_file", { file: "syn.tif" });
    expect(app.images[0].preview).toMatchObject({ width: 512, height: 512 });
    expect(await cmds.reg.run("integrate_image")).toMatchObject({ ok: false, error: { code: "unavailable", message: en.whyNoGeometry } });
    const cases = JSON.parse(readFileSync(new URL("../../../fixtures/golden/image/cases.json", import.meta.url), "utf8"));
    app.images[0].controls = cases.cases.syn_tilt.controls;
    await ok("set_image_controls", { outChannels: 1000 });
    const r = (await ok("integrate_image")) as unknown as { points: number };
    expect(r.points).toBeGreaterThan(500);
    const p = app.store.project.histogram;
    const top = p.data.points!.intensity.indexOf(Math.max(...p.data.points!.intensity));
    expect(p.data.points!.two_theta[top]).toBeCloseTo(9.5, 1);
    expect(p.instrument.lam).toBe(0.65);
    expect(app.store.project.histogram.data.points!.two_theta).toHaveLength(r.points);
  });

  it("samples open", async () => {
    await ok("load_sample", { name: "pure_THF_0026.dat" });
    expect(app.store.project.histogram.data.points!.two_theta.length).toBeGreaterThan(1000);
  });

  it("a sample asked for while the engine loads opens once it is ready, one load per sample", async () => {
    const ready = app.engine;
    app.engine = null;
    expect(cmds.reg.available("load_sample")).toBeNull();
    expect(cmds.reg.available("load_data")).toBe("whyEngine");
    let runs = 0;
    app.store.onChange(() => void runs++);
    const calls = ["pure_THF_0026.dat", "pure_THF_0026.dat", "sII_222.gro"].map((name) => cmds.reg.run("load_sample", { name }));
    expect(await Promise.race([...calls, new Promise((r) => setTimeout(() => r("waiting"), 50))])).toBe("waiting");
    app.engine = ready;
    app.engineStarted();
    expect((await Promise.all(calls)).map((r) => r.ok)).toEqual([true, true, true]);
    expect(app.store.project.histogram.data.points!.two_theta.length).toBeGreaterThan(1000);
    expect(runs).toBe(1);
    expect(app.shelf.has("sII_222.gro")).toBe(true);
  });

  it("a waiting sample fails with the reason when the engine does not start", async () => {
    app.engine = null;
    const before = app.store.toJson();
    const call = cmds.reg.run("load_sample", { name: "pure_THF_0026.dat" });
    app.engineError = "HTTP 404";
    app.engineStarted();
    expect(await call).toMatchObject({ ok: false, error: { code: "failed", message: expect.stringContaining("HTTP 404") } });
    expect(app.store.toJson()).toBe(before);
    expect(cmds.reg.available("load_sample")).toBe("whyEngine");
  });

  it("an instrument file is used even when the profile came from the sample", async () => {
    await openSynthetic();
    await ok("set_profile_source", { source: "sample-derived" });
    file("a.instprm", cu1);
    await ok("open_file", { file: "a.instprm" });
    expect(app.engine!.normalize(app.store.toJson()).histogram.profile_source ?? "instrument").toBe("instrument");
  });
});

describe("guests", () => {
  /** R22 in the large cage and N2 in the small cage of sI, on the pattern of that model. */
  async function openGuests() {
    const p = JSON.parse(guestTruth);
    p.histogram.data.points = wasm.parse_experimental(guestData);
    file("guests.json", JSON.stringify(p));
    await ok("open_project", { file: "guests.json" });
  }
  const rows = () => guestRows(app.store.project, app.store.project.phases[0]).map((g) => `${g.guest} ${g.cage} ${g.theta?.toFixed(2)}${g.full ? " full" : ""}`);
  const poseOf = (guest: string, cage: string) => app.engine!.guestPose(app.store.toJson(), "sI", guest, cage);
  const shift = (guest: string, cage: string) => Math.hypot(...poseOf(guest, cage).offset);
  const fails = async (id: string, args: Record<string, unknown>) => {
    const r = await cmds.reg.run(id, args);
    if (r.ok) throw new Error(`${id} ran`);
    return r.error.message;
  };

  it("are taken out and placed at a cage centre, keeping the pattern and the undo", async () => {
    await openGuests();
    const pts = app.store.project.histogram.data.points;
    const bodies = app.store.project.phases[0].bodies!.length;
    expect(rows().map((r) => r.slice(0, 6))).toEqual(["R22 LC", "N2 SC "]);
    expect(shift("R22", "LC")).toBeGreaterThan(0.3);
    await ok("remove_guest", { guest: "R22", cage: "LC" });
    expect(rows().map((r) => r.slice(0, 5))).toEqual(["N2 SC"]);
    expect(app.store.project.phases[0].bodies).toHaveLength(bodies - 1);
    const placed = await ok("place_guest", { molecule: "R22", cage: "LC", theta: 0.9 }, "agent");
    expect((placed.guests as { guest: string }[]).map((g) => g.guest).sort()).toEqual(["N2", "R22"]);
    expect(rows()).toContain("R22 LC 0.90");
    expect(shift("R22", "LC")).toBeLessThan(1e-9);
    expect(app.store.project.histogram.data.points).toBe(pts);
    expect(app.store.project.last_fit).toBeUndefined();
    await ok("undo");
    expect(rows().map((r) => r.slice(0, 5))).toEqual(["N2 SC"]);
    await ok("undo");
    expect(shift("R22", "LC")).toBeGreaterThan(0.3);
    expect(wasm.fit_create(app.store.toJson())).toBeGreaterThan(0);
  });

  it("refuse an occupancy above one, an unknown molecule and a cage the framework lacks, and change nothing", async () => {
    await openGuests();
    await ok("remove_guest", { guest: "R22", cage: "LC" });
    const before = app.store.project;
    expect(await fails("place_guest", { molecule: "R22", cage: "LC", theta: 1.2 })).toMatch(/R22_LC.*1\.2/);
    // The refusal counts the library and says where its names stand; it does not print them.
    const unknown = await fails("place_guest", { molecule: "C60", cage: "LC" });
    expect(unknown).toBe(`no molecule C60; there are ${app.engine!.guestMolecules().length} built-in guests; list_guests names them`);
    expect(unknown).not.toContain("CO2");
    expect(await fails("place_guest", { molecule: "R22", cage: "MC" })).toContain("MC");
    expect(await fails("place_guest", { molecule: "R22" })).toContain("hypothesis");
    expect(await fails("remove_guest", { guest: "Xe", cage: "LC" })).toContain("Xe");
    expect(app.store.project).toBe(before);
  });

  it("list what the loaded engine can place, and refuse an unknown molecule of a new phase without naming the library", async () => {
    await openGuests();
    const engineNames = app.engine!.guestMolecules().map((m) => m.name);
    const listed = (await ok("list_guests", {}, "agent")) as unknown as { count: number; built_in: number; project: number; guests: { name: string; source: string; formula: string }[] };
    expect(listed.guests.map((g) => g.name)).toEqual(engineNames);
    expect(listed).toMatchObject({ count: engineNames.length, built_in: engineNames.length, project: 0 });
    expect(listed.guests.find((g) => g.name === "R22")).toMatchObject({ source: "built-in", formula: "CHClF2" });
    // Every name of the list is one the engine places.
    for (const name of engineNames.slice(0, 8)) expect(wasm.mol_from_guest(app.molecules.find((m) => m.name === name)!), name).toBeTruthy();

    const refused = await cmds.reg.run("build_phase", { framework: "sII", name: "new", guests: [{ molecule: "THF", cage: "LC", theta: 1 }, { molecule: "C60", cage: "SC", theta: 1 }] });
    expect(refused).toMatchObject({ ok: false, error: { message: `no molecule C60; there are ${engineNames.length} built-in guests; list_guests names them` } });
    expect(app.builderError).toMatchObject({ field: "guest", row: 1 });
    expect(app.store.project.phases).toHaveLength(1);
  });

  it("take any molecule in any cage, start the form again, and say where a built-in geometry comes from", async () => {
    // An engine whose library carries formula and geometry source, as one built from guests.json does.
    const real = engine();
    app.engine = { ...real, guestMolecules: () => real.guestMolecules().map((m) => (m.name === "THF" ? { ...m, formula: "C4H8O", source: "a test source" } : m)) };
    await openGuests();
    await ok("remove_guest", { guest: "R22", cage: "LC" });
    const cell = [...app.store.project.phases[0].cell];
    await ok("guest_pick", { slot: "place", name: "THF" });
    await ok("guest_pick", { slot: "molecule", name: "Xe" });
    const placed = (await ok("place_guest", { molecule: "THF", cage: "LC", theta: 0.9 }, "agent")) as unknown as { guests: { guest: string }[] };
    // The list is no rule: THF goes into the large cage of this sI phase.
    expect(placed.guests.map((g) => g.guest)).toContain("THF");
    expect(Object.keys(placed)).toEqual(["guests"]);
    // The form starts again after it is sent: its list is back at its first line, another list keeps its choice.
    expect(app.guestPick).toEqual({ molecule: "Xe" });
    expect(app.store.project.phases[0].cell).toEqual(cell);
    expect((await ok("list_guests", { name: "THF" })).guests).toEqual([{ name: "THF", title: "tetrahydrofuran", formula: "C4H8O", atoms: 13, source: "built-in", geometry: "a test source" }]);

    // The Guests block of the phase shows the molecule chosen, in both languages.
    await ok("show_view", { select: "phase:0" });
    const { inspectView } = await import("../views/inspect");
    const { textOf } = await import("../ui/vdom");
    await ok("guest_pick", { slot: "place", name: "THF" });
    expect(textOf(inspectView({ app, reg: cmds.reg }))).toContain("Geometry: a test source");
    const { setLang } = await import("../i18n");
    setLang("ko");
    expect(textOf(inspectView({ app, reg: cmds.reg }))).toContain(ko.glGeometry.replace("{source}", "a test source"));
    setLang("en");
  });

  it("place a molecule too large for its cage all the same, with a warning that names the distance", async () => {
    await openGuests();
    const placed = (await ok("place_guest", { molecule: "NH", cage: "SC", theta: 0.3 })) as unknown as { guests: { guest: string; cage: string }[] };
    expect(placed.guests.some((g) => g.guest === "NH" && g.cage === "SC")).toBe(true);
    const warned = app.log.filter((l) => l.level === "warn").map((l) => l.text);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(/NH in cage SC: atom NH_SC_\w+ is \d\.\d\d Å from a host oxygen, nearer than .* Å, closer than a molecule sits; turn or move it, or run the pose search/);
    // A molecule that fits gives none.
    await ok("undo");
    app.log.length = 0;
    await ok("place_guest", { molecule: "CH4", cage: "SC", theta: 0.3 });
    expect(app.log.some((l) => l.level === "warn")).toBe(false);
  });

  it("say what replace took out, and warn when the old guest of a CIF phase is still there", async () => {
    const { inspectView } = await import("../views/inspect");
    /** Where the replace box of the form starts. */
    const box = (node: unknown): unknown => {
      if (!node || typeof node !== "object") return undefined;
      const v = node as { props?: Record<string, unknown>; kids?: unknown[] };
      if (v.props?.name === "replace") return v.props.defaultChecked;
      return (Array.isArray(node) ? node : (v.kids ?? [])).map(box).find((x) => x !== undefined);
    };
    const ctx = { app, reg: cmds.reg };
    await ok("add_phase", { structure: "sII-THF" });
    expect(box(inspectView(ctx))).toBe(true);
    const ring = app.store.project.cages[0].atoms.length;
    const args = { molecule: "THF", cage: "LC", theta: 1, replace: true };
    expect(await ok("place_guest", args, "agent")).toMatchObject({ removed: ring });
    expect(box(inspectView(ctx))).toBe(false);
    expect(app.log.some((l) => l.level === "info" && l.text === en.logGuestTaken.replace("{cage}", "LC").replace("{phase}", "sII-THF").replace("{n}", String(ring)))).toBe(true);
    expect(app.log.some((l) => l.level === "warn")).toBe(false);

    // The same structure from a file: its atoms belong to no cage.
    app.store.reset();
    file("mine.cif", thfCif);
    await ok("load_cif", { file: "mine.cif" });
    await ok("add_phase", { structure: app.cifs[0].id, framework: "sII" });
    const carbons = app.store.project.phases[0].atoms.filter((x) => x.type === "C").length;
    expect(await ok("place_guest", args, "agent")).toMatchObject({ removed: 0 });
    const warned = app.log.filter((l) => l.level === "warn").map((l) => l.text);
    // Two warnings: the new guest lies on the old one (its contact with the old guest's oxygen), and the old one is still there.
    expect(warned).toHaveLength(2);
    expect(warned[0]).toContain("closer than a molecule sits");
    expect(warned[1]).toContain(`but ${carbons} of its atoms are neither O nor H`);
    // The way out that the warning names.
    await ok("undo");
    await ok("add_cage", { phase: 0, cage: "LC", atoms: app.store.project.phases[0].atoms.filter((x) => x.label.startsWith("Rb")).map((x) => x.label) });
    expect(await ok("place_guest", args, "agent")).toMatchObject({ removed: ring });
    expect(app.store.project.phases[0].atoms.filter((x) => x.label.startsWith("Rb"))).toEqual([]);
    expect(await ok("place_guest", { molecule: "CH4", cage: "SC" }, "agent")).not.toHaveProperty("removed");
  });

  it("take the project's own molecules like the built-in ones, and open one named like a built-in as the project's own", async () => {
    const own = wasm.mol_to_guest((wasm.mol_from_smiles("CCO") as OptimizeResult).structure, "EtOHuff", "ethanol, UFF") as Molecule;
    const p = JSON.parse(guestTruth);
    p.histogram.data.points = wasm.parse_experimental(guestData);
    file("own.json", JSON.stringify({ ...p, molecules: [own] }));
    await ok("open_project", { file: "own.json" });
    expect(app.molecules.map((m) => m.name)).toContain("EtOHuff");
    await ok("remove_guest", { guest: "R22", cage: "LC" });
    await ok("place_guest", { molecule: "EtOHuff", cage: "LC", theta: 1 }, "agent");
    expect(rows()).toContain("EtOHuff LC 1.00");
    expect(JSON.parse(app.store.toJson()).molecules).toEqual([own]);
    await ok("build_phase", { framework: "sII", guests: [{ molecule: "EtOHuff", cage: "LC", theta: 0.8 }] }, "agent");
    expect(app.store.project.phases.map((ph) => ph.name)).toEqual(["sI", "sII"]);
    expect(app.store.project.cages.some((g) => g.phase === "sII" && g.guest === "EtOHuff")).toBe(true);
    expect(wasm.fit_create(app.store.toJson())).toBeGreaterThan(0);

    file("clash.json", JSON.stringify({ ...p, molecules: [{ ...own, name: "CO2" }] }));
    // A project's own molecule under a built-in name opens and stands for it; the log says so.
    app.log.length = 0;
    await ok("open_project", { file: "clash.json" });
    expect(app.log.filter((l) => l.level === "warn").map((l) => l.text)).toEqual([expect.stringContaining("molecule CO2 of this project has the name of a built-in guest")]);
    expect(app.guests.filter((g) => g.name === "CO2")).toEqual([expect.objectContaining({ source: "project", atoms: own.elements.length })]);
  });

  it("build a mixed model whose shared cage is full", async () => {
    await openGuests();
    await ok("remove_guest", { guest: "R22", cage: "LC" });
    await ok("remove_guest", { guest: "N2", cage: "SC" });
    expect(rows()).toEqual([]);
    await ok("place_guest", { hypothesis: "SC_LC" });
    expect(rows().sort()).toEqual(["N2 LC 0.20 full", "N2 SC 0.50", "R22 LC 0.80 full"]);
    expect(wasm.fit_create(app.store.toJson())).toBeGreaterThan(0);
  });

  it("search a start position with a seed, list the poses and use one", async () => {
    await openGuests();
    await ok("apply_pose", { guest: "R22", cage: "LC", from: "centre" });
    expect(shift("R22", "LC")).toBeLessThan(1e-9);
    const model = app.store.project;
    const args = { guest: "R22", cage: "LC", seed: 7, steps: 40, restarts: 1 };
    type Listed = { seed: number; done: number; of: number; cancelled: boolean; ranked: { rank: number; rwp: number; shift: number; reached: number }[] };
    const first = (await ok("search_pose", args, "agent")) as unknown as Listed;
    expect(first).toMatchObject({ seed: 7, done: 40, of: 40, cancelled: false });
    expect(first.ranked.length).toBeGreaterThan(0);
    expect(first.ranked[0]).toMatchObject({ rank: 0, reached: 1 });
    expect(app.search.step).toMatchObject({ done: 40, of: 40 });
    expect(app.search.running).toBeNull();
    expect(app.bottom).toBe("poses");
    expect(app.store.project).toBe(model);
    const again = (await ok("search_pose", args)) as unknown as Listed;
    expect(again.ranked).toEqual(first.ranked);

    const { textOf, commandsIn } = await import("../ui/vdom");
    const { validate } = await import("./schema");
    const { posesView } = await import("../views/data");
    const { inspectView } = await import("../views/inspect");
    const { fitView } = await import("../views/fit");
    const ctx = { app, reg: cmds.reg };
    app.selected = "phase:0";
    app.recipe = "structure";
    expect(textOf(posesView(ctx))).toContain(first.ranked[0].rwp.toFixed(3));
    expect(textOf(posesView(ctx))).toContain("R22 in LC of sI");
    expect(textOf(inspectView(ctx))).toContain("R22 in LC");
    const used = new Set<string>();
    for (const view of [posesView, inspectView, fitView])
      for (const cmd of commandsIn(view(ctx))) {
        used.add(cmd.id);
        if (typeof cmd.args !== "function") expect(validate(cmds.reg.get(cmd.id)!.args, cmd.args ?? {}), JSON.stringify(cmd)).toEqual([]);
      }
    for (const id of ["place_guest", "remove_guest", "search_pose", "apply_pose", "pose_from_md", "set_refine_orientation"]) expect(used, id).toContain(id);

    const applied = (await ok("apply_pose", { from: "search", rank: 0 })) as unknown as { applied: { guest: string; shift: number }[] };
    expect(applied.applied[0].guest).toBe("R22");
    expect(shift("R22", "LC")).toBeCloseTo(first.ranked[0].shift, 9);
    // What repeats the search is kept for the results file; a pose given by hand is not a search, and undo forgets it.
    expect(app.poseApplied).toEqual({ phase: "sI", guest: "R22", cage: "LC", seed: 7, steps: 40, restarts: 1, radius: 0.8, start: "centre", rank: 0, rwp: first.ranked[0].rwp, reached: 1 });
    await ok("undo");
    expect(app.poseApplied).toBeNull();
    await ok("apply_pose", { from: "search", rank: 0 });
    expect(app.poseApplied).toMatchObject({ seed: 7 });
    expect(await fails("apply_pose", { from: "search", rank: 99 })).toBe(en.whyNoPose);
    expect(await fails("apply_pose", { guest: "R22", cage: "LC", from: "md" })).toContain("R22");
    expect(await fails("apply_pose", { guest: "R22", cage: "LC" })).toContain("pose");
    await ok("apply_pose", { guest: "R22", cage: "LC", pose: { offset: [0.1, 0, 0], quaternion: [1, 0, 0, 0] } });
    expect(shift("R22", "LC")).toBeCloseTo(0.1, 9);
    expect(app.poseApplied).toBeNull();
    await ok("undo");
    await ok("undo");
    expect(app.store.project).toBe(model);

    // Another project of the same names must not take the poses of this one.
    await openGuests();
    expect(await fails("apply_pose", { from: "search", rank: 0 })).toBe(en.whyNoPose);
  }, 120_000);

  it("go on from the pose a guest has now: MD or a fit, then a search from there", async () => {
    await openGuests();
    const { textOf, commandsIn } = await import("../ui/vdom");
    const { posesView } = await import("../views/data");
    const { inspectView } = await import("../views/inspect");
    const ctx = { app, reg: cmds.reg };
    app.selected = "phase:0";
    const here = commandsIn(inspectView(ctx)).find((c) => c.id === "search_pose" && (c.args as { start?: string })?.start === "current");
    expect(here?.args).toMatchObject({ guest: "R22", cage: "LC", start: "current" });
    await ok("apply_pose", { guest: "R22", cage: "LC", pose: { offset: [0.3, 0, 0], quaternion: [1, 0, 0, 0] } });
    type Listed = { ranked: { rwp: number; shift: number; pose: { offset: number[] } }[] };
    const base = (await ok("search_pose", { guest: "R22", cage: "LC", steps: 10, restarts: 1, radius: 0 , start: "current" })) as unknown as Listed;
    const from = (await ok("search_pose", { guest: "R22", cage: "LC", seed: 3, steps: 40, restarts: 2, radius: 0.2, start: "current" })) as unknown as Listed;
    expect(app.search.options).toMatchObject({ start: "current", radius: 0.2 });
    expect(from.ranked[0].rwp).toBeLessThanOrEqual(base.ranked[0].rwp + 1e-9);
    for (const r of from.ranked) expect(Math.hypot(r.pose.offset[0] - 0.3, r.pose.offset[1], r.pose.offset[2])).toBeLessThanOrEqual(0.2 + 1e-9);
    expect(textOf(posesView(ctx))).toContain("from the current pose");
    const form = commandsIn(posesView(ctx)).find((c) => c.id === "search_pose");
    expect((form?.args as (f: Record<string, string>) => Record<string, unknown>)({ start: "centre", seed: "1", steps: "300", restarts: "4", radius: "0.8" })).toMatchObject({ start: "centre", guest: "R22" });
    expect(await fails("search_pose", { guest: "R22", cage: "LC", start: "middle" })).toContain("start");
  }, 120_000);

  it("stop a search and keep its best pose", async () => {
    await openGuests();
    const real = app.engine!;
    app.engine = {
      ...real,
      searchPose: (p, targets, options, on) => {
        const job = real.searchPose(p, targets, options, (e) => {
          on(e);
          if (e.type === "step" && e.done === 20) job.cancel();
        });
        return job;
      },
    };
    const r = (await ok("search_pose", { guest: "R22", cage: "LC", seed: 7, steps: 100, restarts: 2 })) as unknown as { done: number; cancelled: boolean; ranked: unknown[] };
    expect(r.cancelled).toBe(true);
    expect(r.done).toBeLessThanOrEqual(30);
    expect(r.ranked.length).toBeGreaterThan(0);
    expect(app.search.result!.cancelled).toBe(true);
    expect(cmds.reg.available("stop_search")).toBe("whyNoSearch");
  }, 120_000);

  it("ask for a trajectory before a pose from MD, and pass the orientation switch to the structure routine", async () => {
    await openGuests();
    expect(await fails("pose_from_md", {})).toBe(en.whyNoTraj);
    const sent: Recipe[] = [];
    const real = app.engine!;
    app.engine = { ...real, fit: (_p, recipe) => (sent.push(recipe), { cancel() {}, done: Promise.reject(new Error("not run here")) }) };
    await cmds.reg.run("run_fit", { recipe: "structure" });
    await ok("set_refine_orientation", { on: true });
    await cmds.reg.run("run_fit", { recipe: "structure" });
    await cmds.reg.run("run_fit", { recipe: "quantify" });
    expect(sent.map((r) => `${r.name} ${r.options?.refine_orientation ?? false}`)).toEqual(["structure false", "structure true", "quantify false"]);
    // The background switch is its own choice, off at first, and reaches the structure routine only.
    await ok("set_refine_orientation", { on: false });
    expect(app.refineBackground).toBe(false);
    expect(await ok("set_refine_background", { on: true })).toEqual({ refine_background: true });
    await cmds.reg.run("run_fit", { recipe: "structure" });
    await cmds.reg.run("run_fit", { recipe: "quantify" });
    expect(sent.slice(3).map((r) => `${r.name} ${r.options?.refine_background ?? false} ${r.options?.refine_orientation ?? false}`)).toEqual(["structure true false", "quantify false false"]);
    app.recipe = "structure";
    const { textOf, commandsIn } = await import("../ui/vdom");
    const { fitView } = await import("../views/fit");
    const panel = textOf(fitView({ app, reg: cmds.reg }));
    for (const part of [en.fiBackground, en.fiBackgroundHint, en.fiFullCage, en.fiFullCageHint]) expect(panel).toContain(part);
    // The full-cage switch is off at first and reaches the structure routine only.
    await ok("set_refine_background", { on: false });
    const from = sent.length;
    await cmds.reg.run("run_fit", { recipe: "structure" });
    expect(await ok("set_full_cage_at_one", { on: true })).toEqual({ full_cage_at_one: true });
    await cmds.reg.run("run_fit", { recipe: "structure" });
    await cmds.reg.run("run_fit", { recipe: "quantify" });
    expect(sent.slice(from).map((r) => `${r.name} ${r.options?.full_cage_at_one ?? false}`)).toEqual(["structure false", "structure true", "quantify false"]);
    await ok("set_full_cage_at_one", { on: false });
    small = true;
    expect(cmds.reg.available("set_full_cage_at_one")).toBe("phoneNotice");
    small = false;
    // The Uiso switch is off at first, is shown with the structure routine and reaches it alone.
    for (const part of [en.fiHoldUiso, en.fiHoldUisoHint]) expect(panel).toContain(part);
    const switches = () => commandsIn(fitView({ app, reg: cmds.reg })).map((c) => c.id);
    expect(switches()).toContain("set_hold_guest_uiso");
    app.recipe = "quantify";
    expect(switches()).not.toContain("set_hold_guest_uiso");
    app.recipe = "structure";
    expect(app.holdGuestUiso).toBe(false);
    const before = sent.length;
    await cmds.reg.run("run_fit", { recipe: "structure" });
    expect(await ok("set_hold_guest_uiso", { on: true })).toEqual({ hold_guest_uiso: true });
    await cmds.reg.run("run_fit", { recipe: "structure" });
    await cmds.reg.run("run_fit", { recipe: "quantify" });
    expect(sent.slice(before).map((r) => `${r.name} ${r.options?.hold_guest_uiso ?? false} ${r.options?.full_cage_at_one ?? false}`)).toEqual(["structure false false", "structure true false", "quantify false false"]);
    await ok("set_hold_guest_uiso", { on: false });
    small = true;
    expect(cmds.reg.available("set_hold_guest_uiso")).toBe("phoneNotice");
    small = false;
    small = true;
    expect(cmds.reg.available("set_refine_background")).toBe("phoneNotice");
    small = false;
    await ok("set_limit", { name: "guest_shift_max", max: 0.6 });
    expect(app.engine.normalize(app.store.toJson()).limits).toMatchObject({ guest_shift_max: 0.6 });
  });

  it("are not edited or searched on a phone", async () => {
    await openGuests();
    small = true;
    for (const id of ["place_guest", "remove_guest", "search_pose", "apply_pose", "pose_from_md", "set_refine_orientation"]) expect(cmds.reg.available(id), id).toBe("phoneNotice");
    expect(await fails("search_pose", { guest: "R22", cage: "LC" })).toBe(en.phoneNotice);
  });
});

describe("a series", () => {
  /** Rwp of the three patterns from the native test `series_session_runs_stops_and_resumes`. */
  const NATIVE = [5.635814354520038, 5.653449718050896, 7.209170315141381];
  const frame = (factor: number) => {
    const d = wasm.parse_experimental(robustData) as { two_theta: number[]; intensity: number[] };
    return d.two_theta.flatMap((x, i) => (i % 2 ? [] : [`${x},${d.intensity[i] * factor}`])).join("\n");
  };
  async function openRobust() {
    const p = JSON.parse(robustTruth);
    p.histogram.data.points = wasm.parse_experimental(robustData);
    file("robust.json", JSON.stringify(p));
    await ok("open_project", { file: "robust.json" });
    [1, 0.8, 1.25].forEach((f, k) => file(`f${k + 1}.csv`, frame(f)));
  }

  it("runs the routine of the single fit: both get the same switches", async () => {
    await openRobust();
    await ok("series_add", { files: ["f1.csv", "f2.csv"] });
    const real = app.engine!;
    const base = real.recipes().find((r) => r.name === "structure")!.options ?? {};
    let single: Record<string, unknown> | undefined;
    let series: { options?: Record<string, unknown>; carry_over_aborted?: boolean } = {};
    app.engine = {
      ...real,
      fit: (_p, recipe) => ((single = recipe.options), { cancel() {}, done: Promise.reject(new Error("not run here")) }),
      series: (_t, _p, options) => {
        series = options;
        throw new Error("recorded");
      },
    };
    const SWITCHES = ["set_refine_orientation", "set_refine_background", "set_full_cage_at_one", "set_hold_guest_uiso"];
    const NAMES = ["refine_orientation", "refine_background", "full_cage_at_one", "hold_guest_uiso"];
    for (let mask = 0; mask < 16; mask++) {
      for (const [i, id] of SWITCHES.entries()) await ok(id, { on: !!(mask & (1 << i)) });
      const on = Object.fromEntries(NAMES.flatMap((n, i) => (mask & (1 << i) ? [[n, true]] : [])));
      expect(routineOptions(app, "structure"), `switches ${mask}`).toEqual(on);
      await cmds.reg.run("run_fit", { recipe: "structure" });
      await cmds.reg.run("series_run", { routine: "structure" });
      // The single fit sends the routine's settings with the switches over them; the series sends the switches, over the same settings in the engine.
      expect(series.options ?? {}, `series ${mask}`).toEqual(on);
      expect(single, `single fit ${mask}`).toEqual({ ...base, ...(series.options ?? {}) });
      expect(Object.fromEntries(NAMES.flatMap((n) => (single?.[n] ? [[n, single[n]]] : []))), `single fit ${mask}`).toEqual(series.options ?? {});
      expect([app.series.orientation, app.series.background, app.series.atOne, app.series.holdUiso]).toEqual(NAMES.map((n) => !!on[n]));
      // Another routine takes none of them, in either path.
      await cmds.reg.run("run_fit", { recipe: "quantify" });
      await cmds.reg.run("series_run", { routine: "quantify" });
      expect([NAMES.some((n) => single?.[n]), series.options]).toEqual([false, undefined]);
    }
    for (const id of SWITCHES) await ok(id, { on: false });
    expect(routineOptions(app, "quantify")).toEqual({});

    // A stopped series starts anew when "orientation" or "background" is another one, as it does for the other two.
    const row = { index: 0, name: "f1.csv", status: "needs_review", held: 0, fractions: [], theta: [], cells: [] } as never;
    const stopped = () => Object.assign(app.series, { routine: "structure", carry: "template", atOne: false, holdUiso: false, orientation: false, background: false, carryAborted: false, state: "{}", template: "{}", rows: [row, null] });
    stopped();
    await cmds.reg.run("series_run", { routine: "structure" });
    expect(app.series.rows[0]).toBeTruthy();
    for (const id of ["set_refine_orientation", "set_refine_background"]) {
      stopped();
      await ok(id, { on: true });
      await cmds.reg.run("series_run", { routine: "structure" });
      expect(app.series.rows.filter(Boolean), id).toHaveLength(0);
      await ok(id, { on: false });
    }
    // Carrying over stopped stages is asked for by the run, kept for the next one, and also starts the series anew.
    stopped();
    await cmds.reg.run("series_run", { routine: "structure", carry: "previous" });
    expect(series.carry_over_aborted).toBeUndefined();
    stopped();
    await cmds.reg.run("series_run", { routine: "structure", carry_over_aborted: true });
    expect([series.carry_over_aborted, app.series.carryAborted, app.series.rows.filter(Boolean).length]).toEqual([true, true, 0]);
    await cmds.reg.run("series_run", { routine: "structure" });
    expect(series.carry_over_aborted).toBe(true);
    await cmds.reg.run("series_run", { routine: "structure", carry_over_aborted: false });
    expect([series.carry_over_aborted, app.series.carryAborted]).toEqual([undefined, false]);
    expect((await cmds.reg.run("series_run", { carry_over_aborted: "yes" })).ok).toBe(false);
    app.engine = real;
  });

  it("needs patterns, one time per pattern and no pattern twice", async () => {
    await openRobust();
    expect(await cmds.reg.run("series_run")).toMatchObject({ ok: false, error: { code: "unavailable", message: en.whyNoSeries } });
    expect(await cmds.reg.run("series_csv")).toMatchObject({ ok: false, error: { code: "unavailable", message: en.whyNoSeriesRows } });
    expect(await cmds.reg.run("series_stop")).toMatchObject({ ok: false, error: { code: "unavailable", message: en.whyNoSeriesRun } });
    expect(await cmds.reg.run("series_show", { index: 0 })).toMatchObject({ ok: false, error: { code: "unavailable", message: en.whyNoSeries } });
    expect(await cmds.reg.run("series_add", {}, "agent")).toMatchObject({ ok: false });
    expect(await cmds.reg.run("series_add", { files: ["nothing.csv"] })).toMatchObject({ ok: false });
    picked = [app.shelf.get("f1.csv")!, app.shelf.get("f2.csv")!];
    const added = (await ok("series_add")) as unknown as { patterns: { name: string; points: number }[] };
    expect(added.patterns.map((p) => p.name)).toEqual(["f1.csv", "f2.csv"]);
    expect(app.bottom).toBe("series");
    expect(await cmds.reg.run("series_add", { files: ["f2.csv"] })).toMatchObject({ ok: false });
    expect(await cmds.reg.run("series_add", { times: [0, 1, 2] })).toMatchObject({ ok: false });
    expect(app.series.patterns).toHaveLength(2);
    await ok("series_add", { times: [0, 30] });
    expect(app.series.patterns.map((p) => p.time)).toEqual([0, 30]);
    await ok("series_add", { clear: true });
    expect(app.series.patterns).toHaveLength(0);
    small = true;
    expect(cmds.reg.available("series_add")).toBe("phoneNotice");
    expect(cmds.reg.available("series_run")).toBe("phoneNotice");
  });

  it("adds the patterns it can read and names the files it left out", async () => {
    await openRobust();
    file("bad.csv", "two_theta,intensity\nabc,def\nNaN,1\n");
    picked = ["f1.csv", "bad.csv", "f2.csv"].map((n) => app.shelf.get(n)!);
    const first = (await ok("series_add")) as unknown as { patterns: { name: string }[]; skipped: string[] };
    expect(first.patterns.map((p) => p.name)).toEqual(["f1.csv", "f2.csv"]);
    expect(first.skipped).toEqual(["bad.csv"]);
    expect(app.series.skipped).toHaveLength(1);
    expect(app.series.skipped[0]).toContain("bad.csv");
    expect(app.log.filter((l) => l.level === "warn" && l.text.includes("bad.csv"))).toHaveLength(1);
    const { textOf } = await import("../ui/vdom");
    const { seriesView } = await import("../views/series");
    expect(textOf(seriesView({ app, reg: cmds.reg }))).toContain(app.series.skipped[0]);
    // A pattern that is in the series already is left out the same way; the new one is added.
    picked = ["f2.csv", "f3.csv"].map((n) => app.shelf.get(n)!);
    const second = (await ok("series_add")) as unknown as { patterns: { name: string }[]; skipped: string[] };
    expect(second.patterns.map((p) => p.name)).toEqual(["f1.csv", "f2.csv", "f3.csv"]);
    expect(second.skipped).toEqual(["f2.csv"]);
    // Nothing readable is an error, and so is a list of times with a file left out: the series stays as it is.
    expect(await cmds.reg.run("series_add", { files: ["bad.csv"] })).toMatchObject({ ok: false });
    await ok("series_add", { clear: true });
    expect(app.series.skipped).toHaveLength(0);
    expect(await cmds.reg.run("series_add", { files: ["f1.csv", "bad.csv"], times: [0, 10] })).toMatchObject({ ok: false });
    expect(app.series.patterns).toHaveLength(0);
  });

  it("reports a file that cannot be opened once", async () => {
    const failed: string[] = [];
    cmds.reg.onCall = ({ id, result }) => void (result.ok || failed.push(id));
    file("bad.xy", "abc def\n");
    expect(await cmds.reg.run("open_file", { file: "bad.xy" })).toMatchObject({ ok: false });
    expect(failed).toEqual(["open_file"]);
  });

  it("marks the rows whose peak widths came from the pattern itself", async () => {
    const { textOf } = await import("../ui/vdom");
    const { seriesView } = await import("../views/series");
    for (const [x, source] of [[null, "instrument"], [-40, "sample-derived"]] as const) {
      await openRobust();
      if (x !== null) app.store.project.histogram.instrument.X = x;
      await ok("series_add", { clear: true });
      await ok("series_add", { files: ["f1.csv"] }, "agent");
      expect(textOf(seriesView({ app, reg: cmds.reg }))).not.toContain(en.seWidthsSample);
      const out = (await ok("series_run")) as unknown as { rows: { profile_source: string }[] };
      expect(out.rows[0].profile_source).toBe(source);
      const text = textOf(seriesView({ app, reg: cmds.reg }));
      expect(text.includes(en.seWidthsSample)).toBe(source === "sample-derived");
      expect(text.includes(en.seWidthsNote)).toBe(source === "sample-derived");
    }
  });

  it("lists rows as they finish, stops, resumes, shows a pattern and saves the summary", async () => {
    await openRobust();
    await ok("series_add", { files: ["f1.csv", "f2.csv", "f3.csv"], times: [0, 10, 20] }, "agent");
    const { textOf, commandsIn } = await import("../ui/vdom");
    const { seriesView } = await import("../views/series");
    const { plotModel } = await import("../views/plot");
    const { validate } = await import("./schema");
    const ctx = { app, reg: cmds.reg };
    expect(textOf(seriesView(ctx))).toContain(en.seQueued);
    const before = JSON.stringify(app.store.project);

    const real = app.engine!;
    const seen: { text: string }[] = [];
    let stop: Promise<unknown> = Promise.resolve(null);
    let busy = {};
    app.engine = {
      ...real,
      series: (template, patterns, options, state, on) =>
        real.series(template, patterns, options, state, (e) => {
          on(e);
          if (e.kind !== "frame") return;
          seen.push({ text: textOf(seriesView(ctx)) });
          // Here the first pattern is refined before the job is handed back; the page's worker answers later.
          if (seen.length === 1)
            stop = Promise.resolve().then(() => {
              busy = { fit: cmds.reg.available("run_fit"), add: cmds.reg.available("series_add") };
              return cmds.reg.run("series_stop");
            });
        }),
    };
    const first = (await ok("series_run", { routine: "quantify" })) as unknown as { done: number; of: number; cancelled: boolean };
    expect(first).toMatchObject({ of: 3, cancelled: true });
    expect(first.done).toBeGreaterThanOrEqual(1);
    expect(first.done).toBeLessThan(3);
    // While it ran: the first row had its Rwp, the others waited, and a fit was refused with the reason.
    expect(seen[0].text).toContain(NATIVE[0].toFixed(3));
    expect(seen[0].text).toContain(en.seQueued);
    expect(busy).toEqual({ fit: "whySeriesRunning", add: "whySeriesRunning" });
    expect(await stop).toMatchObject({ ok: true, value: { stopping: true } });
    expect(textOf(seriesView(ctx))).toContain(en.seResume);
    expect(cmds.reg.available("run_fit")).toBeNull();

    const rest = (await ok("series_run")) as unknown as { done: number; cancelled: boolean; rows: { rwp: number; status: string }[] };
    expect(rest).toMatchObject({ done: 3, cancelled: false });
    rest.rows.forEach((r, k) => expect(r.rwp).toBeCloseTo(NATIVE[k], 6));
    expect(JSON.stringify(app.store.project)).toBe(before);
    const text = textOf(seriesView(ctx));
    for (const r of NATIVE) expect(text).toContain(r.toFixed(3));
    expect(text).not.toContain(en.seQueued);
    expect(text).toContain(en.seChart);

    const shown = (await ok("series_show", { index: 1 })) as unknown as { shown: number };
    expect(shown.shown).toBe(1);
    expect(plotModel(app, () => null).series[0]).toMatchObject({ id: "obs", label: "f2.csv" });
    expect(app.calculated!.x).toHaveLength(app.series.patterns[1].x.length);
    const { quantities } = await import("../workflow");
    const fraction = quantities(app.series.rows).find((q) => q.kind === "fraction")!;
    expect((await ok("series_show", { quantity: fraction.key })) as unknown).toMatchObject({ quantity: fraction.key });
    expect(textOf(seriesView(ctx))).toContain(fraction.of);
    expect(await cmds.reg.run("series_show", { quantity: "wfrac:nothing" })).toMatchObject({ ok: false });
    expect(await cmds.reg.run("series_show", { index: 9 })).toMatchObject({ ok: false });
    await ok("series_show", { index: -1 });
    expect(app.shownPattern).toBeNull();

    await ok("series_csv");
    expect(saved.some((n) => n.endsWith("_series.csv"))).toBe(true);
    for (const cmd of commandsIn(seriesView(ctx))) {
      const c = cmds.reg.get(cmd.id);
      expect(c, cmd.id).toBeTruthy();
      if (typeof cmd.args !== "function") expect(validate(c!.args, cmd.args ?? {}), JSON.stringify(cmd)).toEqual([]);
    }
    // The two switches reach a structure series alone, and a series begun with another setting starts anew.
    const asked: unknown[] = [];
    app.engine = {
      ...real,
      series: (_template, _patterns, options) => {
        asked.push(options.options ?? null);
        throw new Error("recorded");
      },
    };
    const stopped = () => Object.assign(app.series, { routine: "structure", atOne: false, holdUiso: false, rows: [rest.rows[0], null, null] });
    stopped();
    await cmds.reg.run("series_run", { routine: "structure" });
    expect(app.series.rows[0]).toBeTruthy();
    await ok("set_hold_guest_uiso", { on: true });
    await cmds.reg.run("series_run", { routine: "structure" });
    expect(app.series.rows.filter(Boolean)).toHaveLength(0);
    expect(app.series.holdUiso).toBe(true);
    await ok("set_full_cage_at_one", { on: true });
    await cmds.reg.run("series_run", { routine: "structure" });
    await cmds.reg.run("series_run", { routine: "quantify" });
    expect(asked).toEqual([null, { hold_guest_uiso: true }, { full_cage_at_one: true, hold_guest_uiso: true }, null]);
    expect(app.series.holdUiso).toBe(false);
    await ok("set_hold_guest_uiso", { on: false });
    await ok("set_full_cage_at_one", { on: false });
    app.engine = real;
    // A new pattern forgets the rows of the run.
    file("f4.csv", frame(1.1));
    await ok("series_add", { files: ["f4.csv"] });
    expect(app.series.rows.filter(Boolean)).toHaveLength(0);
    expect(app.series.state).toBeNull();
    // Another project, or a cleared series, leaves no pattern of the series in the plot.
    app.series.shown = 0;
    file("again.json", JSON.stringify(app.store.project));
    await ok("open_project", { file: "again.json" });
    expect(app.series.shown).toBeNull();
    app.shownPattern = { name: "f1.csv", two_theta: [1, 2], intensity: [1, 1] };
    await ok("series_add", { clear: true });
    expect(app.series.patterns).toHaveLength(0);
    expect(app.shownPattern).toBeNull();
  }, 600_000);
});

describe("the instrument profile from a standard", () => {
  it("is fitted on the standard alone, kept in the project and saved", async () => {
    const p = JSON.parse(irfStart);
    p.histogram.data.points = wasm.parse_experimental(irfData);
    p.phases.push(JSON.parse(start).phases[0]);
    file("lab6.json", JSON.stringify(p));
    await ok("open_project", { file: "lab6.json" });
    const other = JSON.stringify(app.store.project.phases[1]);
    expect(await cmds.reg.run("run_fit", { recipe: "irf", standard: 5 })).toMatchObject({ ok: false });
    await ok("set_recipe", { recipe: "irf", standard: 0 });
    const r = (await ok("run_fit")) as unknown as { status: string; calibration: string; instrument: Record<string, number> };
    const hist = app.store.project.histogram;
    expect(r.status).toBe("stable_candidate");
    expect(hist.profile_source).toBe("standard");
    expect(hist.calibration).toMatch(/^calibrated on LaB6, \d{4}-\d\d-\d\d$/);
    expect(r.calibration).toBe(hist.calibration);
    expect(app.store.project.phases).toHaveLength(2);
    expect(JSON.stringify(app.store.project.phases[1])).toBe(other);
    expect(app.widths).toHaveLength(60);
    expect(app.widths!.every(([x, w]) => x > 0 && w > 0)).toBe(true);
    expect(app.fit.events.some((e) => e.kind === "stage" && e.index !== undefined)).toBe(true);

    const { textOf } = await import("../ui/vdom");
    const { fitView } = await import("../views/fit");
    const text = textOf(fitView({ app, reg: cmds.reg }));
    for (const part of [en.recipeIrf, en.fiIrfNote, en.fiStandard, en.fiProfile, hist.calibration!, en.fiSaveInstprm]) expect(text).toContain(part);
    await ok("export_instprm");
    expect(saved.some((n) => n.endsWith(".instprm"))).toBe(true);
    // A width set by hand is no longer what the standard gave; undo brings the calibration back.
    await ok("set_parameter", { name: ":0:U", value: 1 });
    expect(app.store.project.histogram).toMatchObject({ profile_source: "instrument" });
    expect(app.store.project.histogram.calibration).toBeUndefined();
    await ok("undo");
    expect(app.store.project.histogram.calibration).toBe(hist.calibration);
    await ok("set_parameter", { name: ":0:Zero", value: 0.01 });
    expect(app.store.project.histogram.calibration).toBe(hist.calibration);
    // The note belongs to the calibration: another source drops it, and "standard" can be set by hand.
    await ok("set_profile_source", { source: "instrument" });
    expect(app.store.project.histogram.calibration).toBeUndefined();
    await ok("set_profile_source", { source: "standard" });
    expect(app.store.project.histogram.profile_source).toBe("standard");
    expect(await cmds.reg.run("set_profile_source", { source: "lab" })).toMatchObject({ ok: false, error: { code: "invalid_args" } });
    // Another instrument file is another profile: the curve and the standard's claim go.
    file("other.instprm", wasm.export_instprm(JSON.stringify(app.store.project)));
    await ok("load_instrument", { file: "other.instprm" });
    expect(app.store.project.histogram.profile_source).toBe("instrument");
    expect(app.widths).toBeNull();
    // The chosen standard stays a phase of the project when phases go.
    await ok("set_recipe", { recipe: "irf", standard: 1 });
    expect(app.beforeFit).not.toBeNull();
    await ok("remove_phase", { phase: 1 });
    expect(app.standard).toBe(0);
    expect(app.beforeFit).toBeNull();
  }, 600_000);
});

describe("the molecule builder", () => {
  const ed = () => app.editor!;
  const fails = async (id: string, args: Record<string, unknown>) => {
    const r = await cmds.reg.run(id, args);
    if (r.ok) throw new Error(`${id} ran`);
    return r.error;
  };

  it("opens an XYZ file and a SMILES, edits with undo and redo, and optimizes", async () => {
    file("co2.xyz", "3\ncarbon dioxide\nO 0 0 -1.16\nC 0 0 0\nO 0 0 1.16\n");
    await ok("open_file", { file: "co2.xyz" }, "agent");
    expect(ed().structure.elements).toEqual(["O", "C", "O"]);
    expect(ed().structure.bonds.map((b) => b.order)).toEqual([2, 2]);
    expect(ed().title).toBe("carbon dioxide");

    const etoh = await ok("molecule_new", { smiles: "CCO" }, "agent");
    expect(etoh).toMatchObject({ atoms: 9, bonds: 8, formula: "C2H6O" });
    expect(ed().last).toBeNull();
    const start = ed().structure;
    const added = await ok("molecule_edit", { op: "add_bonded", element: "Cl", to: 0 });
    expect(added).toMatchObject({ atoms: 10, added: [9] });
    await ok("molecule_edit", { op: "set_element", atom: 9, element: "F" });
    await ok("molecule_undo");
    await ok("molecule_undo");
    expect(ed().structure).toEqual(start);
    await ok("molecule_redo");
    expect(ed().structure.elements[9]).toBe("Cl");
    await ok("molecule_undo");
    await ok("molecule_undo");
    expect(ed().structure.elements).toEqual(["O", "C", "O"]);
    expect((await fails("molecule_undo", {})).message).toContain("nothing to undo");
    await ok("molecule_redo");
    expect(ed().structure).toEqual(start);

    // Stretch the molecule, then optimize back down.
    await ok("molecule_select", { atoms: [0, 1] });
    await ok("molecule_freeze", { on: true });
    expect(ed().frozen.slice(0, 3)).toEqual([true, true, false]);
    ed().structure = { ...ed().structure, xyz: ed().structure.xyz.map((p) => p.map((v) => v * 1.1) as [number, number, number]) };
    const before = app.engine!.molEnergy(ed().structure);
    const pinned = ed().structure.xyz[0];
    const r = await ok("molecule_optimize", {}, "agent");
    expect(r).toMatchObject({ converged: true });
    expect(r.energy_kcal).toBeLessThan(before);
    expect(r.energy_kj).toBeCloseTo((r.energy_kcal as number) * 4.184, 9);
    expect(ed().structure.xyz[0]).toEqual(pinned);
    expect(ed().energy).toBe(r.energy_kcal);
    const angle = await ok("molecule_select", { atoms: [0, 1, 2] });
    expect(angle).toMatchObject({ unit: "degrees" });
  });

  it("optimizes with the force field the builder is set to, UFF until it is changed", async () => {
    await ok("molecule_new", { smiles: "CCO" });
    expect(ed().forceField).toBe("uff");
    expect(await ok("molecule_optimize", {}, "agent")).toMatchObject({ force_field: "uff", estimated: [] });
    const uff = ed().energy!;
    ed().energyTrail = [1, 2, 3];
    const set = await ok("molecule_force_field", { force_field: "mmff94" }, "agent");
    expect(set).toMatchObject({ force_field: "mmff94" });
    expect(ed().forceField).toBe("mmff94");
    expect(ed().energyTrail).toEqual([]);
    expect(ed().energy).toBeCloseTo(app.engine!.molEnergy(ed().structure, "mmff94"), 9);
    expect(ed().energy).not.toBeCloseTo(uff, 3);
    const r = await ok("molecule_optimize", {}, "agent");
    expect(r).toMatchObject({ force_field: "mmff94", converged: true });
    expect(r.energy_kcal).toBeCloseTo(app.engine!.molEnergy(ed().structure, "mmff94"), 6);
    await ok("molecule_optimize", { force_field: "mmff94s" }, "agent");
    expect(ed().forceField).toBe("mmff94s");
    expect(await ok("molecule_force_field", { force_field: "uff" })).toMatchObject({ force_field: "uff" });
  });

  it("optimizes with the field of auto-optimize too", async () => {
    await ok("molecule_new", { smiles: "CCO" });
    await ok("molecule_force_field", { force_field: "mmff94" });
    ed().structure = { ...ed().structure, xyz: ed().structure.xyz.map((p) => p.map((v) => v * 1.2) as [number, number, number]) };
    await ok("molecule_auto", { on: true });
    const job = ed().running!;
    expect(job).not.toBeNull();
    const done = (await job.done) as OptimizeResult;
    expect(done.force_field).toBe("mmff94");
    await ok("molecule_auto", { on: false });
  });

  it("reports the estimated terms of CO2 under MMFF94, and names what it refuses", async () => {
    file("co2.xyz", "3\ncarbon dioxide\nO 0 0 -1.16\nC 0 0 0\nO 0 0 1.16\n");
    await ok("open_file", { file: "co2.xyz" });
    expect(await ok("molecule_optimize", {}, "agent")).toMatchObject({ force_field: "uff", estimated: [] });
    await ok("molecule_force_field", { force_field: "mmff94" });
    const r = await ok("molecule_optimize", {}, "agent");
    expect((r.estimated as unknown as number[][]).length).toBeGreaterThan(0);

    await ok("molecule_new", {});
    await ok("molecule_edit", { op: "add_atom", element: "Xe", at: [0, 0, 0] });
    expect(ed().forceField).toBe("mmff94");
    const err = await fails("molecule_optimize", {});
    expect(err.message).toContain("use UFF");
    await ok("molecule_force_field", { force_field: "uff" });
    expect(await ok("molecule_optimize", {}, "agent")).toMatchObject({ force_field: "uff" });

    const unknown = await fails("molecule_force_field", { force_field: "gaff" });
    expect(unknown.message).toContain("gaff");
    expect(ed().forceField).toBe("uff");
    expect((await fails("molecule_optimize", { force_field: "amber" })).message).toContain("amber");
  });

  it("saves a guest the phase tools take, exports and opens it back, and refuses a built-in name", async () => {
    await ok("molecule_new", { smiles: "CCO" });
    const savedGuest = await ok("molecule_save_guest", { name: "EtOHuff", title: "ethanol, UFF" }, "agent");
    expect(savedGuest).toMatchObject({ name: "EtOHuff", atoms: 9, replaced: false });
    expect(app.molecules.map((m) => m.name)).toContain("EtOHuff");
    const err = await fails("molecule_save_guest", { name: "CO2" });
    expect(err.code).toBe("failed");
    expect(err.message).toContain("built-in");

    file("syn.csv", data);
    await ok("load_data", { file: "syn.csv" });
    await ok("build_phase", { framework: "sII" });
    await ok("place_guest", { molecule: "EtOHuff", cage: "LC", theta: 1 }, "agent");
    expect(guestRows(app.store.project, app.store.project.phases[0]).map((g) => g.guest)).toContain("EtOHuff");
    await ok("undo");
    await ok("undo");
    await ok("undo");
    await ok("undo");
    expect(app.store.project.molecules ?? []).toEqual([]);

    const bondSet = () => ed().structure.bonds.map((b) => `${Math.min(b.a, b.b)}-${Math.max(b.a, b.b)}:${b.order}`).sort();
    const bonds = bondSet();
    const out = (await ok("molecule_export", { format: "pdb" })) as unknown as { name: string };
    expect(out.name).toBe("CCO.pdb");
    file("back.pdb", await blobs.get("CCO.pdb")!.text());
    await ok("open_file", { file: "back.pdb" });
    expect(bondSet()).toEqual(bonds);
    expect(ed().structure.elements).toHaveLength(9);
  });

  it("starts again after each edit with auto-optimize on and stops when it goes off", async () => {
    await ok("molecule_new", { smiles: "CCO" });
    // Stretched, so that the run takes many slices.
    ed().structure = { ...ed().structure, xyz: ed().structure.xyz.map((p) => p.map((v) => v * 1.2) as [number, number, number]) };
    await ok("molecule_auto", { on: true });
    expect(ed().running).not.toBeNull();
    const first = ed().running;
    await ok("molecule_edit", { op: "set_element", atom: 3, element: "F" });
    expect(ed().running).not.toBeNull();
    expect(ed().running).not.toBe(first);
    expect(ed().auto).toBe(true);
    // An edit the force field cannot take turns auto-optimize off with a log line.
    await ok("molecule_edit", { op: "add_bonded", element: "Cl", to: 0 });
    await new Promise((r) => setTimeout(r, 50));
    expect(ed().auto).toBe(false);
    expect(app.log.at(-1)?.level).toBe("error");
    await ok("molecule_auto", { on: true });
    await ok("molecule_auto", { on: false });
    expect(ed().running).toBeNull();
    expect(ed().auto).toBe(false);
  });

  it("has a panel that opens with a new molecule and offers its tools as commands", async () => {
    const { textOf, commandsIn } = await import("../ui/vdom");
    const { inspectView } = await import("../views/inspect");
    const { treeView } = await import("../views/tree");
    const ctx = { app, reg: cmds.reg };
    await ok("show_view", { select: "molecule" });
    expect(textOf(inspectView(ctx))).toContain(en.moStart);
    await ok("molecule_new", { smiles: "CCO" });
    expect(app.selected).toBe("molecule");
    expect(textOf(treeView(ctx))).toContain("C2H6O");
    const ids = commandsIn(inspectView(ctx)).map((c) => c.id);
    for (const id of ["molecule_new", "molecule_tool", "molecule_edit", "molecule_freeze", "molecule_undo", "molecule_optimize", "molecule_auto", "molecule_save_guest", "molecule_export"]) expect(ids, id).toContain(id);
    expect(textOf(inspectView(ctx))).toContain(en.moUffNote);
    await ok("molecule_tool", { element: "Cl" });
    expect(app.molTool.element).toBe("Cl");
    expect((await fails("molecule_tool", { element: "cl" })).message).toContain("symbol");
    small = true;
    expect(textOf(treeView(ctx))).not.toContain(en.treeMolecule);
    expect(textOf(inspectView(ctx))).not.toContain(en.moTitle);
  });

  it("keeps the molecule a new one replaces in the undo history, and warns that SMILES stereo is not kept", async () => {
    await ok("molecule_new", { smiles: "CCO" });
    await ok("molecule_edit", { op: "set_element", atom: 2, element: "S" });
    await ok("molecule_new", { smiles: "F/C=C/F" });
    expect(app.log.at(-2)!.level).toBe("warn");
    expect(app.log.at(-2)!.text).toBe(en.logMolStereo);
    await ok("molecule_undo");
    expect(app.editor!.structure.elements.filter((x) => x === "S")).toHaveLength(1);
    await ok("molecule_undo");
    expect(app.editor!.structure.elements).toContain("O");
    await ok("molecule_new", { smiles: "CCO" });
    expect(app.log.at(-2)!.text).not.toBe(en.logMolStereo);
  });

  it("redraws often enough while optimizing ethanol from a fresh SMILES build", async () => {
    await ok("molecule_new", { smiles: "CCO" }, "agent");
    const geometries = new Set<string>();
    const watch = (async () => {
      while (!ed().running) await new Promise((r) => setTimeout(r, 1));
      while (ed().running) {
        geometries.add(JSON.stringify(ed().structure.xyz));
        await new Promise((r) => setTimeout(r, 4));
      }
    })();
    const t0 = performance.now();
    await ok("molecule_optimize", {}, "agent");
    await watch;
    const ms = performance.now() - t0;
    expect(geometries.size).toBeGreaterThanOrEqual(8);
    expect(ms).toBeGreaterThanOrEqual(400);
    expect(ed().last).toMatchObject({ converged: true });
  });

  it("reports a stopped optimization as stopped, with the steps it took", async () => {
    await ok("molecule_new", { smiles: "CCCCCCCCCCCCCCCCCCCC" });
    const e = app.editor!;
    e.structure = { ...e.structure, xyz: e.structure.xyz.map((p) => p.map((v) => v * 1.15) as [number, number, number]) };
    const run = cmds.reg.run("molecule_optimize", {}, "agent");
    await new Promise((r) => setTimeout(r, 0));
    await ok("molecule_auto", { on: false });
    const r = await run;
    expect(r.ok).toBe(true);
    const v = (r as { value: Record<string, unknown> }).value;
    expect(v).toMatchObject({ stopped: true, converged: false });
    expect(app.editor!.last).toEqual({ steps: v.steps, converged: false });
    expect(app.log.at(-1)!.text).toBe(en.logMolStopped.replace("{ff}", "UFF").replace("{steps}", String(v.steps)).replace("{energy}", ((v.energy_kj as number)).toFixed(2)));
  });

  // The test engine has no MMFF-estimated terms for these molecules, so every result carries a fixed list.
  const estimating = (estimated: number[][]) => {
    const real = app.engine!.molOptimize;
    app.engine!.molOptimize = (s, o, on) => {
      const job = real(s, o, on);
      return { cancel: () => job.cancel(), done: job.done.then((r) => ({ ...r, estimated })) };
    };
  };
  const stretch = () => {
    ed().structure = { ...ed().structure, xyz: ed().structure.xyz.map((p) => p.map((v) => v * 1.15) as [number, number, number]) };
  };

  it("keeps the force field through undo and redo, clears the estimated terms and recomputes the energy in that field", async () => {
    await ok("molecule_new", { smiles: "CCO" });
    await ok("molecule_force_field", { force_field: "mmff94" });
    await ok("molecule_freeze", { atoms: [0], on: true });
    for (const [id, frozen] of [["molecule_undo", false], ["molecule_redo", true]] as const) {
      ed().estimated = [[0, 1]];
      ed().energy = 12345;
      await ok(id);
      expect(ed().frozen[0], id).toBe(frozen);
      expect(ed().forceField, id).toBe("mmff94");
      expect(ed().estimated, id).toEqual([]);
      expect(ed().energy, id).toBeCloseTo(app.engine!.molEnergy(ed().structure, "mmff94"), 9);
      expect(ed().energy, id).not.toBeCloseTo(app.engine!.molEnergy(ed().structure, "uff"), 3);
    }
  });

  it("sets the estimated terms and the steps of a run stopped in the field it started in", async () => {
    await ok("molecule_new", { smiles: "CCCCCCCCCCCCCCCCCCCC" });
    await ok("molecule_force_field", { force_field: "mmff94" });
    estimating([[0, 1], [0, 1, 2]]);
    stretch();
    const run = cmds.reg.run("molecule_optimize", {}, "agent");
    await new Promise((r) => setTimeout(r, 0));
    await ok("molecule_auto", { on: false });
    const r = await run;
    expect(r.ok).toBe(true);
    const v = (r as { value: Record<string, unknown> }).value;
    expect(v).toMatchObject({ stopped: true, force_field: "mmff94" });
    expect(ed().estimated).toEqual([[0, 1], [0, 1, 2]]);
    expect(ed().last).toEqual({ steps: v.steps, converged: false });
  });

  it("drops the result of a run that was stopped when the force field changes before it settles", async () => {
    await ok("molecule_new", { smiles: "CCCCCCCCCCCCCCCCCCCC" });
    await ok("molecule_force_field", { force_field: "mmff94" });
    estimating([[0, 1]]);
    stretch();
    const run = cmds.reg.run("molecule_optimize", {}, "agent");
    // Same turn: off stops the run, the switch lands before the cancelled job resolves.
    const off = cmds.reg.run("molecule_auto", { on: false });
    const swap = cmds.reg.run("molecule_force_field", { force_field: "uff" });
    expect((await off).ok).toBe(true);
    expect((await swap).ok).toBe(true);
    await run;
    expect(ed().forceField).toBe("uff");
    expect(ed().estimated).toEqual([]);
    expect(ed().last).toBeNull();
  });

  it("restarts auto-optimize in the new field when the force field changes mid-run, and ignores the old run", async () => {
    await ok("molecule_new", { smiles: "CCCCCCCCCCCCCCCCCCCC" });
    await ok("molecule_force_field", { force_field: "mmff94" });
    estimating([[0, 1]]);
    stretch();
    await ok("molecule_auto", { on: true });
    const first = ed().running!;
    expect(first).not.toBeNull();
    ed().energyTrail = [9, 8, 7];
    await ok("molecule_force_field", { force_field: "uff" });
    const second = ed().running!;
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    // The trail starts again from the energy in the new field, not from the old run's.
    expect(ed().energyTrail).toHaveLength(1);
    expect(ed().energyTrail[0]).toBeCloseTo(ed().energy!, 9);
    const old = (await first.done) as OptimizeResult;
    expect(old.force_field).toBe("mmff94");
    expect(ed().running).toBe(second);
    expect(ed().forceField).toBe("uff");
    expect(ed().estimated).toEqual([]);
    expect(ed().last).toBeNull();
    const fresh = (await second.done) as OptimizeResult;
    expect(fresh.force_field).toBe("uff");
    await ok("molecule_auto", { on: false });
  });

  it("refuses a force field change while a plain optimization runs", async () => {
    await ok("molecule_new", { smiles: "CCCCCCCCCCCCCCCCCCCC" });
    stretch();
    const run = cmds.reg.run("molecule_optimize", {}, "agent");
    expect((await fails("molecule_force_field", { force_field: "mmff94" })).message).toBe(en.whyMolRunning);
    expect(ed().forceField).toBe("uff");
    expect(cmds.reg.available("molecule_force_field")).toBe("whyMolRunning");
    await ok("molecule_auto", { on: false });
    await run;
    expect(cmds.reg.available("molecule_force_field")).toBeNull();
  });

  it("is for wide screens and needs a molecule", async () => {
    expect(cmds.reg.available("molecule_optimize")).toBe("whyNoMolecule");
    small = true;
    for (const id of ["molecule_new", "molecule_edit", "molecule_optimize", "molecule_auto", "molecule_freeze", "molecule_undo", "molecule_redo", "molecule_save_guest", "molecule_export", "molecule_select"]) {
      expect(cmds.reg.available(id), id).toBe("phoneNotice");
    }
    file("x.xyz", "1\n\nC 0 0 0\n");
    expect((await fails("open_file", { file: "x.xyz" })).message).toBeTruthy();
    expect(app.editor).toBeNull();
  });
});

describe("the phase builder", () => {
  it("builds a framework with its guests and puts a refusal on its line", async () => {
    file("syn.csv", data);
    await ok("load_data", { file: "syn.csv" });
    const built = (await ok("build_phase", { framework: "sI", guests: [{ molecule: "CO2", cage: "LC", theta: 0.9 }, { molecule: "CH4", cage: "SC", theta: 0.8 }] }, "agent")) as unknown as { phase: number; name: string; atoms: number };
    expect(built).toMatchObject({ phase: 0, name: "sI" });
    expect(built.atoms).toBeGreaterThan(10);
    expect(app.store.project.cages.length).toBeGreaterThan(0);
    expect(app.selected).toBe("phase:0");
    await ok("undo");
    expect(app.store.project.phases).toHaveLength(0);
    await ok("redo");

    const { textOf, commandsIn } = await import("../ui/vdom");
    const { inspectView } = await import("../views/inspect");
    const { treeView } = await import("../views/tree");
    const { builderArgs } = await import("../workflow");
    const ctx = { app, reg: cmds.reg };
    expect(textOf(treeView(ctx))).toContain(en.treeNewPhase);
    await ok("show_view", { select: "builder" });
    expect(textOf(inspectView(ctx))).toContain(en.buTitle);
    expect(commandsIn(inspectView(ctx)).map((c) => c.id)).toContain("build_phase");

    // The form: an empty row is left out, and Σθ of one cage above one is refused on the row of that cage.
    const form = { framework: "sI", name: "second", cell: "", molecule0: "", cage0: "SC", theta0: "1", molecule1: "CO2", cage1: "LC", theta1: "0.7", molecule2: "CH4", cage2: "LC", theta2: "0.5", molecule3: "", cage3: "SC", theta3: "1", hypothesis: "" };
    const request = builderArgs(form);
    expect(request).toEqual({ framework: "sI", name: "second", guests: [{ molecule: "CO2", cage: "LC", theta: 0.7 }, { molecule: "CH4", cage: "LC", theta: 0.5 }] });
    const refused = await cmds.reg.run("build_phase", { ...request });
    expect(refused).toMatchObject({ ok: false });
    expect(!refused.ok && refused.error.message).toContain("more than one molecule per cage");
    expect(app.builderError).toMatchObject({ field: "guest", row: 1 });
    expect(app.store.project.phases).toHaveLength(1);
    expect(textOf(inspectView(ctx))).toContain("more than one molecule per cage");

    expect(await cmds.reg.run("build_phase", { framework: "sI" })).toMatchObject({ ok: false });
    expect(app.builderError).toMatchObject({ field: "name" });
    expect(await cmds.reg.run("build_phase", { framework: "sI", name: "third", cell: [20, 20, 20, 90, 90, 90] })).toMatchObject({ ok: false });
    expect(app.builderError).toMatchObject({ field: "cell" });
    expect(await cmds.reg.run("build_phase", { framework: "sI", name: "third", cell: [12, 12] })).toMatchObject({ ok: false });
    expect(app.builderError).toMatchObject({ field: "cell" });
    await ok("build_phase", { framework: "sI", name: "third", hypothesis: "SC_LC" });
    expect(app.builderError).toBeNull();
    expect(app.store.project.phases.map((ph) => ph.name)).toEqual(["sI", "third"]);

    small = true;
    expect(cmds.reg.available("build_phase")).toBe("phoneNotice");
    expect(textOf(treeView(ctx))).not.toContain(en.treeNewPhase);
    expect(textOf(inspectView(ctx))).not.toContain(en.buTitle);
  }, 120_000);
});

describe("the sites of a phase", () => {
  it("are listed on request and belong to the model they were made for", async () => {
    expect(await cmds.reg.run("site_report")).toMatchObject({ ok: false, error: { code: "unavailable", message: en.whyNoPhase } });
    await openSynthetic();
    const { textOf } = await import("../ui/vdom");
    const { inspectView } = await import("../views/inspect");
    const ctx = { app, reg: cmds.reg };
    app.selected = "phase:0";
    expect(textOf(inspectView(ctx))).toContain(en.siHint);
    const r = (await ok("site_report", { phase: 0 }, "agent")) as unknown as { phase: string; rows: { label: string; mult: number; site_symmetry: string }[]; changes: unknown[] };
    const ph = app.store.project.phases[0];
    expect(r.phase).toBe(ph.name);
    expect(r.rows.map((x) => x.label)).toEqual(ph.atoms.map((a) => a.label));
    expect(r.rows.every((x) => x.mult > 0 && x.site_symmetry.length > 0)).toBe(true);
    expect(r.changes).toEqual([]);
    const text = textOf(inspectView(ctx));
    for (const part of [en.siSites, en.siWyckoff, en.siSymmetry, r.rows[0].site_symmetry]) expect(text).toContain(part);
    expect(await cmds.reg.run("site_report", { phase: 4 })).toMatchObject({ ok: false });
    // Another model: the table is of the old one until it is asked for again.
    app.store.edit("move", (p) => void (p.phases[0].atoms[0].uiso = 0.03));
    expect(textOf(inspectView(ctx))).toContain(en.siStale);
    await ok("site_report", { phase: 0 });
    expect(textOf(inspectView(ctx))).not.toContain(en.siStale);
  });
});

describe("the views", () => {
  const sources = import.meta.glob(["../main.ts", "../views/*.ts", "../ui/*.ts", "../palette.ts", "../link.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

  it("reach the engine through commands only", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(8);
    const calls = Object.keys(wasm).filter((k) => k !== "default" && typeof (wasm as Record<string, unknown>)[k] === "function");
    for (const [path, text] of Object.entries(sources)) {
      expect(text, path).not.toMatch(/pkg\/clavisxrd/);
      expect(text, path).not.toMatch(/engine\??\.\w+\(/);
      for (const name of calls.filter((k) => k.includes("_"))) expect(text.includes(`${name}(`), `${path} ${name}`).toBe(false);
      for (const m of text.matchAll(/addEventListener\([^\n]*/g)) expect(m[0], path).not.toMatch(/simulate|parseStructure|integrate|\.fit\(/);
    }
  });

  it("show B = 8π²·Uiso beside every Uiso, with its σ", async () => {
    await openSynthetic();
    const { textOf } = await import("../ui/vdom");
    const { paramsView } = await import("../views/fit");
    const { structureView, mdView } = await import("../views/data");
    const ctx = { app, reg: cmds.reg };
    const ph = app.store.project.phases[0];
    const i = ph.atoms.findIndex((a) => a.adp === "I");
    ph.atoms[i].uiso = 0.025;
    app.selected = "phase:0";
    app.filter = `AUiso:${i}`;
    const B = (u: number) => String(Number((8 * Math.PI ** 2 * u).toPrecision(6)));
    expect(textOf(paramsView(ctx))).toContain("B (Å²)");
    expect(textOf(paramsView(ctx))).toContain(B(0.025));
    expect(textOf(structureView(ctx))).toMatch(/Uiso \(Å²\)\s+B \(Å²\)/);
    expect(textOf(structureView(ctx))).toContain(B(0.025).slice(0, 5));
    app.uiso = { table: { rows: [{ site: "SMC", cage: "S", element: "C", uiso: 0.0238, biso: 0, n: 4, replicates: [0.02] }], warnings: [], notes: [] }, cuts: [], runs: [] } as unknown as typeof app.uiso;
    app.trajectories = [{ id: "t1", file: new File([], "run.trr"), topology: null, index: null }] as unknown as typeof app.trajectories;
    expect(textOf(mdView(ctx))).toContain((8 * Math.PI ** 2 * 0.0238).toFixed(3));
    app.filter = "";
    app.uiso = null;
    app.trajectories = [];
  });

  it("name commands that exist, with arguments that fit", async () => {
    await openSynthetic();
    file("a.cif", cif);
    await ok("load_cif", { file: "a.cif" });
    file("syn.tif", bytes("golden/image/syn.tif") as BlobPart);
    await ok("load_image", { file: "syn.tif" });
    const { commandsIn } = await import("../ui/vdom");
    const { validate } = await import("./schema");
    const { treeView } = await import("../views/tree");
    const { inspectView, settingsView } = await import("../views/inspect");
    const { fitView, paramsView, resultsView } = await import("../views/fit");
    const { imageView, logView, mdView, posesView, structureView } = await import("../views/data");
    const { linkView } = await import("../views/link");
    const ctx = { app, reg: cmds.reg };
    const seen = new Set<string>();
    for (const select of ["project", "histogram", "phase:0", "sI-CH4", "cif:0", "image:1", "results"]) {
      app.selected = select;
      for (const view of [treeView, inspectView, settingsView, fitView, paramsView, resultsView, imageView, logView, mdView, posesView, structureView, linkView])
        for (const cmd of commandsIn(view(ctx))) {
          const c = cmds.reg.get(cmd.id);
          expect(c, cmd.id).toBeTruthy();
          seen.add(cmd.id);
          if (typeof cmd.args !== "function") expect(validate(c!.args, cmd.args ?? {}), JSON.stringify(cmd)).toEqual([]);
        }
    }
    expect(seen.size).toBeGreaterThan(25);
  });
});
