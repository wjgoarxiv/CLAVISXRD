// SPDX-License-Identifier: Apache-2.0
// The ribbon: the commands of the registry in tabs that follow the work, file to view.
import { RIBBONS, type App, type Ribbon } from "./app";
import type { Args, Registry } from "./commands/registry";
import { t, type Key } from "./i18n";
import type { IconName } from "./icons/icons";
import { btn, icon, withIcon, type Ctx } from "./views/common";
import { h, type VNode } from "./ui/vdom";

/**
 * A button of a command without arguments, or with fixed ones; or a menu of the command's palette
 * lines. A command with exactly one palette line (an on/off switch) is that line's button.
 */
export type Item = ({ id: string; args?: Args; label?: Key } | { menu: string; label: Key }) & { icon: IconName };
export interface Group {
  label: Key;
  items: Item[];
}

export const TAB_ICONS: Record<Ribbon, IconName> = { file: "file", phases: "layers", fit: "target", analyze: "activity", export: "download", view: "eye" };

export const RIBBON: Record<Ribbon, Group[]> = {
  file: [
    { label: "rbOpen", items: [{ id: "load_data", label: "rbData", icon: "file-chart-line" }, { id: "load_instrument", label: "rbInstrument", icon: "gauge" }, { id: "load_cif", label: "rbCifFile", icon: "file-text" }, { id: "load_image", label: "rbImageFile", icon: "image" }, { id: "load_gpx", label: "rbGpx", icon: "package" }, { id: "open_project", label: "rbProjectFile", icon: "folder-open" }] },
    { label: "rbSamples", items: [{ menu: "load_sample", label: "rbSampleMenu", icon: "flask-conical" }] },
    { label: "rbMd", items: [{ id: "load_gro", label: "rbGro", icon: "box" }, { id: "load_trajectory", label: "rbTrajectory", icon: "film" }, { id: "load_topology", label: "rbTopology", icon: "network" }] },
    { label: "rbProject", items: [{ id: "clear", icon: "eraser" }] },
  ],
  phases: [
    { label: "rbReferences", items: [{ menu: "add_phase", label: "rbAddPhase", icon: "square-plus" }, { menu: "set_overlay", label: "rbOverlay", icon: "layers" }] },
    { label: "rbBuild", items: [{ id: "show_view", args: { select: "builder" }, label: "rbHydrateBuilder", icon: "hexagon" }, { id: "show_view", args: { select: "molecule" }, label: "rbMoleculeBuilder", icon: "atom" }] },
    { label: "rbModel", items: [{ id: "add_hydrate_constraints", icon: "link" }, { menu: "use_pseudo_atoms", label: "rbPseudo", icon: "circle-dot" }] },
  ],
  fit: [
    { label: "rbRun", items: [{ id: "run_fit", label: "rbRunFit", icon: "play" }, { id: "calculate", label: "rbCalculate", icon: "calculator" }] },
    { label: "rbRecipe", items: [{ menu: "set_recipe", label: "rbRecipeMenu", icon: "list-ordered" }, { menu: "set_instrument", label: "rbWavelength", icon: "waves" }] },
    { label: "rbOptions", items: [{ menu: "set_refine_orientation", label: "rbOrientation", icon: "rotate-3d" }, { menu: "set_refine_background", label: "rbBackground", icon: "mountain" }, { menu: "set_full_cage_at_one", label: "rbFullCage", icon: "circle-check" }, { menu: "set_hold_guest_uiso", label: "rbHoldUiso", icon: "lock" }] },  ],
  analyze: [
    { label: "rbSeries", items: [{ id: "series_add", label: "rbSeriesAdd", icon: "list-plus" }, { id: "show_view", args: { bottom: "series" }, label: "rbSeriesPanel", icon: "activity" }] },
    { label: "rbMd", items: [{ id: "md_uiso", label: "rbMdUiso", icon: "thermometer" }, { id: "md_average", label: "rbMdAverage", icon: "sigma" }, { id: "md_box_pattern", label: "rbMdBox", icon: "box" }, { id: "pose_from_md", label: "rbMdPose", icon: "move-3d" }] },
    { label: "rbImage", items: [{ id: "integrate_image", label: "rbIntegrate", icon: "scan" }, { id: "show_view", args: { view: "image" }, label: "rbImagePanel", icon: "image" }] },
    { label: "rbStats", items: [{ id: "show_covariance", label: "rbCorrelation", icon: "grid-3x3" }] },
  ],
  export: [
    { label: "rbProject", items: [{ id: "export_project", label: "rbSaveProject", icon: "save" }, { id: "export_bundle", label: "rbSaveBundle", icon: "package" }, { menu: "export_cif", label: "rbCif", icon: "file-text" }, { id: "export_instprm", label: "rbSaveInstprm", icon: "file-cog" }] },
    { label: "rbResults", items: [{ menu: "export_results", label: "rbSaveResults", icon: "sigma" }, { id: "export_csv", label: "rbSaveCurves", icon: "table" }, { id: "export_reflections", label: "rbSaveReflections", icon: "table" }, { id: "export_powder_cif", label: "rbSavePowderCif", icon: "file-text" }, { id: "series_csv", label: "rbSaveSeries", icon: "sheet" }, { id: "export_covariance", label: "rbSaveCorrelation", icon: "grid-3x3" }] },
    { label: "rbFigure", items: [{ menu: "export_figure", label: "rbFigureMenu", icon: "image-down" }] },
  ],
  view: [
    { label: "rbPlot", items: [{ id: "reset_zoom", label: "rbResetZoom", icon: "maximize" }, { menu: "set_axis", label: "rbAxis", icon: "move-horizontal" }, { menu: "set_plot_scale", label: "rbScale", icon: "ruler" }, { menu: "set_plot_diff", label: "rbDiff", icon: "diff" }, { id: "toggle_cumulative_chi2", label: "rbCumulative", icon: "trending-up" }] },
    { label: "rbColors", items: [{ menu: "set_plot_preset", label: "rbPreset", icon: "palette" }] },
    { label: "rbPage", items: [{ menu: "set_setting", label: "rbSettings", icon: "settings" }, { id: "reset_layout", label: "rbResetLayout", icon: "panels-top-left" }, { id: "start_tour", label: "rbTour", icon: "compass" }] },
  ],
};

