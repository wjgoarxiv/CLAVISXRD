// SPDX-License-Identifier: Apache-2.0
// The lists of guest molecules of the page and the line about the one chosen, on an engine that lists a library with
// formulas and on one that lists fewer molecules without. The library is the small made-up one of guests.testdata.ts,
// so that nothing here depends on which molecules guests.json holds.
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "../app";
import { createCommands, type Host } from "../commands/core";
import type { Engine, Molecule } from "../engine";
import { SAMPLE, SAMPLE_BARE } from "../guests.testdata";
import { en, ko, setLang } from "../i18n";
import type { Settings } from "../settings";
import { textOf, type Child, type VNode } from "../ui/vdom";
import { h } from "../ui/vdom";
import { GUEST_FILTER_FROM, guestChoice, guestInfo, guestFilter, guestSelect, type GuestList } from "./guests";
import { inspectView } from "./inspect";

const settings: Settings = { theme: "system", lang: "en", motion: "auto", ticks: true, scene: true, lens: true, preset: "brand", toured: true };
const host: Host = {
  pick: async () => null,
  pickMany: async () => [],
  download: () => {},
  sample: async (name) => new File([""], name),
  applySettings: () => {},
  resetSettings: () => {},
  resetLayout: () => {},
  startTour: () => {},
  figure: async (format) => ({ blob: new Blob(["x"]), name: `plot.${format}` }),
  hasPlot: () => true,
  reducedScreen: () => false,
};
const full = SAMPLE;
const N = full.length;
/** An engine that knows fewer molecules and gives no formula. */
const few = SAMPLE_BARE.slice(0, 5);

let app: App;
let cmds: ReturnType<typeof createCommands>;
const ctx = () => ({ app, reg: cmds.reg });
function start(library: Molecule[]) {
  app = new App({ ...settings });
  cmds = createCommands(app, host);
  app.engine = { guestMolecules: () => library } as unknown as Engine;
}
const all = (node: VNode): VNode[] => [node, ...node.kids.flatMap((k) => (typeof k === "string" ? [] : all(k)))];
const wrap = (kid: Child) => h("div", null, kid);
const options = (node: VNode) => all(node).filter((n) => n.tag === "option");
const groups = (node: VNode) => all(node).filter((n) => n.tag === "optgroup").map((n) => n.props.label);
async function run(id: string, args: object) {
  const r = await cmds.reg.run(id, { ...args });
  if (!r.ok) throw new Error(r.error.message);
  return r.value as { count: number; built_in: number; project: number; guests: Record<string, unknown>[] };
}
const place: GuestList = { slot: "place", scope: "place", name: "molecule" };
const mine: Molecule = { name: "Mine", title: "my own", elements: ["C", "O"], xyz: [[0, 0, 0], [0, 0, 1.1]] };

beforeEach(() => {
  setLang("en");
  start(full);
});

