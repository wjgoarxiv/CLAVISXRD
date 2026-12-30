// SPDX-License-Identifier: Apache-2.0
// The molecule builder panel: the picture to draw and select in, its readouts and its tools.
// Every change goes through a command; the picture's turn, zoom and shift belong to the view alone.
import type { MolStructure } from "../engine";
import { t } from "../i18n";
import { arcball, centre, drawMolecule, ELEMENT_TOKEN, fitZoom, measure, mul, pick, unproject, type View3 } from "../mol3d";
import { FORCE_FIELD_LABEL, FORCE_FIELDS, formula, KJ_PER_KCAL, type MolEditor } from "../molecule";
import { h, type Child, type VNode } from "../ui/vdom";
import { block, btn, facts, field, fmt, segmented, type Ctx } from "./common";
import { guestChoice, guestInfo, guestFilter, guestSelect, type GuestList } from "./guests";

const ELEMENTS = ["H", "C", "N", "O", "F", "S", "Cl", "Br"];

/** How the picture of each molecule is turned; a new molecule starts from the front. */
const views = new WeakMap<MolEditor, View3>();
const ids = new WeakMap<object, number>();
let nextId = 1;
const idOf = (o: object) => ids.get(o) ?? (ids.set(o, nextId++), nextId - 1);

interface Drag {
  x: number;
  y: number;
  last: [number, number];
  from: ReturnType<typeof pick>;
  shift: boolean;
  moved: boolean;
}
interface Live {
  c: Ctx;
  drag: Drag | null;
}
const live = new WeakMap<HTMLCanvasElement, Live>();

function viewOf(e: MolEditor, w: number, hgt: number): View3 {
  let v = views.get(e);
  if (!v) views.set(e, (v = { rot: [1, 0, 0, 0, 1, 0, 0, 0, 1], zoom: fitZoom(e.structure, w, hgt), pan: [0, 0], centre: centre(e.structure) }));
  return v;
}

function size(el: HTMLCanvasElement): [number, number] {
  const r = el.getBoundingClientRect();
  return [r.width || 480, r.height || 340];
}

