// SPDX-License-Identifier: Apache-2.0
// Structure table, image preview, MD panel and log.
import type { HostAverage } from "../engine";
import { t } from "../i18n";
import type { TiffPreview } from "../tiff";
import { h, type Child, type VNode } from "../ui/vdom";
import { block, bOf, btn, empty, facts, field, fmt, num, row, table, type Ctx } from "./common";

interface AtomRow {
  label: string;
  type: string;
  xyz: number[];
  occ: number;
  mult: number;
  u: number | null;
}

export function structureView(c: Ctx): VNode {
  const { app } = c;
  const p = app.store.project;
  const at = /^phase:(\d+)$/.exec(app.selected);
  const cif = app.cifs.find((x) => x.id === app.selected);
  const ref = app.refs.find((x) => x.id === app.selected);
  if (ref) return empty(t("stRef"), h("div", { class: "xrd-row" }, btn(c, "add_phase", { structure: ref.id }, t("inAddPhase"))));
  const ph = cif ? null : (p.phases[at ? Number(at[1]) : 0] ?? null);
  const first = cif ?? (ph ? null : (app.cifs[0] ?? null));
  if (!ph && !first) return empty(t("stEmpty"), h("div", { class: "xrd-row" }, btn(c, "load_cif")));
  const uEq = (u: number[] | null | undefined) => (u ? (u[0] + u[1] + u[2]) / 3 : null);
  const atoms: AtomRow[] = ph
    ? ph.atoms.map((a) => ({ ...a, u: a.uiso ?? uEq(a.uij) }))
    : first!.info.atoms.map((a) => ({ label: a.label, type: a.species, xyz: a.xyz, occ: a.occ, mult: a.mult, u: a.uij ? uEq(a.uij) : a.uiso }));
  const cell = ph ? ph.cell : first!.info.cell;
  return h(
    "div",
    { key: "structure", class: "xrd-pad" },
    facts([
      [t("rePhase"), ph ? ph.name : first!.name],
      [t("inSpaceGroup"), (ph ? ph.space_group : first!.info.space_group) ?? t("inNone")],
      [t("inCell"), cell.map((v) => fmt(v, 6)).join(" ")],
    ]),
    table(t("inAtoms"), [t("stLabel"), t("stType"), "x", "y", "z", t("stOcc"), t("stMult"), t("stUiso"), t("stB")], atoms.map((a) => row(a.label, a.type, ...a.xyz.map((v) => num(v.toFixed(5))), num(fmt(a.occ, 4)), num(a.mult), num(fmt(a.u, 4)), num(fmt(bOf(a.u), 5))))),
  );
}

