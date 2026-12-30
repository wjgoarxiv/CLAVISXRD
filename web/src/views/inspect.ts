// SPDX-License-Identifier: Apache-2.0
// The inspector: what the selected tree item is and what can be done with it.
import { t } from "../i18n";
import { FRAMEWORKS, guestRows, SEMI } from "../params";
import { DEFAULT_LIMITS, isTof, points, type Limit, type Project } from "../project";
import { h, type Child, type VNode } from "../ui/vdom";
import { builderArgs, formRows, GUEST_ROWS } from "../workflow";
import { guestChoice, guestInfo, guestFilter, guestSelect, type GuestList } from "./guests";
import { moleculePanel } from "./molecule";
import { block, btn, check, empty, facts, field, fmt, num, number, row, segmented, select, table, type Ctx } from "./common";

const cellText = (cell: number[], scale = 1) => cell.map((v, k) => fmt(k < 3 ? v * scale : v, k < 3 ? 6 : 5)).join(" ");

export function inspectView(c: Ctx): VNode {
  const { app } = c;
  const id = app.selected;
  const ph = /^phase:(\d+)$/.exec(id);
  const body: Child =
    id === "histogram" ? histogram(c)
    : id === "builder" && c.reg.available("build_phase") !== "phoneNotice" ? builder(c)
    : id === "molecule" && c.reg.available("molecule_new") !== "phoneNotice" ? moleculePanel(c)
    : ph && app.store.project.phases[Number(ph[1])] ? phase(c, Number(ph[1]))
    : id.startsWith("image:") && app.image(id) ? image(c, id)
    : id === "md" && app.md ? gro(c)
    : id.startsWith("traj:") ? trajectory(c, id)
    : app.refs.some((r) => r.id === id) || app.cifs.some((x) => x.id === id) ? overlay(c, id)
    : project(c);
  return h("div", { class: "xrd-inspect", key: id }, body);
}

function project(c: Ctx): Child[] {
  const p = c.app.store.project;
  return [
    block(
      t("gProject"),
      field(t("inName"), h("input", { class: "ui-input", type: "text", value: p.name, maxlength: 80, cmd: { id: "set_histogram", args: (name: string) => ({ name }) } })),
      h("div", { class: "xrd-row" }, btn(c, "undo", {}, t("undoBtn")), btn(c, "redo", {}, t("redoBtn")), btn(c, "clear", {}, undefined, "ui-btn--danger")),
    ),
    block(t("gExport"), h("div", { class: "xrd-row" }, btn(c, "export_project"), btn(c, "export_bundle"), btn(c, "export_csv"))),
    block(t("inFiles"), c.app.shelf.size ? h("ul", { class: "xrd-list" }, [...c.app.shelf.keys()].map((n) => h("li", null, n))) : h("p", { class: "ui-meta" }, t("inNoFiles"))),
    !c.reg.available("set_limit") && limits(c, p),
    constraints(c, p),
  ];
}

/** The ranges the checked routines keep their values in. */
function limits(c: Ctx, p: Project): VNode {
  const names = ["guest_uiso", "host_o_uiso", "host_h_uiso", "microstrain", "size"] as const;
  const shifts = ["host_shift_max", "guest_shift_max"] as const;
  const cell = (name: (typeof names)[number] | (typeof shifts)[number], bound: "min" | "max" | "warn", value: number | undefined) =>
    h("td", null, number(value ?? null, { id: "set_limit", args: (v: number) => ({ name, [bound]: v }) }, { min: 0, "aria-label": t("limOf", { bound: t(bound === "min" ? "limMin" : bound === "max" ? "limMax" : "limWarn"), name: t(`lim_${name}`) }) }));
  return wide(
    t("inLimits"),
    h("p", { class: "ui-meta" }, t("inLimitsNote")),
    table(t("inLimits"), [t("inQuantity"), t("limMin"), t("limMax"), t("limWarn")], [
      ...names.map((name) => {
        const l: Limit = { ...DEFAULT_LIMITS[name], ...p.limits?.[name] };
        return h("tr", { key: name }, h("th", { scope: "row" }, t(`lim_${name}`)), cell(name, "min", l.min), cell(name, "max", l.max), cell(name, "warn", l.warn));
      }),
      ...shifts.map((name) => h("tr", { key: name }, h("th", { scope: "row" }, t(`lim_${name}`)), h("td", null), cell(name, "max", p.limits?.[name] ?? DEFAULT_LIMITS[name]), h("td", null))),
    ]),
    h("div", { class: "xrd-row" }, btn(c, "set_limit", { reset: true }, t("inLimitsReset"))),
  );
}

