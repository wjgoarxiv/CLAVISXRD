// SPDX-License-Identifier: Apache-2.0
// The parameters of a project by their GSAS-II names (src/refine/params.rs), the recipe block that can
// refine each, and the constraints of a hydrate model (src/refine/cages.rs).
import { isTof, type Constraint, type Instrument, type Phase, type Project, type TofParams } from "./project";

export interface Param {
  name: string;
  /** Short text for the table, as `a (Å)`. */
  label: string;
  /** Phase index, or -1 for the histogram. */
  phase: number;
  group: "scale" | "background" | "instrument" | "cell" | "sample" | "position" | "occupancy" | "adp";
  value: number;
  /** Recipe block that refines it, or null: such a parameter is only set by hand. */
  block: string | null;
}

const CW = ["Zero", "U", "V", "W", "X", "Y", "Z", "SH/L"];
const TOF = ["difC", "difA", "difB", "Zero", "alpha", "beta-0", "beta-1", "beta-q", "sig-0", "sig-1", "sig-2", "sig-q", "X", "Y", "Z"];
const CELL = ["a", "b", "c", "alpha", "beta", "gamma"];
const POS = ["Ax", "Ay", "Az"];
const UIJ = ["AU11", "AU22", "AU33", "AU12", "AU13", "AU23"];
export const FRAMEWORKS: Record<string, Record<string, number>> = {
  sI: { SC: 2, LC: 6 },
  sII: { SC: 16, LC: 8 },
  sH: { SC: 3, MC: 2, LC: 1 },
};
/** Semiclathrates and the cation's central atom, whose sites count the cages. */
export const SEMI: Record<string, string> = { TBPB: "P", TBAB: "N" };

export type System = "cubic" | "hexagonal" | "tetragonal" | "orthorhombic" | "other";
/** Crystal system from a Hermann–Mauguin symbol with spaces. */
export function crystalSystem(symbol: string): System {
  const [, a = "", b = "", c = ""] = symbol.trim().split(/\s+/);
  if (/^-?3$/.test(b)) return "cubic";
  if (/^-?[36]/.test(a)) return "hexagonal";
  if (/^-?4/.test(a)) return "tetragonal";
  return b && c && b !== "1" && c !== "1" ? "orthorhombic" : "other";
}

/** Cell with the lengths and angles that its system ties to the one just set. */
export function tieCell(symbol: string, cell: Phase["cell"], k: number, value: number): Phase["cell"] {
  const out = [...cell] as Phase["cell"];
  out[k] = value;
  const s = crystalSystem(symbol);
  if (s === "cubic" && k < 3) out[0] = out[1] = out[2] = value;
  if ((s === "hexagonal" || s === "tetragonal") && k < 2) out[0] = out[1] = value;
  return out;
}

/** Cell values that symmetry leaves free, as indices into the cell. */
export function freeCell(symbol: string): number[] {
  return { cubic: [0], hexagonal: [0, 2], tetragonal: [0, 2], orthorhombic: [0, 1, 2], other: [0, 1, 2, 3, 4, 5] }[crystalSystem(symbol)];
}

/** The element of a CIF type symbol: `O2-`, `O-2` and `OW` are oxygen, `H1+`, `2H`, `D` and `T` hydrogen, as in the engine. */
export function element(type: string): string {
  const s = type.trim().replace(/^[0-9]+/, "");
  if (/^(D|T)([0-9+\-]|$)/.test(s)) return "H";
  if (/^OW$/i.test(s)) return "O";
  const m = /^[A-Za-z]{1,2}/.exec(s)?.[0] ?? "";
  return m.slice(0, 1).toUpperCase() + m.slice(1).toLowerCase();
}

export const isH = (type: string) => element(type) === "H";

/** Atom indices of phase `p` in a cage group. */
export function guestAtoms(project: Project, p: number): Set<number> {
  const ph = project.phases[p];
  const labels = new Set(project.cages.filter((g) => g.phase === ph.name).flatMap((g) => g.atoms));
  return new Set(ph.atoms.flatMap((a, i) => (labels.has(a.label) ? [i] : [])));
}

export const isHostO = (type: string) => type === "Wa" || element(type) === "O";