function paint(el: HTMLCanvasElement, line?: [number, number, number, number]) {
  const e = live.get(el)?.c.app.editor;
  const g = el.getContext("2d");
  if (!e || !g) return;
  const [w, hgt] = size(el);
  const dpr = window.devicePixelRatio || 1;
  if (el.width !== Math.round(w * dpr) || el.height !== Math.round(hgt * dpr)) {
    el.width = Math.round(w * dpr);
    el.height = Math.round(hgt * dpr);
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const css = getComputedStyle(el);
  const token = (name: string) => css.getPropertyValue(name).trim();
  drawMolecule(g, e.structure, viewOf(e, w, hgt), w, hgt, { element: (x) => token(ELEMENT_TOKEN[x] ?? "--c-chart-4"), bond: token("--c-ink-3"), outline: token("--c-ink"), selected: token("--c-focus"), frozen: token("--c-info"), label: token("--c-ink") }, e.selection, e.frozen);
  if (line) {
    g.strokeStyle = token("--c-focus");
    g.lineWidth = 2;
    g.setLineDash([4, 3]);
    g.beginPath();
    g.moveTo(line[0], line[1]);
    g.lineTo(line[2], line[3]);
    g.stroke();
    g.setLineDash([]);
  }
}

function wire(el: HTMLCanvasElement) {
  const run = (id: string, args: Record<string, unknown>) => void live.get(el)?.c.reg.run(id, args);
  const at = (ev: PointerEvent | WheelEvent): [number, number] => {
    const r = el.getBoundingClientRect();
    return [ev.clientX - r.left, ev.clientY - r.top];
  };
  const state = () => {
    const l = live.get(el)!;
    const e = l.c.app.editor;
    const [w, hgt] = size(el);
    return { l, e, w, hgt, v: e ? viewOf(e, w, hgt) : null };
  };

  // The panel can change width without the molecule changing; the picture follows its size.
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => paint(el)).observe(el);

  el.addEventListener("pointerdown", (ev) => {
    const { l, e, w, hgt, v } = state();
    if (!e || !v) return;
    const [x, y] = at(ev);
    // A pointer the browser no longer tracks cannot be captured; the drag still works without it.
    try {
      el.setPointerCapture(ev.pointerId);
    } catch {
      /* not captured */
    }
    el.focus();
    l.drag = { x, y, last: [x, y], from: pick(e.structure, v, w, hgt, x, y), shift: ev.shiftKey, moved: false };
  });

  el.addEventListener("pointermove", (ev) => {
    const { l, e, w, hgt, v } = state();
    const d = l.drag;
    if (!d || !e || !v) return;
    const [x, y] = at(ev);
    if (Math.hypot(x - d.x, y - d.y) > 4) d.moved = true;
    if (!d.moved) return;
    const drawing = l.c.app.molTool.tool === "draw" && d.from && "atom" in d.from;
    if (drawing) paint(el, [d.x, d.y, x, y]);
    else {
      if (d.shift) v.pan = [v.pan[0] + x - d.last[0], v.pan[1] + y - d.last[1]];
      else v.rot = mul(arcball(d.last, [x, y], w, hgt), v.rot);
      paint(el);
    }
    d.last = [x, y];
  });

  el.addEventListener("pointerup", (ev) => {
    const { l, e, w, hgt, v } = state();
    const d = l.drag;
    l.drag = null;
    if (!d || !e || !v) return;
    const [x, y] = at(ev);
    const { tool, element } = l.c.app.molTool;
    const from = d.from;
    if (d.moved) {
      if (tool !== "draw" || !from || !("atom" in from)) return;
      const to = pick(e.structure, v, w, hgt, x, y);
      if (to && "atom" in to && to.atom !== from.atom) run("molecule_edit", { op: "set_bond", a: from.atom, b: to.atom, order: 1 });
      else run("molecule_edit", { op: "add_bonded", element, to: from.atom, order: 1 });
      paint(el);
      return;
    }
    if (tool === "select") {
      run("molecule_select", { atoms: from && "atom" in from ? [from.atom] : [], add: d.shift });
      return;
    }
    if (!from) {
      // A new free atom lies in the plane through the middle of the molecule, facing the viewer.
      run("molecule_edit", { op: "add_atom", element, at: unproject(x, y, 0, v.centre ?? centre(e.structure), v, w, hgt) });
    } else if ("atom" in from) {
      if (e.structure.elements[from.atom] !== element) run("molecule_edit", { op: "set_element", atom: from.atom, element });
    } else {
      const b = e.structure.bonds[from.bond];
      run("molecule_edit", { op: "set_bond", a: b.a, b: b.b, order: (b.order % 3) + 1 });
    }
  });

  el.addEventListener("pointercancel", () => {
    const l = live.get(el);
    if (l) l.drag = null;
    paint(el);
  });

  el.addEventListener(
    "wheel",
    (ev) => {
      const { e, v } = state();
      if (!e || !v) return;
      ev.preventDefault();
      v.zoom = Math.min(400, Math.max(5, v.zoom * Math.exp(-ev.deltaY * 0.0015)));
      paint(el);
    },
    { passive: false },
  );

  el.addEventListener("keydown", (ev) => {
    const { e } = state();
    if (!e) return;
    const mod = ev.ctrlKey || ev.metaKey;
    if ((ev.key === "Delete" || ev.key === "Backspace") && e.selection.length) run("molecule_edit", { op: "delete", atoms: [...e.selection] });
    else if (mod && ev.key.toLowerCase() === "z") run(ev.shiftKey ? "molecule_redo" : "molecule_undo", {});
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  });
}

const draw = (c: Ctx) => (el: HTMLCanvasElement) => {
  let l = live.get(el);
  if (!l) {
    live.set(el, (l = { c, drag: null }));
    wire(el);
  }
  l.c = c;
  paint(el);
};

const MOST_TERMS = 6;

/** The estimated MMFF terms as `C1–O2, O2–C1–O3`: element and 1-based number, once per term. */
function termList(e: MolEditor): string {
  const names = [...new Set(e.estimated.map((atoms) => atoms.map((i) => `${e.structure.elements[i]}${i + 1}`).join("–")))];
  return names.length > MOST_TERMS ? `${names.slice(0, MOST_TERMS).join(", ")} +${names.length - MOST_TERMS}` : names.join(", ");
}