function constraints(c: Ctx, p: Project): VNode {
  const term = (v: string, m: number) => (m === 1 ? v : `${fmt(m, 4)}·${v}`);
  const text = (x: Project["constraints"][number]) =>
    x.kind === "hold" ? x.vars.join(" ") : x.kind === "equation" ? `${x.vars.map((v, i) => term(v, x.mults[i])).join(" + ").replace(/\+ -/g, "− ")} = ${fmt(x.total ?? 0)}` : x.vars.map((v, i) => term(v, x.mults[i])).join(" ~ ");
  return wide(
    t("inConstraints"),
    h("div", { class: "xrd-row" }, h("span", { class: "ui-meta" }, p.constraints.length ? t("inConstraintCount", { n: p.constraints.length }) : t("inNoConstraints")), btn(c, "add_hydrate_constraints", {}, t("inHydrate"))),
    p.constraints.length > 0 &&
      h(
        "ul",
        { class: "xrd-list xrd-list--scroll", tabindex: "0", "aria-label": t("inConstraints") },
        p.constraints.map((x, i) =>
          h("li", null, h("code", null, text(x)), h("button", { class: "ui-btn ui-btn--sm ui-btn--quiet", "aria-label": `${t("c_remove_constraint")}: ${text(x)}`, cmd: { id: "remove_constraint", args: { index: i } } }, t("inRemove"))),
        ),
      ),
    h(
      "form",
      {
        class: "xrd-form",
        "data-reset": true,
        cmd: {
          id: "add_constraint",
          args: (f: Record<string, string>) => {
            const words = (s: string) => s.trim().split(/[\s,]+/).filter(Boolean);
            return { kind: f.kind, vars: words(f.vars), ...(f.mults.trim() && { mults: words(f.mults).map(Number) }), ...(f.kind === "equation" && f.total.trim() && { total: Number(f.total) }) };
          },
        },
      },
      field(t("inKind"), h("select", { class: "ui-select", name: "kind" }, h("option", { value: "equation" }, t("kindEquation")), h("option", { value: "equiv" }, t("kindEquiv")), h("option", { value: "hold" }, t("kindHold")))),
      field(t("inVars"), h("input", { class: "ui-input", name: "vars", required: true, spellcheck: "false" })),
      h("div", { class: "xrd-pair" }, field(t("inMults"), h("input", { class: "ui-input", name: "mults", spellcheck: "false" })), field(t("inTotal"), h("input", { class: "ui-input", name: "total", inputmode: "decimal" }))),
      h("button", { class: "ui-btn ui-btn--sm", type: "submit" }, t("inAdd")),
    ),
  );
}