/** The tab strip: the chosen tab again folds the commands away or brings them back. */
export function ribbonTabs(app: App): VNode {
  return h(
    "div",
    { class: "ui-tabs xrd-tabs xrd-ribbon__tabs", role: "tablist", "aria-label": t("rbAria") },
    RIBBONS.map((id) => {
      const on = id === app.ribbon;
      return h(
        "button",
        { role: "tab", id: `ribbon-${id}`, "aria-controls": app.ribbonOpen ? "ribbon" : null, "aria-selected": String(on), "aria-expanded": on ? String(app.ribbonOpen) : null, tabindex: on ? "0" : "-1", title: on ? t(app.ribbonOpen ? "rbFold" : "rbUnfold") : null, cmd: { id: "show_view", args: { ribbon: id, ribbonOpen: !(on && app.ribbonOpen) } } },
        icon(TAB_ICONS[id]),
        h("span", null, t(`rb_${id}` as Key)),
      );
    }),
  );
}

/** The groups of the chosen tab. The first command of a tab is the step the tab is for, drawn larger. */
export function ribbonBody(c: Ctx): VNode[] {
  return RIBBON[c.app.ribbon].map((g, gi) => h("section", { class: "xrd-ribbon__group", key: `${c.app.ribbon}-${g.label}`, "aria-label": t(g.label) }, h("div", { class: "xrd-ribbon__items" }, g.items.map((it, i) => item(c, it, gi === 0 && i === 0 ? MAIN : ""))), h("span", { class: "xrd-ribbon__label", "aria-hidden": "true" }, t(g.label))));
}

const MAIN = "xrd-ribbon__main";

function item(c: Ctx, it: Item, cls: string): VNode {
  // A short label in the ribbon keeps the command's full name under the pointer.
  if ("id" in it) {
    const label = it.label ? t(it.label) : t(c.reg.get(it.id)!.title);
    return btn(c, it.id, it.args ?? {}, withIcon(it.icon, label), `ui-btn--quiet ${cls}`.trim(), c.reg.available(it.id) ? { "aria-label": label } : { title: t(c.reg.get(it.id)!.title), "aria-label": label });
  }
  return menu(c.reg, c.app, it.menu, t(it.label), it.icon, cls);
}

function menu(reg: Registry<App>, app: App, id: string, label: string, ic: IconName, cls = ""): VNode {
  const cmd = reg.get(id)!;
  const why = cmd.available(app);
  const lines = why ? [] : (cmd.entries?.(app) ?? []);
  // An on/off switch says its state by being pressed; its line, what a click does, is the title.
  const base = `ui-btn ui-btn--sm ui-btn--quiet ${cls}`.trim();
  if (lines.length === 1 && typeof lines[0].args.on === "boolean") return h("button", { type: "button", class: `${base} xrd-ribbon__toggle`, cmd: { id, args: lines[0].args }, "aria-pressed": String(!lines[0].args.on), title: lines[0].title, "aria-label": label }, withIcon(ic, label));
  if (lines.length === 1) return h("button", { type: "button", class: base, cmd: { id, args: lines[0].args }, title: label, "aria-label": lines[0].title }, withIcon(ic, lines[0].title));
  if (!lines.length) return h("button", { type: "button", class: base, disabled: true, title: why ? t(why) : t("rbNothing"), "aria-label": label }, withIcon(ic, `${label} ▾`));
  return h(
    "details",
    { class: "xrd-menu xrd-ribbon__menu", key: `menu-${id}` },
    h("summary", { class: base, "aria-label": label }, withIcon(ic, `${label} ▾`)),
    h(
      "div",
      { class: "xrd-menu__list" },
      lines.map((e) => h("button", { type: "button", class: "ui-btn ui-btn--sm ui-btn--quiet xrd-ribbon__line", cmd: { id, args: e.args }, "aria-current": e.hint === t("current") ? "true" : null }, e.title, e.hint ? h("span", { class: "ui-meta" }, ` · ${e.hint}`) : null)),
    ),
  );
}
