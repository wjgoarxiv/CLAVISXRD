// SPDX-License-Identifier: Apache-2.0
// The list of guest molecules a form chooses from, and a line about the one chosen. The list holds what the loaded
// engine can place and the project's own molecules; every molecule is offered for every framework and cage.
import { t } from "../i18n";
import { filterGuests, groupGuests, guestLabel, type GuestEntry, type GuestGroup } from "../guests";
import { h, type Child, type VNode } from "../ui/vdom";
import { field, type Ctx } from "./common";

/** A list this long gets a field to find a molecule in. */
export const GUEST_FILTER_FROM = 12;

export interface GuestList {
  /** Where the choice is kept until the form is sent: place, build0…, molecule. */
  slot: string;
  /** Which filter narrows it: place, build, molecule. */
  scope: string;
  /** The form field. */
  name: string;
  /** The line for no molecule, where a row may stay empty. */
  none?: string;
  label?: string;
}

const heading = (group: GuestGroup): string => t(group === "project" ? "glProject" : "glBuiltIn");

/** What a list shows now: its lines under their headings and the molecule chosen in it. */
export function guestChoice(c: Ctx, o: GuestList): { groups: { group: GuestGroup; guests: GuestEntry[] }[]; value: string; chosen: GuestEntry | null } {
  const all = c.app.guests;
  const pick = c.app.guestPick[o.slot];
  const kept = pick !== undefined && all.some((g) => g.name === pick) ? pick : undefined;
  const shown = filterGuests(all, c.app.guestFilter[o.scope] ?? "", kept === undefined ? [] : [kept]);
  const groups = groupGuests(shown);
  const value = kept ?? (o.none !== undefined ? "" : (groups[0]?.guests[0]?.name ?? ""));
  return { groups, value, chosen: all.find((g) => g.name === value) ?? null };
}

/** The select of a form: the built-in molecules, then the project's. */
export function guestSelect(c: Ctx, o: GuestList): VNode {
  const { groups, value } = guestChoice(c, o);
  const line = (g: GuestEntry) => h("option", { value: g.name }, guestLabel(g));
  return h(
    "select",
    { class: "ui-select", name: o.name, value, "aria-label": o.label ?? null, cmd: { id: "guest_pick", args: (name: string) => ({ slot: o.slot, name }) } },
    o.none !== undefined && h("option", { value: "" }, o.none),
    groups.length > 1 ? groups.map((x) => h("optgroup", { label: heading(x.group) }, x.guests.map(line))) : groups.flatMap((x) => x.guests.map(line)),
  );
}

/**
 * The field that narrows the lists of a scope as it is typed in, with how many molecules it leaves. A short library has
 * none. It belongs to no form, so that Enter in it sends nothing.
 */
export function guestFilter(c: Ctx, o: GuestList): Child {
  const of = c.app.guests.length;
  if (of < GUEST_FILTER_FROM) return null;
  const text = c.app.guestFilter[o.scope] ?? "";
  // What the text finds; a molecule chosen before stays in its list beside these and is not counted.
  const shown = filterGuests(c.app.guests, text).length;
  return field(
    t("glFind"),
    h("input", { class: "ui-input", type: "search", form: "xrd-no-form", "data-live": true, spellcheck: "false", autocomplete: "off", value: text, placeholder: t("glFindHint"), cmd: { id: "guest_filter", args: (v: string) => ({ scope: o.scope, text: v }) } }),
    h("span", { role: "status" }, text.trim() ? (shown ? t("glFound", { n: shown, of }) : t("glNoMatch", { of })) : t("glCount", { of })),
  );
}

/** The molecule chosen: name, title, formula, atoms, and where the geometry of a built-in one comes from. */
export function guestInfo(g: GuestEntry | null): Child {
  if (!g) return null;
  const note = g.source === "project" ? t("glOwn") : g.geometry ? t("glGeometry", { source: g.geometry }) : null;
  return h(
    "div",
    { class: "xrd-guest-info" },
    h("p", null, [g.name, g.title, g.formula !== g.name && g.formula, t("glAtoms", { n: g.atoms })].filter(Boolean).join(" · ")),
    note && h("p", { class: "ui-meta" }, note),
  );
}