function histogram(c: Ctx): Child[] {
  const p = c.app.store.project;
  const hist = p.histogram;
  const inst = hist.instrument;
  const pts = points(p);
  const unit = isTof(p) ? "µs" : "°";
  const x = pts?.two_theta;
  const limit = (k: 0 | 1) => ({ id: "set_histogram", args: (v: number) => ({ limits: k ? [hist.limits[0], v] : [v, hist.limits[1]] }) });
  const radiation = inst.type === "PNT" ? "tof" : inst.type === "PNC" ? "neutron" : "xray";
  return [
    block(
      t("inPattern"),
      x
        ? facts([
            [t("treeData"), hist.data.path ?? ""],
            [t("inPattern"), t("inPatternInfo", { n: x.length, lo: fmt(x[0], 5), hi: fmt(x[x.length - 1], 5), unit })],
            [t("inSigma"), pts.sigma ? t("inSigmaYes") : t("inSigmaNo")],
          ])
        : empty(t("whyNoData")),
      h("div", { class: "xrd-row" }, btn(c, "load_data"), btn(c, "load_sample", { name: "pure_THF_0026.dat" }, t("sampleThf"))),
    ),
    block(t("hgLimits"), h("div", { class: "xrd-pair" }, field(`${t("inLow")} (${unit})`, number(hist.limits[0], limit(0))), field(`${t("inHigh")} (${unit})`, number(hist.limits[1], limit(1))))),
    h("div", { class: "xrd-wide", key: "hg-background" }, block(t("hgBackground"), field(t("inBackground"), number(hist.background.coeffs.length, { id: "set_histogram", args: (v: number) => ({ background_terms: v }) }, { min: 1, max: 36, step: 1 })))),
    block(
      t("hgInstrument"),
      radiation === "tof"
        ? facts([[t("inRadiation"), t("radTof")], ["difC", fmt(inst.tof?.difC)], ["2θ", fmt(inst.tof?.["2-theta"])]])
        : [
            field(t("inRadiation"), select(radiation, [["xray", t("radXray")], ["neutron", t("radNeutron")]], { id: "set_instrument", args: (v: string) => ({ radiation: v }) })),
            h("div", { class: "xrd-pair" }, field(t("lambda"), number(inst.lam ?? null, { id: "set_instrument", args: (v: number) => ({ wavelength: v }) })), field(t("inPolarization"), number((inst.polariz as number) ?? null, { id: "set_instrument", args: (v: number) => ({ polarization: v }) }))),
            inst.lam2 !== undefined && h("p", { class: "ui-meta" }, `λ2 ${fmt(inst.lam2, 7)} Å, I2/I1 ${fmt(inst.i2_i1, 4)}`),
          ],
      h("div", { class: "xrd-row" }, btn(c, "set_instrument", { preset: "cuka1" }, "Cu Kα1"), btn(c, "set_instrument", { preset: "cuka12" }, "Cu Kα1 + Kα2"), btn(c, "load_instrument"), radiation !== "tof" && btn(c, "export_instprm")),
      !c.reg.available("set_profile_source") &&
        h(
          "div",
          { class: "xrd-wide" },
          field(
            t("inProfileSource"),
            select(hist.profile_source ?? "instrument", [["instrument", t("psInstrument")], ["sample-derived", t("psSample")], ["standard", t("psStandard")]], { id: "set_profile_source", args: (v: string) => ({ source: v }) }),
            hist.profile_source === "sample-derived" ? t("psSampleHint") : hist.profile_source === "standard" && (hist.calibration ?? null),
          ),
        ),
    ),
    block(
      t("hgSample"),
      field(
        t("inGeometry"),
        select(hist.geometry, [["Debye-Scherrer", t("geoDS")], ["Bragg-Brentano", t("geoBB")]], { id: "set_histogram", args: (v: string) => ({ geometry: v }) }, { disabled: radiation === "tof" }),
      ),
    ),
  ];
}