export function parameters(project: Project): Param[] {
  const h = project.histogram;
  const out: Param[] = [];
  const add = (name: string, label: string, phase: number, group: Param["group"], value: number | undefined, block: string | null) => {
    if (typeof value === "number") out.push({ name, label, phase, group, value, block });
  };
  add(":0:Scale", "Scale", -1, "scale", h.scale, "hist_scale");
  const tof = h.instrument.tof;
  for (const k of tof ? TOF : CW) add(`:0:${k}`, k, -1, "instrument", tof ? tof[k] : (h.instrument[k] as number | undefined), k);
  if (!tof)
    for (const k of h.geometry === "Bragg-Brentano" ? ["Shift"] : ["DisplaceX", "DisplaceY"]) add(`:0:${k}`, k, -1, "instrument", h.displacement[k] ?? 0, null);
  h.background.coeffs.forEach((v, n) => add(`:0:Back;${n}`, `Back ${n}`, -1, "background", v, "background"));
  project.phases.forEach((ph, p) => {
    const guests = guestAtoms(project, p);
    add(`${p}:0:Scale`, "Scale", p, "scale", ph.scale, "phase_scales");
    for (const k of freeCell(ph.space_group)) add(`${p}::${CELL[k]}`, CELL[k], p, "cell", ph.cell[k], "cells");
    add(`${p}:0:Size;i`, "Size", p, "sample", ph.size.value, "size");
    add(`${p}:0:Mustrain;i`, "Mustrain", p, "sample", ph.mustrain.value, "mustrain");
    add(`${p}:0:Mustrain;mx`, "Mustrain LGmix", p, "sample", ph.mustrain.mix, "lgmix");
    ph.atoms.forEach((a, i) => {
      const host = !guests.has(i);
      a.xyz.forEach((v, k) => add(`${p}::${POS[k]}:${i}`, `${a.label} ${"xyz"[k]}`, p, "position", v, host && isHostO(a.type) ? "host_o" : null));
      add(`${p}::Afrac:${i}`, `${a.label} occ`, p, "occupancy", a.occ, host ? null : "guest_occ");
      if (a.adp === "I") add(`${p}::AUiso:${i}`, `${a.label} Uiso`, p, "adp", a.uiso, host ? (isHostO(a.type) || isH(a.type) ? "host_o" : null) : "guest_uiso");
      else a.uij?.forEach((v, k) => add(`${p}::${UIJ[k]}:${i}`, `${a.label} ${UIJ[k].slice(1)}`, p, "adp", v, null));
    });
  });
  return out;
}

/** Names that a flag on `name` stands for: the six reciprocal terms behind a cell length or angle. */
export function engineNames(name: string): string[] {
  const m = /^(\d+)::(a|b|c|alpha|beta|gamma)$/.exec(name);
  return m ? [0, 1, 2, 3, 4, 5].map((i) => `${m[1]}::A${i}`) : [name];
}

/** Set one parameter of a draft. */
export function setParameter(project: Project, name: string, value: number) {
  const unknown = () => new Error(`no parameter ${name} in this project`);
  const h = project.histogram;
  const [p, hist, key, atom] = name.split(":");
  if (p === "" && hist === "0" && key) {
    if (key === "Scale") h.scale = value;
    else if (key.startsWith("Back;")) {
      const n = Number(key.slice(5));
      if (!(n in h.background.coeffs)) throw unknown();
      h.background.coeffs[n] = value;
    } else if (["Shift", "DisplaceX", "DisplaceY"].includes(key) && !h.instrument.tof) h.displacement[key] = value;
    else if (h.instrument.tof && TOF.includes(key)) h.instrument.tof[key] = value;
    else if (!h.instrument.tof && CW.includes(key)) {
      h.instrument[key] = value;
      // A width set by hand is not the width the standard gave.
      if (h.profile_source === "standard" && ["U", "V", "W", "X", "Y"].includes(key)) {
        h.profile_source = "instrument";
        delete h.calibration;
      }
    }
    else throw unknown();
    return;
  }
  const ph = project.phases[Number(p)];
  if (p === "" || !ph || !key) throw unknown();
  if (hist === "0") {
    if (key === "Scale") ph.scale = value;
    else if (key === "Size;i") ph.size.value = value;
    else if (key === "Mustrain;i") ph.mustrain.value = value;
    else if (key === "Mustrain;mx") ph.mustrain.mix = value;
    else throw unknown();
    return;
  }
  const k = CELL.indexOf(key);
  if (k >= 0 && atom === undefined) {
    ph.cell = tieCell(ph.space_group, ph.cell, k, value);
    return;
  }
  const a = ph.atoms[Number(atom)];
  if (atom === undefined || atom === "" || !a) throw unknown();
  const xyz = POS.indexOf(key);
  const uij = UIJ.indexOf(key);
  if (xyz >= 0) a.xyz[xyz] = value;
  else if (key === "Afrac") a.occ = value;
  else if (key === "AUiso" && a.adp === "I") a.uiso = value;
  else if (uij >= 0 && a.uij) a.uij[uij] = value;
  else throw unknown();
}