function energySpark(trail: number[], ff: string): Child {
  if (trail.length < 2) return "";
  const lo = Math.min(...trail);
  const hi = Math.max(...trail);
  const span = hi - lo || 1;
  const at = (v: number, i: number) => `${(i / (trail.length - 1)) * 300},${56 - ((v - lo) / span) * 50}`;
  return h(
    "svg",
    { class: "xrd-spark", viewBox: "0 0 300 56", role: "img", "aria-label": t("moEnergyTrace", { ff, lo: (lo * KJ_PER_KCAL).toFixed(1), hi: (hi * KJ_PER_KCAL).toFixed(1) }) },
    h("polyline", { points: trail.map(at).join(" ") }),
  );
}

function readout(e: MolEditor): Child {
  const s: MolStructure = e.structure;
  const k = e.selection.length;
  const m = measure(s, e.selection);
  const kind = k === 2 ? t("moDistance") : k === 3 ? t("moAngle") : t("moDihedral");
  return facts([
    [t("moFormula"), formula(s) || "-"],
    [t("moCounts"), t("moAtomsBonds", { atoms: s.elements.length, bonds: s.bonds.length })],
    [t("moEnergy", { ff: FORCE_FIELD_LABEL[e.forceField] }), e.energy === null ? t(e.forceField === "uff" ? "moEnergyNone" : "moEnergyNoneMmff") : `${fmt(e.energy * KJ_PER_KCAL, 6)} kJ/mol · ${fmt(e.energy, 6)} kcal/mol`],
    [t("moLast"), e.running ? t("moRunning") : e.last ? t(e.last.converged ? "moConverged" : "moNotConverged", { steps: e.last.steps }) : "-"],
    [t("moSelection"), m === null ? (k ? t("moPicked", { n: k }) : t("moNone")) : `${kind} ${m.toFixed(k === 2 ? 3 : 1)}${k === 2 ? " Å" : "°"}`],
  ]);
}

