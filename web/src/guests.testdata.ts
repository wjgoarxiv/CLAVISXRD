// SPDX-License-Identifier: Apache-2.0
// A small guest library for the tests, made up so that they do not depend on which molecules guests.json holds, in the
// order an engine lists a library. Not part of the page.
import type { Molecule } from "./engine";

const at = (elements: string[]): Pick<Molecule, "elements" | "xyz"> => ({ elements, xyz: elements.map((_, k) => [k, 0, 0]) });
const rep = (el: string, n: number) => Array.from({ length: n }, () => el);

/** Twelve molecules as an engine gives them; `Bare` has neither formula nor source. */
export const SAMPLE: Molecule[] = [
  { name: "CH4", title: "methane", ...at(["C", ...rep("H", 4)]), formula: "CH4", source: "a reference structure" },
  { name: "CO2", title: "carbon dioxide", ...at(["C", "O", "O"]), formula: "CO2", source: "linear, C=O 1.16 A" },
  { name: "N2", title: "nitrogen", ...at(["N", "N"]), formula: "N2", source: "a lab file" },
  { name: "THF", title: "tetrahydrofuran", ...at([...rep("C", 4), ...rep("H", 8), "O"]), formula: "C4H8O", source: "a reference structure" },
  { name: "NH", title: "neohexane (2,2-dimethylbutane)", ...at([...rep("C", 6), ...rep("H", 14)]), formula: "C6H14", source: "a reference structure" },
  { name: "CO", title: "carbon monoxide", ...at(["C", "O"]), formula: "CO", source: "experimental gas-phase geometry: a test table" },
  { name: "TMO", title: "trimethylene oxide (oxetane)", ...at([...rep("C", 3), ...rep("H", 6), "O"]), formula: "C3H6O", source: "RDKit, a test seed" },
  { name: "CP", title: "cyclopentane", ...at([...rep("C", 5), ...rep("H", 10)]), formula: "C5H10", source: "RDKit, a test seed" },
  { name: "THP", title: "tetrahydropyran", ...at([...rep("C", 5), ...rep("H", 10), "O"]), formula: "C5H10O", source: "RDKit, a test seed" },
  { name: "MCP", title: "methylcyclopentane", ...at([...rep("C", 6), ...rep("H", 12)]), formula: "C6H12", source: "RDKit, a test seed" },
  { name: "MCH", title: "methylcyclohexane", ...at([...rep("C", 7), ...rep("H", 14)]), formula: "C7H14", source: "RDKit, a test seed" },
  { name: "Bare", title: "a molecule of four keys", ...at(["C", "S", "S"]) },
];

/** The same molecules from an engine that reads only name, title, elements and coordinates. */
export const SAMPLE_BARE: Molecule[] = SAMPLE.map(({ name, title, elements, xyz }) => ({ name, title, elements, xyz }));