describe("a list of guest molecules", () => {
  it("is the engine's list in its order, each line with title and formula, and starts at its first molecule", () => {
    const select = guestSelect(ctx(), place);
    expect(options(select).map((o) => o.props.value)).toEqual(full.map((m) => m.name));
    expect(groups(select)).toEqual([]);
    expect(textOf(options(select)[3])).toBe("THF · tetrahydrofuran · C4H8O");
    expect(select.props.value).toBe("CH4");
  });

  it("puts the project's molecules under their own heading after the built-in ones", () => {
    app.store.project.molecules = [mine];
    const select = guestSelect(ctx(), place);
    expect(groups(select)).toEqual([en.glBuiltIn, en.glProject]);
    expect(options(select).map((o) => o.props.value)).toEqual([...full.map((m) => m.name), "Mine"]);
  });

  it("is narrowed by typing, in name, title or formula, and keeps the molecule chosen", async () => {
    await run("guest_pick", { slot: "place", name: "THF" });
    await run("guest_filter", { scope: "place", text: "cyclo" });
    const { groups: shown, value, chosen } = guestChoice(ctx(), place);
    expect(shown.flatMap((x) => x.guests.map((g) => g.name))).toEqual(["THF", "CP", "MCP", "MCH"]);
    expect([value, chosen?.name]).toEqual(["THF", "THF"]);
    expect(textOf(wrap(guestFilter(ctx(), place)))).toContain(`3 of ${N} molecules`);
    // Another list keeps its own text and choice.
    expect(guestChoice(ctx(), { slot: "molecule", scope: "molecule", name: "guest" }).groups[0].guests).toHaveLength(N);
    await run("guest_filter", { scope: "place", text: "zzz" });
    expect(textOf(wrap(guestFilter(ctx(), place)))).toContain(`None of the ${N} molecules matches.`);
    await run("guest_filter", { scope: "place", text: "" });
    expect(textOf(wrap(guestFilter(ctx(), place)))).toContain(`${N} molecules`);
  });

  it("has a field to find a molecule that runs as it is typed in and belongs to no form", () => {
    expect(N).toBeGreaterThanOrEqual(GUEST_FILTER_FROM);
    const input = all(wrap(guestFilter(ctx(), place))).find((n) => n.tag === "input")!;
    expect(input.props).toMatchObject({ type: "search", form: "xrd-no-form", "data-live": true });
    start(few);
    expect(guestFilter(ctx(), place)).toBeNull();
  });

  it("lists only what the engine knows", () => {
    start(few);
    expect(options(guestSelect(ctx(), place)).map((o) => o.props.value)).toEqual(few.map((m) => m.name));
  });

  it("lets a row of the builder stay empty", () => {
    const select = guestSelect(ctx(), { slot: "build1", scope: "build", name: "molecule1", none: "(none)" });
    expect(options(select)).toHaveLength(N + 1);
    expect(select.props.value).toBe("");
    expect(guestChoice(ctx(), { slot: "build1", scope: "build", name: "molecule1", none: "(none)" }).chosen).toBeNull();
  });
});

describe("the line about the molecule chosen", () => {
  const of = (name: string) => app.guests.find((g) => g.name === name)!;

  it("says what the molecule is and where its geometry comes from, and nothing about where it belongs", () => {
    const text = textOf(wrap(guestInfo(of("THF"))));
    expect(text).toContain("THF · tetrahydrofuran · C4H8O · 13 atoms");
    expect(text).toContain("Geometry: a reference structure");
    for (const word of ["sII", "sI", "sH", "cage", "lattice", "DOI", "reported"]) expect(text).not.toContain(word);
    expect(all(wrap(guestInfo(of("THF")))).some((n) => n.tag === "a")).toBe(false);
  });

  it("leaves the geometry out when the engine does not give it, and says of a project molecule that it is the project's", () => {
    expect(textOf(wrap(guestInfo(of("Bare"))))).toBe("Bare · a molecule of four keys · CS2 · 3 atoms");
    app.store.project.molecules = [mine];
    expect(textOf(wrap(guestInfo(of("Mine"))))).toContain(en.glOwn);
    expect(guestInfo(null)).toBeNull();
  });

  it("reads in Korean", () => {
    setLang("ko");
    const text = textOf(wrap(guestInfo(of("THF"))));
    expect(text).toContain("원자 13개");
    expect(text).toContain(ko.glGeometry.replace("{source}", "a reference structure"));
  });
});

describe("the forms of the page", () => {
  it("of a new hydrate phase and of the molecule builder choose from the list and show the molecule chosen", async () => {
    await run("show_view", { select: "builder" });
    await run("guest_pick", { slot: "build1", name: "THP" });
    const view = inspectView(ctx());
    const selects = all(view).filter((n) => n.tag === "select" && /^molecule\d$/.test(String(n.props.name)));
    expect(selects.map((s) => s.props.value)).toEqual(["", "THP", "", ""]);
    expect(options(selects[0])).toHaveLength(N + 1);
    expect(textOf(view)).toContain("THP · tetrahydropyran · C5H10O · 16 atoms");
    expect(all(view).filter((n) => n.tag === "input" && n.props.type === "search")).toHaveLength(1);

    await run("show_view", { select: "molecule" });
    const panel = inspectView(ctx());
    const guest = all(panel).find((n) => n.tag === "select" && n.props.name === "guest")!;
    expect(options(guest)).toHaveLength(N);
    expect(guest.props.value).toBe("CH4");
  });
});