function phase(c: Ctx, i: number): Child[] {
  const p = c.app.store.project;
  const ph = p.phases[i];
  const cages = p.cages.flatMap((g, index) => (g.phase === ph.name ? [{ ...g, index }] : []));
  const names = FRAMEWORKS[ph.framework ?? ""] ? Object.keys(FRAMEWORKS[ph.framework ?? ""]) : ph.framework ? ["cation"] : [];
  return [
    block(
      t("rePhase"),
      field(t("inName"), h("input", { class: "ui-input", type: "text", value: ph.name, maxlength: 60, cmd: { id: "set_phase", args: (name: string) => ({ phase: i, name }) } })),
      facts([[t("inSpaceGroup"), ph.space_group], [t("inCell"), cellText(ph.cell)], [t("inAtoms"), ph.atoms.length]]),
      h("div", { class: "xrd-row" }, btn(c, "show_view", { view: "structure" }, t("view_structure")), btn(c, "export_cif", { phase: i }), btn(c, "remove_phase", { phase: i }, undefined, "ui-btn--quiet")),
    ),
    wide(
      t("inCages"),
      field(t("inFramework"), select(ph.framework ?? "", [...(ph.framework ? [] : [["", t("inNone")] as [string, string]]), ...[...Object.keys(FRAMEWORKS), ...Object.keys(SEMI)].map((k) => [k, k] as [string, string])], { id: "set_phase", args: (v: string) => ({ phase: i, framework: v }) })),
      cages.length
        ? h(
            "ul",
            { class: "xrd-list" },
            cages.map((g) => h("li", null, h("span", null, h("strong", null, g.cage), ` ${t("inPerCell", { n: g.cages_per_cell })}: ${g.atoms.join(" ")}`), h("button", { class: "ui-btn ui-btn--sm ui-btn--quiet", "aria-label": `${t("c_remove_cage")} ${g.cage}`, cmd: { id: "remove_cage", args: { index: g.index } } }, t("inRemove")))),
          )
        : h("p", { class: "ui-meta" }, t("inNoCages")),
      names.length > 0 &&
        h(
          "form",
          { class: "xrd-form", "data-reset": true, cmd: { id: "add_cage", args: (f: Record<string, string>) => ({ phase: i, cage: f.cage, atoms: f.atoms.trim().split(/[\s,]+/).filter(Boolean) }) } },
          h("div", { class: "xrd-pair" }, field(t("inCage"), h("select", { class: "ui-select", name: "cage" }, names.map((n) => h("option", { value: n }, n)))), field(t("inCageAtoms"), h("input", { class: "ui-input", name: "atoms", required: true, spellcheck: "false" }))),
          h("button", { class: "ui-btn ui-btn--sm", type: "submit" }, t("inAdd")),
        ),
      h("div", { class: "xrd-row" }, btn(c, "add_hydrate_constraints", {}, t("inHydrate"))),
      h("div", { class: "xrd-row" }, h("span", { class: "ui-meta" }, t("inPseudo")), (["guests", "water", "both"] as const).map((which) => btn(c, "use_pseudo_atoms", { which }, t(`pseudo_${which}`)))),
    ),
    guests(c, i),
    sites(c, i),
  ];
}

/** Where the atoms of a phase sit, once asked for; the table belongs to the project as it was then. */
function sites(c: Ctx, i: number): VNode {
  const ph = c.app.store.project.phases[i];
  const got = c.app.sites.get(ph.name);
  const report = got && got.revision === c.app.store.revision ? got.report : null;
  const changed = new Set(report?.changes.map((x) => x.label));
  const notes = report?.rows.flatMap((r) => (r.notes ?? []).map((n) => `${r.label}: ${n}`)) ?? [];
  return h(
    "div",
    { key: t("siTitle") },
    block(
      t("siTitle"),
      report
        ? table(
            t("siTitle"),
            [t("stLabel"), t("stType"), t("siSites"), t("siWyckoff"), t("siSymmetry"), t("inCage")],
            report.rows.map((r) =>
              row(
                h("th", { scope: "row" }, r.label, changed.has(r.label) && h("span", { class: "ui-tag ui-tag--warning xrd-mark" }, t("siChanged"))),
                r.element,
                num(r.mult === r.stored_mult ? r.mult : t("siStored", { mult: r.mult, stored: r.stored_mult })),
                r.wyckoff ?? "",
                r.site_symmetry,
                r.cage ? `${r.cage} · ${(r.cage_distance ?? 0).toFixed(2)} Å` : "",
              ),
            ),
          )
        : h("p", { class: "ui-meta" }, t(got ? "siStale" : "siHint")),
      report && report.changes.length > 0 && h("ul", { class: "xrd-list", "aria-label": t("siChanges") }, report.changes.map((x) => h("li", null, x.note))),
      notes.length > 0 && h("ul", { class: "xrd-list", "aria-label": t("siNotes") }, notes.map((n) => h("li", null, n))),
      h("div", { class: "xrd-row" }, btn(c, "site_report", { phase: i }, t(report ? "siAgain" : "siShow"))),
    ),
  );
}

