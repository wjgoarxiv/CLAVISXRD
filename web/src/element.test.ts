import { describe, expect, it } from "vitest";
import { element, isH, isHostO } from "./params";

describe("element of a CIF type symbol", () => {
  it("reads charges, isotopes and water oxygen as the engine does", () => {
    for (const o of ["O", "O2-", "O-2", "OW", "o", "Wa"]) expect(isHostO(o), o).toBe(true);
    for (const h of ["H", "D", "T", "H1+", "2H", "D1+"]) expect(isH(h), h).toBe(true);
  });
  it("does not take other elements for oxygen or hydrogen", () => {
    for (const x of ["Os", "Ho", "Hf", "Hg", "He", "Dy", "Tb", "Ti", "C", "N", "Xe", "Br1-", "P"]) {
      expect(isHostO(x), x).toBe(false);
      expect(isH(x), x).toBe(false);
    }
    expect(element("Br1-")).toBe("Br");
    expect(element("XE")).toBe("Xe");
    expect(isH("HG")).toBe(false);
  });
});
