// SPDX-License-Identifier: Apache-2.0
// The guest molecules as the page lists them: what can be placed comes from the engine, then the project. The logic is
// checked on a small made-up library (guests.testdata.ts); of guests.json only what holds for any list.
import { describe, expect, it } from "vitest";
import file from "../../fixtures/structures/guests.json?raw";
import type { Molecule } from "./engine";
import { filterGuests, groupGuests, guestCount, guestEntries, guestLabel, guestRecord, matchesGuest } from "./guests";
import { SAMPLE, SAMPLE_BARE } from "./guests.testdata";

const names = (list: { name: string }[]) => list.map((g) => g.name);
const ALL = names(SAMPLE);

describe("guests.json", () => {
  const molecules = (JSON.parse(file) as { molecules: (Molecule & Record<string, unknown>)[] }).molecules;

  it("parses, with a name, atoms and coordinates for every molecule, unique names and the first eight among them", () => {
    expect(molecules.length).toBeGreaterThanOrEqual(8);
    expect(new Set(names(molecules)).size).toBe(molecules.length);
    expect(names(molecules).slice(0, 8)).toEqual(["CH4", "CO2", "N2", "THF", "R22", "EtOH", "Xe", "NH"]);
    for (const m of molecules) {
      expect(m.name, m.name).toMatch(/^[A-Za-z0-9]+$/);
      expect(m.elements.length, m.name).toBeGreaterThan(0);
      expect(m.xyz.length, m.name).toBe(m.elements.length);
    }
  });

  it("is a list of molecules: formula and geometry source for each, and no key that says where a guest belongs", () => {
    for (const m of molecules) {
      expect(Object.keys(m).sort(), m.name).toEqual(["elements", "formula", "name", "source", "title", "xyz"]);
      expect(m.formula && m.source, m.name).toBeTruthy();
    }
    const listed = guestEntries(molecules);
    expect(listed).toHaveLength(molecules.length);
    expect(groupGuests(listed).map((x) => x.group)).toEqual(["built-in"]);
  });
});

describe("what can be placed", () => {
  it("is what the engine lists, in its order", () => {
    expect(names(guestEntries(SAMPLE))).toEqual(ALL);
    expect(names(guestEntries(SAMPLE_BARE.slice(0, 5)))).toEqual(ALL.slice(0, 5));
  });

  it("takes formula and geometry source from the engine's entry, and counts the formula from the atoms when there is none", () => {
    const [thf] = guestEntries(SAMPLE.filter((m) => m.name === "THF"));
    expect(thf).toEqual({ name: "THF", title: "tetrahydrofuran", formula: "C4H8O", atoms: 13, source: "built-in", geometry: "a reference structure" });
    const [bare] = guestEntries(SAMPLE.filter((m) => m.name === "Bare"));
    expect(bare).toEqual({ name: "Bare", title: "a molecule of four keys", formula: "CS2", atoms: 3, source: "built-in", geometry: null });
    // An engine built before the list carried formulas gives the same molecules, with counted formulas.
    expect(guestEntries(SAMPLE_BARE).find((g) => g.name === "THF")).toMatchObject({ formula: "C4H8O", geometry: null });
  });

  it("lists the project's molecules after the built-in ones, and once when one has a built-in name", () => {
    const own: Molecule[] = [{ name: "Mine", title: "my own", elements: ["C", "O"], xyz: [[0, 0, 0], [0, 0, 1.1]] }, { name: "THF", elements: ["C", "O"], xyz: [[0, 0, 0], [0, 0, 1.1]], source: "not shown" }];
    const listed = guestEntries(SAMPLE, own);
    expect(names(listed)).toEqual([...ALL.filter((n) => n !== "THF"), "Mine", "THF"]);
    expect(listed.at(-1)).toEqual({ name: "THF", title: "", formula: "CO", atoms: 2, source: "project", geometry: null });
    expect(groupGuests(listed).map((x) => [x.group, x.guests.length])).toEqual([["built-in", ALL.length - 1], ["project", 2]]);
    expect(groupGuests([])).toEqual([]);
  });
});

describe("finding a molecule by typing", () => {
  const listed = guestEntries(SAMPLE);
  const find = (text: string, keep: string[] = []) => names(filterGuests(listed, text, keep));

  it("matches name, title or formula, in any case, every word", () => {
    expect(find("thf")).toEqual(["THF"]);
    expect(find("CYCLO")).toEqual(["CP", "MCP", "MCH"]);
    expect(find("c5h10")).toEqual(["CP", "THP"]);
    expect(find("methyl cyclo hexane")).toEqual(["MCH"]);
    expect(find("zzz")).toEqual([]);
    expect(matchesGuest(listed[0], "meth ch4")).toBe(true);
  });

  it("does not match where the geometry comes from", () => {
    expect(find("rdkit")).toEqual([]);
    expect(find("reference")).toEqual([]);
  });

  it("gives the whole list for no text, and keeps a molecule already chosen", () => {
    expect(find("")).toEqual(ALL);
    expect(find("   ")).toEqual(ALL);
    expect(find("cyclo", ["CH4"])).toEqual(["CH4", "CP", "MCP", "MCH"]);
  });
});

describe("a line of a list and of list_guests", () => {
  const listed = guestEntries(SAMPLE);
  const of = (name: string) => listed.find((g) => g.name === name)!;

  it("shows name, title and formula, the formula once when it is the name", () => {
    expect(guestLabel(of("THF"))).toBe("THF · tetrahydrofuran · C4H8O");
    expect(guestLabel(of("CH4"))).toBe("CH4 · methane");
  });

  it("gives name, title, formula, atoms and source, and the geometry source for one molecule", () => {
    expect(guestRecord(of("CP"))).toEqual({ name: "CP", title: "cyclopentane", formula: "C5H10", atoms: 15, source: "built-in" });
    expect(guestRecord(of("CP"), true)).toEqual({ name: "CP", title: "cyclopentane", formula: "C5H10", atoms: 15, source: "built-in", geometry: "RDKit, a test seed" });
    expect(guestRecord(of("Bare"), true)).toEqual({ name: "Bare", title: "a molecule of four keys", formula: "CS2", atoms: 3, source: "built-in" });
  });

  it("counts the molecules in place of naming them", () => {
    expect(guestCount(listed)).toBe("12 built-in guests; list_guests names them");
    expect(guestCount(guestEntries(SAMPLE.slice(0, 1)))).toBe("1 built-in guest; list_guests names them");
    expect(guestCount(guestEntries(SAMPLE, [{ name: "Mine", elements: ["C"], xyz: [[0, 0, 0]] }]))).toBe("12 built-in guests and 1 of the project; list_guests names them");
  });
});