/** The form of a new hydrate phase; a refusal stands on the line it is about. */
function builder(c: Ctx): Child[] {
  const err = c.app.builderError;
  const why = c.reg.available("build_phase");
  const on = (field: string, k: number | null = null): Child => {
    if (!err || err.field !== field) return null;
    if (field === "guest" && formRows[err.row ?? -1] !== k) return null;
    return h("p", { class: "ui-callout ui-callout--negative xrd-line-error", role: "alert" }, err.message);
  };
  // The framework is chosen in this form and not known before it is sent: the list is in the library's own order.
  const list = (k: number): GuestList => ({ slot: `build${k}`, scope: "build", name: `molecule${k}`, none: t("buNoGuest"), label: t("buMoleculeOf", { n: k + 1 }) });
  const options = (list: [string, string][]) => list.map(([v, label]) => h("option", { value: v }, label));
  return [
    wide(
      t("buTitle"),
      h("p", { class: "ui-meta" }, t("buNote")),
      h(
        "form",
        { class: "xrd-form", cmd: { id: "build_phase", args: (f: Record<string, string>) => ({ ...builderArgs(f) }) } },
        field(t("inFramework"), h("select", { class: "ui-select", name: "framework" }, options(["sI", "sII", "sH", "TBAB", "TBPB"].map((k) => [k, k])))),
        on("framework"),
        field(t("inName"), h("input", { class: "ui-input", name: "name", type: "text", maxlength: 60 }), t("buNameHint")),
        on("name"),
        field(t("buCell"), h("input", { class: "ui-input xrd-num", name: "cell", type: "text", spellcheck: "false", placeholder: "11.88 11.88 11.88 90 90 90" }), t("buCellHint")),
        on("cell"),
        h(
          "fieldset",
          { class: "xrd-set-row" },
          h("legend", { class: "ui-field__label" }, t("buGuests")),
          guestFilter(c, list(0)),
          Array.from({ length: GUEST_ROWS }, (_, k) => [
            h(
              "div",
              { class: "xrd-guest-row", key: `g${k}` },
              guestSelect(c, list(k)),
              h("select", { class: "ui-select", name: `cage${k}`, "aria-label": t("buCageOf", { n: k + 1 }) }, options(["SC", "MC", "LC"].map((x) => [x, x]))),
              h("input", { class: "ui-input xrd-num", name: `theta${k}`, type: "number", min: 0, max: 1, step: "any", value: "1", "aria-label": t("buThetaOf", { n: k + 1 }) }),
              h("label", { class: "ui-check" }, h("input", { type: "checkbox", name: `full${k}` }), h("span", null, t("buFull"))),
            ),
            guestInfo(guestChoice(c, list(k)).chosen),
            on("guest", k),
          ]),
          h("span", { class: "ui-meta" }, t("buGuestsHint")),
        ),
        field(t("buTemplate"), h("select", { class: "ui-select", name: "hypothesis" }, options([["", t("buNoTemplate")], ...(["SC_only", "SC_LC", "pure"] as const).map((n) => [n, t(`tpl_${n}`)] as [string, string])])), t("buTemplateHint")),
        on("form"),
        h("button", { class: "ui-btn ui-btn--sm ui-btn--primary", type: "submit", disabled: !!why, title: why ? t(why) : null }, t("buBuild")),
      ),
    ),
  ];
}

