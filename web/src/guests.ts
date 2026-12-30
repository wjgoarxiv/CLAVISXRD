// SPDX-License-Identifier: Apache-2.0
// The guest molecules as the page lists them: those the loaded engine can place, then the project's own. The built-in
// list only saves building a common guest by hand: an entry is a rigid molecule with its formula and where its
// geometry comes from. Which structure and cage a guest goes into is the user's choice; nothing here says.
import type { Molecule } from "./engine";
import { formula } from "./molecule";

export type GuestGroup = "built-in" | "project";

export interface GuestEntry {
  name: string;
  title: string;
  /** The library's formula, or the one counted from the atoms. */
  formula: string;
  atoms: number;
  source: GuestGroup;
  /** Where the geometry of a built-in molecule comes from; null for a molecule of the project or an entry that does not say. */
  geometry: string | null;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The molecules that can be placed: the engine's, then the project's. */
export function guestEntries(builtin: Molecule[], own: Molecule[] = []): GuestEntry[] {
  const entry = (m: Molecule, source: GuestGroup): GuestEntry => ({
    name: m.name,
    title: m.title ?? "",
    formula: (source === "built-in" && text(m.formula)) || formula({ elements: m.elements, xyz: m.xyz, bonds: [] }),
    atoms: m.elements.length,
    source,
    geometry: source === "built-in" ? text(m.source) : null,
  });
  // A molecule of the project under a built-in name stands for it, as the engine reads such a project: listed once, as the project's.
  const shadowed = new Set(own.map((m) => m.name));
  return [...builtin.filter((m) => !shadowed.has(m.name)).map((m) => entry(m, "built-in")), ...own.map((m) => entry(m, "project"))];
}

/** The list under its two headings, built-in then the project's, each in its own order; an empty heading is left out. */
export function groupGuests(guests: GuestEntry[]): { group: GuestGroup; guests: GuestEntry[] }[] {
  return (["built-in", "project"] as const).map((group) => ({ group, guests: guests.filter((g) => g.source === group) })).filter((x) => x.guests.length);
}

/** Whether typed text finds a molecule: every word in its name, title or formula, in any case. */
export function matchesGuest(g: GuestEntry, typed: string): boolean {
  const hay = `${g.name}\n${g.title}\n${g.formula}`.toLowerCase();
  return typed.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/** The molecules typed text finds; those named in `keep` stay, so that a choice made does not leave the list. */
export function filterGuests(guests: GuestEntry[], typed: string, keep: string[] = []): GuestEntry[] {
  return typed.trim() ? guests.filter((g) => keep.includes(g.name) || matchesGuest(g, typed)) : guests;
}

/** One line of a list: name, title and formula. */
export function guestLabel(g: GuestEntry): string {
  return [g.name, g.title, g.formula !== g.name && g.formula].filter(Boolean).join(" · ");
}

/** A molecule as list_guests gives it; `full` adds where the geometry comes from. */
export function guestRecord(g: GuestEntry, full = false): Record<string, unknown> {
  return { name: g.name, ...(g.title && { title: g.title }), formula: g.formula, atoms: g.atoms, source: g.source, ...(full && g.geometry && { geometry: g.geometry }) };
}

/** How many molecules there are and where their names stand, for a description or a refusal: never the names. */
export function guestCount(guests: GuestEntry[]): string {
  const own = guests.filter((g) => g.source === "project").length;
  const builtin = guests.length - own;
  return `${builtin} built-in guest${builtin === 1 ? "" : "s"}${own ? ` and ${own} of the project` : ""}; list_guests names them`;
}