/** σ of every table name from the last fit; a length of a cell from the terms of its reciprocal metric. */
export function sigmas(project: Project): Map<string, number> {
  const out = new Map<string, number>();
  for (const v of project.last_fit?.parameters ?? []) out.set(v.name, v.sigma);
  project.phases.forEach((ph, p) => {
    if (crystalSystem(ph.space_group) === "other") return;
    const terms = new Map((project.last_fit?.parameters ?? []).map((v) => [v.name, v]));
    for (const k of freeCell(ph.space_group)) {
      const t = terms.get(`${p}::A${k}`);
      if (t) out.set(`${p}::${CELL[k]}`, Math.abs((0.5 * ph.cell[k] * t.sigma) / t.value));
    }
  });
  return out;
}

export interface Stage {
  name: string;
  blocks: string[];
}
export interface Recipe {
  name: string;
  /** Empty for the checked routines `identify`, `quantify` and `structure`. */
  stages: Stage[];
  max_cycles: number;
  /** Settings of a checked routine. */
  options?: Record<string, unknown>;
  stop_drwp?: number;
  max_loops?: number;
}

/** One stage that varies the flagged parameters, and the parameters of its blocks to hold. */
export function flaggedRecipe(project: Project, maxCycles: number): { recipe: Recipe; hold: string[] } {
  const flags = new Set(project.refine ?? []);
  const known = parameters(project);
  const on = known.filter((q) => q.block && flags.has(q.name));
  if (!on.length) throw new Error("no parameter is flagged for refinement");
  const blocks = [...new Set(on.map((q) => q.block as string))];
  const cells = new Set(on.filter((q) => q.group === "cell").map((q) => q.phase));
  const hold = known
    .filter((q) => q.block && blocks.includes(q.block) && !flags.has(q.name) && !(q.group === "cell" && cells.has(q.phase)))
    .flatMap((q) => engineNames(q.name));
  return { recipe: { name: "flagged", stages: [{ name: "flagged", blocks }], max_cycles: maxCycles }, hold };
}

const CW_WIDTHS = ["U", "V", "W", "X", "Y"];

/** The staged recipe for the project's instrument: time of flight has one width, sig-1, instead of U, V, W, X and Y. */
/** Whether a phase holds ACELAB pseudo atoms. */
export const hasPseudo = (p: Project) => p.phases.some((ph) => ph.atoms.some((a) => /^(Wa|Gb|Xa|Xb|Xc|Me)$/.test(a.type)));

export function stagedRecipe(project: Project, recipe: Recipe): Recipe {
  if (!isTof(project)) return recipe;
  const widths = new Set(CW_WIDTHS);
  const stages = recipe.stages.flatMap((s) => {
    const blocks = [...new Set(s.blocks.map((b) => (widths.has(b) ? "sig-1" : b)))];
    return widths.has(s.name) && s.name !== "W" ? [] : [{ name: widths.has(s.name) ? "sig-1" : s.name, blocks }];
  });
  return { ...recipe, stages };
}

/** Cages per cell of a phase's framework. */
export function cagesPerCell(ph: Phase, cage: string): number {
  const fw = ph.framework ?? "";
  if (FRAMEWORKS[fw]) {
    const n = FRAMEWORKS[fw][cage];
    if (!n) throw new Error(`framework ${fw} has no cage ${cage}; it has ${Object.keys(FRAMEWORKS[fw]).join(", ")}`);
    return n;
  }
  if (!SEMI[fw]) throw new Error(`phase ${ph.name} has no framework; choose ${[...Object.keys(FRAMEWORKS), ...Object.keys(SEMI)].join(", ")}`);
  if (cage !== "cation") throw new Error(`framework ${fw} has the cage "cation" only`);
  const n = ph.atoms.filter((a) => a.type === SEMI[fw]).reduce((s, a) => s + a.mult * a.occ, 0);
  if (n < 0.5 || Math.abs(n - Math.round(n)) > 1e-3) throw new Error(`${n} ${SEMI[fw]} atoms per cell is not a whole number of cages`);
  return Math.round(n);
}

export interface GuestRow {
  cage: string;
  guest: string;
  /** Cage occupancy from the first atom of the group. */
  theta: number | null;
  full: boolean;
}

/** The placed guest molecules of a phase, by cage. */
export function guestRows(project: Project, ph: Phase): GuestRow[] {
  return project.cages.flatMap((g) => {
    if (g.phase !== ph.name || !g.guest) return [];
    const first = ph.atoms.find((a) => a.label === g.atoms[0]);
    return [{ cage: g.cage, guest: g.guest, theta: first ? (first.occ * first.mult) / g.cages_per_cell : null, full: !!g.full }];
  });
}