/** The guest molecules of a phase: who sits in which cage, and where each one starts. */
function guests(c: Ctx, i: number): VNode {
  const p = c.app.store.project;
  const ph = p.phases[i];
  const cages = Object.keys(FRAMEWORKS[ph.framework ?? ""] ?? {});
  if (!cages.length) return wide(t("guTitle"), h("p", { class: "ui-meta" }, t("guNoFramework")));
  const rows = guestRows(p, ph);
  const list: GuestList = { slot: "place", scope: "place", name: "molecule" };
  return wide(
    t("guTitle"),
    rows.length
      ? h(
          "ul",
          { class: "xrd-list xrd-guests" },
          rows.map((g) => {
            const who = { phase: i, guest: g.guest, cage: g.cage };
            const name = t("guIn", { guest: g.guest, cage: g.cage });
            return h(
              "li",
              { key: `${g.guest} ${g.cage}` },
              h(
                "div",
                { class: "xrd-guest__head" },
                h("span", null, h("strong", null, name), g.theta !== null && ` · θ ${fmt(g.theta, 4)}`, g.full && ` · ${t("guFull")}`),
                h("button", { class: "ui-btn ui-btn--sm ui-btn--quiet", "aria-label": `${t("c_remove_guest")}: ${name}`, cmd: { id: "remove_guest", args: who } }, t("inRemove")),
              ),
              h(
                "div",
                { class: "xrd-row", role: "group", "aria-label": `${t("guStart")}: ${name}` },
                h("span", { class: "ui-meta" }, t("guStart")),
                btn(c, "apply_pose", { ...who, from: "centre" }, t("guCentre")),
                btn(c, "search_pose", who, t("guSearch")),
                btn(c, "search_pose", { ...who, start: "current" }, t("guSearchHere")),
                btn(c, "pose_from_md", { phase: i, guests: [g.guest] }, t("guFromMd")),
              ),
            );
          }),
        )
      : h("p", { class: "ui-meta" }, t("guNone")),
    guestFilter(c, list),
    h(
      "form",
      {
        class: "xrd-form",
        "data-reset": true,
        cmd: { id: "place_guest", args: (f: Record<string, string>) => ({ phase: i, molecule: f.molecule, cage: f.cage, theta: Number(f.theta), replace: f.replace === "on" }) },
      },
      h(
        "div",
        { class: "xrd-pair" },
        field(t("guMolecule"), guestSelect(c, list)),
        field(t("inCage"), h("select", { class: "ui-select", name: "cage" }, cages.map((n) => h("option", { value: n }, n)))),
      ),
      guestInfo(guestChoice(c, list).chosen),
      field(t("guTheta"), h("input", { class: "ui-input xrd-num", name: "theta", type: "number", step: "any", min: 0, value: "1", required: true })),
      h("label", { class: "ui-check" }, h("input", { type: "checkbox", name: "replace", defaultChecked: p.cages.some((g) => g.phase === ph.name && !g.guest) }), h("span", null, t("guReplace"))),
      h("button", { class: "ui-btn ui-btn--sm", type: "submit", disabled: !!c.reg.available("place_guest"), title: c.reg.available("place_guest") ? t(c.reg.available("place_guest")!) : null }, t("guAdd")),
    ),
    h(
      "div",
      { class: "xrd-row", role: "group", "aria-label": t("guTemplate") },
      h("span", { class: "ui-meta" }, t("guTemplate")),
      (["SC_only", "SC_LC", "pure"] as const).map((name) => btn(c, "place_guest", { phase: i, hypothesis: name }, t(`tpl_${name}`))),
    ),
    h("p", { class: "ui-meta" }, t("guTemplateNote")),
  );
}

function scaleField(id: string, name: string, scale: number, cell: number[]): VNode {
  return h(
    "div",
    { class: "ui-field" },
    h("span", { class: "ui-field__label xrd-field-row" }, h("span", null, t("inScale")), h("output", null, `×${scale.toFixed(4)}`)),
    h("input", { class: "xrd-range", type: "range", min: 0.97, max: 1.03, step: 0.0001, value: String(scale), "aria-label": t("refScale", { name }), cmd: { id: "set_overlay", args: (v: number) => ({ id, scale: v }) } }),
    h("div", { class: "xrd-cell" }, cellText(cell, scale)),
  );
}

function overlay(c: Ctx, id: string): Child[] {
  const ref = c.app.refs.find((r) => r.id === id);
  const cif = c.app.cifs.find((x) => x.id === id);
  const o = (ref ?? cif)!;
  const name = ref ? ref.label : cif!.name;
  const cell = ref ? ref.cell : cif!.info.cell;
  const type = c.app.store.project.histogram.instrument.type;
  return [
    block(
      name,
      check(t("inShown"), o.on, { id: "set_overlay", args: (on: boolean) => ({ id, on }) }),
      ref && type !== "PXC" && h("p", { class: "ui-meta" }, t("inNeutronRef")),
      scaleField(id, name, o.scale, cell),
      cif && facts([[t("inSpaceGroup"), cif.info.space_group ?? t("inNone")], [t("inAtoms"), cif.info.atoms.length]]),
      h("div", { class: "xrd-row" }, btn(c, "add_phase", { structure: id }, t("inAddPhase"), "xrd-wide"), cif && btn(c, "remove_overlay", { id }, t("inRemove"), "ui-btn--quiet")),
      h("p", { class: "ui-meta" }, t("refsNote")),
    ),
    cif && cif.info.warnings.length > 0 && block(t("inWarnings"), h("ul", { class: "xrd-list" }, cif.info.warnings.map((w) => h("li", null, w)))),
  ];
}