function paint(preview: TiffPreview, center: [number, number] | null) {
  return (el: HTMLCanvasElement) => {
    el.width = preview.width;
    el.height = preview.height;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(preview.width, preview.height);
    for (let k = 0; k < preview.grey.length; k++) {
      img.data[4 * k] = img.data[4 * k + 1] = img.data[4 * k + 2] = preview.grey[k];
      img.data[4 * k + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    if (!center) return;
    ctx.strokeStyle = getComputedStyle(el).getPropertyValue("--c-accent");
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(center[0] - 10, center[1]);
    ctx.lineTo(center[0] + 10, center[1]);
    ctx.moveTo(center[0], center[1] - 10);
    ctx.lineTo(center[0], center[1] + 10);
    ctx.stroke();
  };
}

export function imageView(c: Ctx): VNode {
  const i = c.app.image();
  if (!i) return empty(t("imgEmpty"), h("div", { class: "xrd-row" }, btn(c, "load_image")));
  const k = i.controls as { center?: [number, number]; pixelSize?: [number, number] };
  const scale = i.preview ? i.preview.width / i.info.width : 1;
  const center: [number, number] | null = k.center && k.pixelSize ? [(k.center[0] * 1000 * scale) / k.pixelSize[0], (k.center[1] * 1000 * scale) / k.pixelSize[1]] : null;
  return h(
    "div",
    { key: i.id, class: "xrd-pad xrd-image" },
    i.preview
      ? h("canvas", { class: "xrd-image__canvas", role: "img", "aria-label": t("imgAria", { name: i.name }), draw: paint(i.preview, center), drawKey: `${i.id} ${center}` })
      : empty(t("imgNoPreview")),
    h("div", { class: "xrd-row" }, h("span", { class: "ui-meta" }, `${i.name}: ${t("imgInfo", { w: i.info.width, h: i.info.height, max: fmt(i.info.max) })}`), btn(c, "integrate_image", { image: i.id }, t("imgIntegrate"), "ui-btn--primary")),
  );
}

/** Frame range of the analysis form; blank fields are left out. */
function mdArgs(f: Record<string, string>) {
  const out: Record<string, number> = {};
  for (const k of ["phase", "start", "end", "stride"]) if (f[k]?.trim()) out[k] = Number(f[k]);
  return out;
}

export function mdView(c: Ctx): VNode {
  const { app } = c;
  const run = app.mdRun;
  const status = run && h("div", { class: "xrd-row" }, h("p", { role: "status", class: "xrd-busy" }, run.progress ? t("mdProgress", { what: run.what, done: run.progress.done, total: run.progress.total }) : run.what), btn(c, "stop_md", {}, t("mdStop")));
  if (!app.trajectories.length) return empty(t("mdEmpty"), h("div", { class: "xrd-row" }, btn(c, "load_trajectory")), status);
  const form = (id: string, label: string, kids: Child[]) =>
    h("form", { class: "xrd-form xrd-form--row", key: id, cmd: { id, args: (f: Record<string, string>) => mdArgs(f) } }, kids, h("button", { class: "ui-btn ui-btn--sm ui-btn--primary", type: "submit", disabled: !!c.reg.available(id), title: c.reg.available(id) ? t(c.reg.available(id)!) : null }, label));
  const range = (withPhase: boolean): Child[] => [
    withPhase && app.store.project.phases.length > 1 && field(t("mdPhase"), h("select", { class: "ui-select", name: "phase" }, app.store.project.phases.map((p, i) => h("option", { value: i }, p.name)))),
    ...(["start", "end", "stride"] as const).map((k) => field(t(k === "start" ? "mdStart" : k === "end" ? "mdEnd" : "mdStride"), h("input", { class: "ui-input xrd-num", name: k, type: "number", step: k === "stride" ? 1 : "any", min: k === "stride" ? 1 : null }))),
  ];
  const why = c.reg.available("md_uiso");
  return h(
    "div",
    { key: "md", class: "xrd-md" },
    block(
      t("mdTools"),
      h("ul", { class: "xrd-list" }, app.trajectories.map((x) => h("li", null, `${x.file.name} · ${x.index?.frames.length ?? 0} · ${x.topology?.name ?? t("inTopologyNone")}`))),
      form("md_uiso", t("mdRunUiso"), range(true)),
      form("md_average", t("mdRunAverage"), range(true)),
      form("md_box_pattern", t("mdRunBox"), range(false)),
      why && !run && h("p", { class: "ui-meta" }, t(why)),
      status,
      app.boxPattern && h("p", { class: "ui-meta" }, t("mdBox", { name: app.boxPattern.name, n: app.boxPattern.frames })),
    ),
    app.uiso &&
      block(
        t("mdTable"),
        table(
          t("mdTable"),
          [t("mdSite"), t("mdCage"), t("mdElement"), t("stUiso"), t("stB"), t("mdSamples"), t("mdSpread")],
          app.uiso.table.rows.map((x) => row(x.site, x.cage, x.element, num(fmt(x.uiso, 4)), num(fmt(bOf(x.uiso), 4)), num(x.n), num(x.replicates.map((v) => (v === null ? t("inNone") : fmt(v, 3))).join(" · ")))),
        ),
        h(
          "form",
          { class: "xrd-form xrd-form--row", key: "apply_md_uiso", cmd: { id: "apply_md_uiso", args: (f: Record<string, string>) => ({ mode: f.mode }) } },
          field(t("mdUisoMode"), h("select", { class: "ui-select", name: "mode" }, (["hold", "limit", "start"] as const).map((m) => h("option", { value: m }, t(m === "hold" ? "mdUisoHold" : m === "limit" ? "mdUisoLimit" : "mdUisoStart"))))),
          h("button", { class: "ui-btn ui-btn--sm ui-btn--primary", type: "submit" }, t("mdApply")),
        ),
        [...app.uiso.table.warnings, ...app.uiso.table.notes, ...app.uiso.cuts].map((w) => h("p", { class: "ui-meta" }, w)),
      ),
    app.average && averageBlock(c, app.average),
  );
}

function averageBlock(c: Ctx, a: HostAverage): VNode {
  const cell = c.app.store.project.phases[a.factors.phase]?.cell;
  const pts = cell ? a.factors.hkl.map((m, i) => ({ d: dSpacing(m, cell), f2: a.factors.f2[i], hkl: m })) : [];
  return block(
    t("mdCurve"),
    h("p", { class: "ui-meta" }, t("mdCurveInfo", { n: a.factors.f2.length, frames: a.factors.frames })),
    stems(pts),
    a.pattern && h("p", null, t("mdRwp", { rwp: a.pattern.rwp.toFixed(3) })),
    a.warnings.map((w) => h("p", { class: "ui-meta" }, w)),
  );
}

/** d of a reflection of any cell, from the reciprocal metric. */
export function dSpacing(m: number[], cell: number[]): number {
  const [a, b, c] = cell;
  const [ca, cb, cg] = cell.slice(3).map((x) => Math.cos((x * Math.PI) / 180));
  const [sa2, sb2, sg2] = [ca, cb, cg].map((x) => 1 - x * x);
  const w2 = 1 - ca * ca - cb * cb - cg * cg + 2 * ca * cb * cg;
  const [x, y, z] = [m[0] / a, m[1] / b, m[2] / c];
  const q = (x * x * sa2 + y * y * sb2 + z * z * sg2 + 2 * x * y * (ca * cb - cg) + 2 * y * z * (cb * cg - ca) + 2 * x * z * (ca * cg - cb)) / w2;
  return 1 / Math.sqrt(q);
}

/** |F|² against 1/d as stems. */
function stems(pts: { d: number; f2: number; hkl: number[] }[]): Child {
  if (!pts.length) return null;
  const top = pts.reduce((m, p) => Math.max(m, p.f2), 0) || 1;
  const max = pts.reduce((m, p) => Math.max(m, 1 / p.d), 0) * 1.03;
  const X = (v: number) => 40 + (v / max) * 550;
  const marks = [1, 2, 3, 4].map((k) => (k * max) / 4);
  return h(
    "svg",
    { class: "xrd-stems", viewBox: "0 0 600 170", role: "img", "aria-label": t("mdCurveAria") },
    h("line", { x1: 40, x2: 590, y1: 140, y2: 140, class: "axis" }),
    marks.map((v) => h("text", { x: X(v), y: 160, "text-anchor": "middle" }, `${(1 / v).toFixed(2)} Å`)),
    h("text", { x: 34, y: 18, "text-anchor": "end" }, fmt(top, 2)),
    h("path", { class: "stem", d: pts.map((p) => `M${X(1 / p.d).toFixed(1)} 140V${(140 - (p.f2 / top) * 125).toFixed(1)}`).join("") }),
  );
}

/** The pose search of a guest and the poses of the trajectories, each with a button that uses it. */
export function posesView(c: Ctx): VNode {
  const { app } = c;
  const s = app.search;
  const phase = (name: string) => app.store.project.phases.findIndex((p) => p.name === name);
  if (!s.target && !app.mdPoses) return empty(t("poEmpty"));
  const shift = (offset: number[]) => num(Math.hypot(...offset).toFixed(3));
  const o = s.options;
  return h(
    "div",
    { key: "poses", class: "xrd-poses" },
    s.target &&
      o &&
      block(
        t("poSearch"),
        h("p", null, h("strong", null, t("poTarget", { guest: s.target.guest, cage: s.target.cage, phase: s.target.phase })), ` · ${t(o.start === "current" ? "poStartCurrent" : "poStartCentre")} · ${t("poSeed")} ${o.seed}`),
        s.running &&
          h(
            "div",
            { class: "xrd-row" },
            h(
              "p",
              { role: "status", class: "xrd-busy" },
              s.step ? t("poProgress", { done: s.step.done, of: s.step.of, restart: s.step.restart + 1, restarts: o.restarts }) : t("poStarting"),
              typeof s.step?.best_rwp === "number" && ` · ${t("poBest", { rwp: s.step.best_rwp.toFixed(3) })}`,
            ),
            btn(c, "stop_search", {}, t("poStop")),
          ),
        s.error && h("p", { class: "ui-callout ui-callout--negative", role: "alert" }, t("logSearchFail", { err: s.error })),
        s.result?.cancelled && h("p", { class: "ui-meta" }, t("poStopped", { done: s.result.done, of: s.result.of })),
        s.result && !s.result.ranked.length && h("p", { class: "ui-callout ui-callout--warning", role: "status" }, t("logSearchNone")),
        s.result &&
          s.result.ranked.length > 0 &&
          table(
            t("poRanked"),
            [t("poRank"), `${t("reRwp")} (%)`, t("poShift"), t("poReached"), ""],
            s.result.ranked.map((r, rank) =>
              row(
                num(rank + 1),
                num(r.rwp.toFixed(3)),
                shift(r.poses[0].pose.offset),
                num(r.reached ? t("poReachedN", { n: r.reached, of: o.restarts }) : t("inNone")),
                btn(c, "apply_pose", { from: "search", rank }, t("poUse"), rank === 0 ? "ui-btn--primary" : "", { "aria-label": `${t("poUse")}: ${rank + 1}` }),
              ),
            ),
          ),
        !s.running &&
          h(
            "form",
            {
              class: "xrd-form xrd-form--row",
              cmd: {
                id: "search_pose",
                args: (f: Record<string, string>) => ({ phase: phase(s.target!.phase), guest: s.target!.guest, cage: s.target!.cage, start: f.start, seed: Number(f.seed), steps: Number(f.steps), restarts: Number(f.restarts), radius: Number(f.radius) }),
              },
            },
            field(t("poStart"), h("select", { class: "ui-select", name: "start" }, (["centre", "current"] as const).map((v) => h("option", { value: v, selected: o.start === v }, t(v === "current" ? "poStartCurrent" : "poStartCentre"))))),
            field(t("poSeed"), h("input", { class: "ui-input xrd-num", name: "seed", type: "number", step: 1, min: 0, value: String(o.seed), required: true })),
            field(t("poSteps"), h("input", { class: "ui-input xrd-num", name: "steps", type: "number", step: 1, min: 10, max: 5000, value: String(o.steps), required: true })),
            field(t("poRestarts"), h("input", { class: "ui-input xrd-num", name: "restarts", type: "number", step: 1, min: 1, max: 32, value: String(o.restarts), required: true })),
            field(t("poRadius"), h("input", { class: "ui-input xrd-num", name: "radius", type: "number", step: "any", min: 0, max: 3, value: String(o.radius), required: true })),
            h("button", { class: "ui-btn ui-btn--sm", type: "submit", disabled: !!c.reg.available("search_pose"), title: c.reg.available("search_pose") ? t(c.reg.available("search_pose")!) : null }, t("poAgain")),
          ),
        h("p", { class: "ui-meta" }, t("poNote")),
      ),
    app.mdPoses &&
      block(
        t("poMd"),
        table(
          t("poMd"),
          [t("guGuest"), t("inCage"), t("poShift"), t("poSpread"), t("poShare"), t("poCount"), ""],
          app.mdPoses.poses.map((x) =>
            row(x.guest, x.cage, shift(x.pose.offset), num(x.spread.toFixed(3)), num(`${(100 * x.share).toFixed(0)} %`), num(x.n), btn(c, "apply_pose", { phase: phase(app.mdPoses!.phase), guest: x.guest, cage: x.cage, from: "md" }, t("poUse"), "", { "aria-label": `${t("poUse")}: ${x.guest} ${x.cage}` })),
          ),
        ),
        app.mdPoses.poses.flatMap((x) => (x.warning ? [h("p", { class: "ui-meta" }, `${x.guest} ${x.cage}: ${x.warning}`)] : [])),
      ),
  );
}

export function logView(c: Ctx): VNode {
  if (!c.app.log.length) return empty(t("loEmpty"));
  return h("ol", { key: "log", class: "xrd-log" }, [...c.app.log].reverse().map((l) => h("li", { "data-level": l.level }, h("time", null, l.time), h("span", null, l.text))));
}