/** Equations of a hydrate model: one population per guest molecule, shared Uiso, H riding. */
export function hydrateConstraints(project: Project): Constraint[] {
  const rows: Constraint[] = [];
  const tie = (r: string, o: string, a: number, b: number) => rows.push({ kind: "equation", vars: [r, o], mults: [a, -b], total: 0 });
  project.phases.forEach((ph, p) => {
    const iso = (i: number) => ph.atoms[i].adp === "I";
    for (const g of project.cages.filter((c) => c.phase === ph.name)) {
      const idx = g.atoms.map((l) => ph.atoms.findIndex((a) => a.label === l));
      if (idx.some((i) => i < 0)) throw new Error(`cage ${ph.name}/${g.cage}: an atom is missing`);
      for (const j of idx.slice(1)) tie(`${p}::Afrac:${idx[0]}`, `${p}::Afrac:${j}`, ph.atoms[idx[0]].mult, ph.atoms[j].mult);
      const heavy = idx.find((i) => iso(i) && !isH(ph.atoms[i].type));
      if (heavy !== undefined)
        for (const j of idx.filter((i) => iso(i) && i !== heavy)) tie(`${p}::AUiso:${heavy}`, `${p}::AUiso:${j}`, isH(ph.atoms[j].type) ? 1.5 : 1, 1);
    }
    const guests = guestAtoms(project, p);
    const host = ph.atoms.flatMap((a, i) => (guests.has(i) || a.adp !== "I" ? [] : [i]));
    const o = host.filter((i) => isHostO(ph.atoms[i].type));
    if (!o.length) return;
    for (const j of o.slice(1)) tie(`${p}::AUiso:${o[0]}`, `${p}::AUiso:${j}`, 1, 1);
    for (const j of host.filter((i) => isH(ph.atoms[i].type))) tie(`${p}::AUiso:${o[0]}`, `${p}::AUiso:${j}`, 1.2, 1);
  });
  return rows;
}

/** Guest molecules of the built-in references: cage and the labels that start with these prefixes. */
export const REFERENCE_CAGES: Record<string, { framework: string; cages: Record<string, RegExp> }> = {
  "sI-CH4": { framework: "sI", cages: { SC: /^SM/, LC: /^LM/ } },
  "sII-THF": { framework: "sII", cages: { LC: /^Rb/ } },
  "sH-Xe-NH": { framework: "sH", cages: { SC: /^SC$/, MC: /^MC$/, LC: /^NH_LC_/ } },
};

/** A GSAS-II instrument parameter file as a project instrument. */
export function parseInstprm(text: string): Instrument {
  const kv = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("#")) continue;
    const at = line.indexOf(":");
    if (at > 0) kv.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const num = (k: string, fallback?: number): number => {
    const v = Number(kv.get(k) ?? fallback);
    if (kv.get(k) === undefined && fallback === undefined) throw new Error(`the instrument file has no ${k}`);
    if (!Number.isFinite(v)) throw new Error(`the instrument file's ${k} is not a number`);
    return v;
  };
  const type = (kv.get("Type") ?? "").slice(0, 3);
  if (type === "PNT") {
    const tof: TofParams = { fltPath: num("fltPath"), "2-theta": num("2-theta"), difC: num("difC") };
    for (const k of TOF) if (k !== "difC") tof[k] = num(k, ["alpha", "beta-0", "beta-1", "sig-1"].includes(k) ? undefined : 0);
    return { type, tof };
  }
  if (type !== "PXC" && type !== "PNC") throw new Error(`instrument type ${type || "missing"}: PXC, PNC or PNT is read`);
  const two = kv.has("Lam1");
  const inst: Instrument = { type, lam: num(two ? "Lam1" : "Lam"), polariz: num("Polariz.", type === "PNC" ? 0 : 0.99), azimuth: num("Azimuth", 0) };
  if (two) {
    inst.lam2 = num("Lam2");
    inst.i2_i1 = num("I(L2)/I(L1)", 0.5);
  }
  for (const k of CW) inst[k] = num(k, ["U", "V", "W"].includes(k) ? undefined : 0);
  return inst;
}

/** The same as a PNT instrument file, which the time-of-flight simulation reads. */
export function tofInstprm(t: TofParams): string {
  return ["Type:PNT", "Bank:1", ...Object.entries(t).map(([k, v]) => `${k}:${v}`), ""].join("\n");
}