function gro(c: Ctx): Child[] {
  const md = c.app.md!;
  const els = Object.entries(md.info.elements).map(([e, n]) => `${e} ${n}`).join(", ");
  return [
    block(
      md.name,
      facts([[t("inAtoms"), `${md.info.atoms} (${els})`], [t("inFrames"), md.info.frames]]),
      check(t("inShown"), md.on, { id: "set_overlay", args: (on: boolean) => ({ id: "md", on }) }),
      md.info.frames > 1 && field(t("inFrame"), number(md.frame, { id: "set_md_frame", args: (frame: number) => ({ frame }) }, { min: 0, max: md.info.frames - 1, step: 1 })),
      check(t("inMdH"), md.includeH, { id: "set_md_frame", args: (include_h: boolean) => ({ include_h }) }),
      field(t("inMdUiso"), number(md.uiso, { id: "set_md_frame", args: (uiso: number) => ({ uiso }) }, { min: 0, max: 0.1, step: 0.001 })),
      scaleField("md", md.name, md.scale, md.info.cell),
      c.app.mdBusy && h("p", { class: "ui-meta xrd-busy" }, t("inMdBusy")),
      h("div", { class: "xrd-row" }, btn(c, "remove_overlay", { id: "md" }, t("inRemove"), "ui-btn--quiet")),
    ),
  ];
}

function trajectory(c: Ctx, id: string): Child[] {
  const x = c.app.trajectories.find((y) => y.id === id);
  if (!x) return project(c);
  const f = x.index?.frames ?? [];
  return [
    block(
      x.file.name,
      facts([
        [t("inFrames"), f.length ? `${f.length} (${fmt(f[0].time, 5)} to ${fmt(f[f.length - 1].time, 5)} ps)` : "0"],
        [t("inAtoms"), f[0]?.atoms ?? 0],
        [t("inTopology"), x.topology?.name ?? t("inTopologyNone")],
      ]),
      x.index?.cut && h("p", { class: "ui-meta" }, x.index.cut),
      h("div", { class: "xrd-row" }, btn(c, "load_topology", { trajectory: id }), btn(c, "show_view", { bottom: "md" }, t("mdTools")), btn(c, "remove_overlay", { id }, t("inRemove"), "ui-btn--quiet")),
    ),
  ];
}

function image(c: Ctx, id: string): Child[] {
  const i = c.app.image(id)!;
  const k = i.controls as Record<string, never>;
  const one = (name: string, label: string, props = {}) => field(label, number((k[name] as number | undefined) ?? null, { id: "set_image_controls", args: (v: number) => ({ image: id, [name]: v }) }, props));
  const two = (name: string, label: string) => {
    const v = k[name] as [number, number] | undefined;
    const read = (s: string) => s.split(/[\s,]+/).filter(Boolean).map(Number);
    return field(label, h("input", { class: "ui-input xrd-num", type: "text", inputmode: "decimal", value: v?.map((x) => fmt(x)).join(", ") ?? "", cmd: { id: "set_image_controls", args: (s: string) => ({ image: id, [name]: read(s) }) } }));
  };
  return [
    block(
      i.name,
      facts([
        [t("view_image"), t("imgInfo", { w: i.info.width, h: i.info.height, max: fmt(i.info.max) })],
        [t("imgControls"), i.controlsFrom ? t("imgControlsFrom", { name: i.controlsFrom }) : t("imgControlsNone")],
        [t("imgMask"), i.mask?.name ?? t("imgNoMask")],
      ]),
      h("div", { class: "xrd-row" }, btn(c, "load_image_controls", { image: id }), btn(c, "load_mask", { image: id })),
      h("div", { class: "xrd-row" }, btn(c, "integrate_image", { image: id }, t("imgIntegrate"), "ui-btn--primary")),
      c.reg.available("integrate_image") === "whyNoGeometry" && h("p", { class: "ui-meta" }, t("whyNoGeometry")),
      i.result && h("p", { class: "ui-meta" }, t("imgResult", { n: i.result.two_theta.length, px: i.result.pixels_used })),
    ),
    block(
      t("imgControls"),
      h("div", { class: "xrd-pair" }, one("distance", t("imgDistance")), one("wavelength", t("imgWavelength"))),
      two("center", t("imgCenter")),
      h("div", { class: "xrd-pair" }, one("tilt", t("imgTilt")), one("rotation", t("imgRotation"))),
      two("pixelSize", t("imgPixel")),
      two("IOtth", t("imgRange")),
      one("outChannels", t("imgChannels"), { step: 1 }),
      h("div", { class: "xrd-row" }, btn(c, "remove_overlay", { id }, t("inRemove"), "ui-btn--quiet")),
    ),
  ];
}