describe("list_guests", () => {
  it("returns the library with name, title, formula, atoms and source, and changes nothing", async () => {
    const before = app.store.project;
    const r = await run("list_guests", {});
    expect(r).toEqual(expect.objectContaining({ count: N, built_in: N, project: 0 }));
    expect(Object.keys(r).sort()).toEqual(["built_in", "count", "guests", "project"]);
    expect(r.guests.map((g) => g.name)).toEqual(full.map((m) => m.name));
    expect(r.guests.find((g) => g.name === "CP")).toEqual({ name: "CP", title: "cyclopentane", formula: "C5H10", atoms: 15, source: "built-in" });
    expect(r.guests.some((g) => "geometry" in g || "xyz" in g || "elements" in g)).toBe(false);
    expect(app.store.project).toBe(before);
  });

  it("keeps the molecules found by a query, and gives one molecule with its geometry source", async () => {
    const names = async (args: object) => (await run("list_guests", args)).guests.map((g) => g.name);
    expect(await names({ query: "c5h10" })).toEqual(["CP", "THP"]);
    expect((await run("list_guests", { query: "cyclo" })).count).toBe(3);
    const one = await run("list_guests", { name: "THF" });
    expect(one.count).toBe(1);
    expect(one.guests).toEqual([{ name: "THF", title: "tetrahydrofuran", formula: "C4H8O", atoms: 13, source: "built-in", geometry: "a reference structure" }]);
    // The argument of before is gone, not ignored.
    expect(await cmds.reg.run("list_guests", { structure: "sH" })).toMatchObject({ ok: false });
  });

  it("refuses an unknown name with the count of the library, not its names", async () => {
    const r = await cmds.reg.run("list_guests", { name: "C60" });
    expect(r).toMatchObject({ ok: false, error: { code: "failed", message: `no molecule C60; there are ${N} built-in guests; list_guests names them` } });
  });

  it("is a tool of the agent and a line of the palette; the list's own commands are neither", async () => {
    const tools = cmds.reg.tools();
    expect(tools.map((x) => x.name)).toContain("list_guests");
    for (const own of ["guest_filter", "guest_pick"]) expect(tools.map((x) => x.name)).not.toContain(own);
    const { paletteEntries } = await import("../commands/core");
    const lines = paletteEntries(cmds.reg, app);
    expect(lines.filter((e) => e.command === "list_guests")).toEqual([expect.objectContaining({ title: en.c_list_guests, args: {} })]);
    expect(lines.some((e) => e.command === "guest_filter" || e.command === "guest_pick")).toBe(false);
    // From the page it says in the log how many there are.
    await run("list_guests", {});
    expect(app.log.at(-1)!.text).toBe(`Guest library: ${N} built-in molecules and 0 of the project.`);
    for (const id of ["list_guests", "guest_filter", "guest_pick"] as const) expect([en[`c_${id}`], ko[`c_${id}`]].every(Boolean)).toBe(true);
  });

  it("is described to the agent with the count of the loaded engine, and no command description names every guest", () => {
    const tools = cmds.reg.tools();
    const of = (name: string) => tools.find((x) => x.name === name)!.description;
    for (const name of ["place_guest", "build_phase"]) {
      expect(of(name), name).toContain(`${N} built-in guests; list_guests names them`);
      expect(of(name), name).not.toContain("EtOH, Xe");
    }
    expect(of("molecule_new")).toContain("list_guests");
    expect(of("place_guest")).toContain("any molecule goes into any cage");
    for (const x of tools) for (const name of ["MCH", "THP", "Bare"]) expect(x.description, x.name).not.toContain(name);
    start(few);
    expect(cmds.reg.tools().find((x) => x.name === "place_guest")!.description).toContain(`${few.length} built-in guests; list_guests names them`);
    app.engine = null;
    expect(cmds.reg.get("place_guest")!.description).toContain("(list_guests names them");
  });
});