export function moleculePanel(c: Ctx): VNode {
  const { app } = c;
  const e = app.editor;
  const tool = app.molTool;
  const fromGuest: GuestList = { slot: "molecule", scope: "molecule", name: "guest" };
  const start = h(
    "div",
    { class: "xrd-mol__start" },
    h(
      "form",
      { class: "xrd-form xrd-mol__line", "data-reset": true, cmd: { id: "molecule_new", args: (f: Record<string, string>) => ({ smiles: f.smiles }) } },
      field(t("moSmiles"), h("input", { class: "ui-input", name: "smiles", type: "text", spellcheck: "false", required: true, maxlength: 400, placeholder: "CCO" })),
      h("button", { class: "ui-btn ui-btn--sm", type: "submit", disabled: !!c.reg.available("molecule_new") }, t("moBuild")),
    ),
    guestFilter(c, fromGuest),
    h(
      "form",
      { class: "xrd-form xrd-mol__line", cmd: { id: "molecule_new", args: (f: Record<string, string>) => ({ guest: f.guest }) } },
      field(t("moGuest"), guestSelect(c, fromGuest)),
      h("button", { class: "ui-btn ui-btn--sm", type: "submit", disabled: !!c.reg.available("molecule_new") }, t("moOpen")),
    ),
    guestInfo(guestChoice(c, fromGuest).chosen),
    h("div", { class: "xrd-row" }, btn(c, "molecule_new", {}, t("moEmpty")), h("span", { class: "ui-meta" }, t("moFileHint"))),
  );
  if (!e) return h("div", { class: "xrd-wide", key: "molecule" }, block(t("moTitle"), start, h("p", { class: "ui-meta" }, t("moStart"))));

  const sel = e.selection;
  const running = !!e.running;
  const ff = FORCE_FIELD_LABEL[e.forceField];
  const ffOff = c.reg.available("molecule_force_field");
  const off = (id: string, extra = false) => !!c.reg.available(id) || extra;
  return h(
    "div",
    { class: "xrd-wide", key: "molecule" },
    block(
      t("moTitle"),
      start,
      h(
        "div",
        { class: "xrd-mol__tools" },
        segmented("mol-tool", t("moTool"), tool.tool, [["draw", t("moDraw")], ["select", t("moSelect")]], (v) => ({ id: "molecule_tool", args: { tool: v } })),
        segmented("mol-element", t("moElement"), ELEMENTS.includes(tool.element) ? tool.element : "", ELEMENTS.map((x) => [x, x]), (v) => ({ id: "molecule_tool", args: { element: v } }), "xrd-seg--elements"),
        field(t("moOther"), h("input", { class: "ui-input xrd-num", type: "text", maxlength: 2, value: tool.element, spellcheck: "false", cmd: { id: "molecule_tool", args: (v: string) => ({ element: v.trim() }) } })),
      ),
      h("canvas", {
        class: "xrd-mol__canvas",
        tabindex: "0",
        role: "img",
        "aria-label": t("moCanvasAria", { formula: formula(e.structure) || "-", atoms: e.structure.elements.length }),
        draw: draw(c),
        drawKey: `${idOf(e)} ${idOf(e.structure)} ${idOf(e.frozen)} ${sel.join(",")} ${e.running ? e.energyTrail.length : 0} ${app.settings.theme}`,
      }),
      h("p", { class: "ui-meta" }, t(tool.tool === "draw" ? "moDrawHint" : "moSelectHint")),
      e.running && e.energyTrail.length >= 2 ? h("div", { class: "xrd-mol__energy" }, h("p", { class: "ui-meta" }, t("moEnergyLive", { ff })), energySpark(e.energyTrail, ff)) : "",
      readout(e),
      h(
        "div",
        { class: "xrd-row xrd-mol__edit", role: "group", "aria-label": t("moEdit") },
        btn(c, "molecule_edit", { op: "add_hydrogens" }, t("moAddH")),
        btn(c, "molecule_edit", { op: "delete", atoms: sel }, t("moDelete"), "", { disabled: off("molecule_edit", !sel.length) }),
        btn(c, "molecule_freeze", { on: true }, t("moFreeze"), "", { disabled: off("molecule_freeze", !sel.length) }),
        btn(c, "molecule_freeze", { on: false }, t("moFree"), "", { disabled: off("molecule_freeze", !sel.length) }),
        btn(c, "molecule_undo", {}, t("undoBtn"), "", { disabled: off("molecule_undo", !e.past.length) }),
        btn(c, "molecule_redo", {}, t("redoBtn"), "", { disabled: off("molecule_redo", !e.future.length) }),
      ),
      segmented("mol-force-field", t("moForceField"), e.forceField, FORCE_FIELDS.map((f) => [f, FORCE_FIELD_LABEL[f]]), (v) => ({ id: "molecule_force_field", args: { force_field: v } }), "", ffOff ? t(ffOff) : ""),
      h(
        "div",
        { class: "xrd-row", role: "group", "aria-label": t("moOptimizeGroup") },
        btn(c, "molecule_optimize", {}, t("moOptimize"), "ui-btn--primary"),
        e.auto || running ? btn(c, "molecule_auto", { on: false }, t("moStop")) : btn(c, "molecule_auto", { on: true }, t("moAuto")),
      ),
      h("p", { class: "ui-meta" }, e.forceField === "uff" ? t("moUffNote") : t("moMmffNote", { ff })),
      e.estimated.length && !running ? h("p", { class: "ui-callout ui-callout--warning", role: "status" }, t("moEstimated", { ff, terms: termList(e) })) : "",
      h(
        "form",
        { class: "xrd-form xrd-mol__line", cmd: { id: "molecule_save_guest", args: (f: Record<string, string>) => (f.title?.trim() ? { name: f.name.trim(), title: f.title.trim() } : { name: f.name.trim() }) } },
        field(t("moGuestName"), h("input", { class: "ui-input", name: "name", type: "text", required: true, maxlength: 20, spellcheck: "false", placeholder: "EtOHuff" }), t("moGuestNameHint")),
        field(t("moGuestTitle"), h("input", { class: "ui-input", name: "title", type: "text", maxlength: 120 })),
        h("button", { class: "ui-btn ui-btn--sm", type: "submit", disabled: off("molecule_save_guest") }, t("moSave")),
      ),
      h("div", { class: "xrd-row", role: "group", "aria-label": t("c_molecule_export") }, (["pdb", "mol", "xyz"] as const).map((f) => btn(c, "molecule_export", { format: f }, `.${f}`))),
    ),
  );
}