/** A block for setting up a fit, which phones do not show. */
const wide = (title: string, ...kids: Child[]): VNode => h("div", { class: "xrd-wide", key: title }, block(title, ...kids));

/** Settings are a centre view of the same kind of controls. */
export function settingsView(c: Ctx): VNode {
  const s = c.app.settings;
  const set = (key: string) => (value: string) => ({ id: "set_setting", args: { key, value } });
  const sw = (key: "lens" | "ticks" | "scene", label: string, hint: string) =>
    h("label", { class: "xrd-switch" }, h("span", { class: "xrd-switch__text" }, h("span", null, label), h("small", { class: "ui-meta" }, hint)), h("input", { type: "checkbox", role: "switch", checked: s[key], cmd: { id: "set_setting", args: (v: boolean) => ({ key, value: String(v) }) } }));
  return h(
    "div",
    { class: "xrd-settings", key: "settings" },
    block(
      t("setLook"),
      segmented("theme", t("theme"), s.theme, [["system", t("themeAuto")], ["dark", t("themeNight")], ["light", t("themeDay")]], set("theme")),
      segmented("lang", t("language"), s.lang, [["ko", "한국어"], ["en", "English"]], set("lang")),
      segmented("motion", t("motion"), s.motion, [["auto", t("motionAuto")], ["on", t("motionOn")], ["off", t("motionOff")]], set("motion")),
      h("p", { class: "ui-meta" }, t("motionHint")),
      sw("lens", t("lens"), t("lensHint")),
    ),
    block(
      t("setPlot"),
      sw("ticks", t("ticks"), t("ticksHint")),
      sw("scene", t("scene"), t("sceneHint")),
      segmented("preset", t("plPreset"), s.preset, [["brand", t("presetBrand")], ["gsas", t("presetGsas")], ["fullprof", t("presetFullprof")]], (preset) => ({ id: "set_plot_preset", args: { preset } })),
      h("p", { class: "ui-meta" }, t("presetHint")),
    ),
    block(
      t("setHelp"),
      h("div", { class: "xrd-row" }, btn(c, "start_tour", {}, t("tourStart")), btn(c, "reset_settings", {}, t("reset")), btn(c, "reset_layout", {}, t("resetLayout"))),
      h("p", { class: "ui-meta" }, t("layoutHint")),
      h("h4", { class: "ui-field__label" }, t("shortcuts")),
      h("dl", { class: "xrd-keys" }, h("dt", null, h("kbd", { class: "xrd-kbd" }, "Ctrl K"), " ", h("kbd", { class: "xrd-kbd" }, "⌘K")), h("dd", null, t("scPalette")), h("dt", null, ["→", "←", "Esc"].map((x) => h("kbd", { class: "xrd-kbd" }, x))), h("dd", null, t("scTour"))),
      h("h4", { class: "ui-field__label" }, t("scPlotKeys")),
      h("p", { class: "ui-meta" }, t("scPlotKeysHint")),
      h(
        "dl",
        { class: "xrd-keys", id: "plot-keys" },
        ([["n", "keyLog"], ["s", "keySqrt"], ["q", "keyQ"], ["t", "keyD"], ["w", "keyWeighted"], ["X", "keyCum"], ["b", "keyBkg"]] as const).flatMap(([k, name]) => [h("dt", null, h("kbd", { class: "xrd-kbd" }, k)), h("dd", null, t(name))]),
        h("dt", null, h("kbd", { class: "xrd-kbd" }, "Shift"), " + ", t("keyDrag")),
        h("dd", null, t("keyPan")),
      ),
      c.app.engine && h("p", { class: "ui-meta" }, `CLAVISXRD ${c.app.engine.version}`),
    ),
  );
}
