// SPDX-License-Identifier: Apache-2.0
// The results of a fit with where they came from, as one report and as CSV, JSON and Markdown files.
// A value the fit did not give is null (an empty cell); nothing here is worked out afresh.
import type { FitResult, Held, SeriesRow } from "./engine";
import { crystalSystem, freeCell, guestAtoms, sigmas } from "./params";
import { DEFAULT_LIMITS, type Limits, type Project } from "./project";

export const RESULT_FORMATS = ["csv", "json", "md"] as const;
export type ResultFormat = (typeof RESULT_FORMATS)[number];
export const REPORT_SCHEMA = "clavisxrd.results/v1";

/** The pose of a search that was put into the model, with what repeats the search. */
export interface PoseApplied {
  phase: string;
  guest: string;
  cage: string;
  seed: number;
  steps: number | null;
  restarts: number | null;
  radius: number | null;
  start: string | null;
  /** Row of the search list, its Rwp and how many restarts ended there. */
  rank: number;
  rwp: number;
  reached: number;
}
/** What a fit was started with; kept beside its result. */
export interface FitRun {
  recipe: string;
  /** The switches of the routine that were on, as the engine got them. */
  switches: Record<string, unknown>;
  /** All settings of the recipe as sent; null when it has none. */
  options: Record<string, unknown> | null;
  /** Cycles per stage of the staged recipes; null for a checked routine, which has its own. */
  max_cycles: number | null;
  /** The phase fitted alone as the standard of the instrument-profile routine. */
  standard: string | null;
  data_file: string | null;
  pose_search: PoseApplied | null;
  started: string;
  finished: string | null;
}
/** A series as far as it has run. */
export interface SeriesSummary {
  routine: string;
  carry: string;
  options: Record<string, unknown>;
  carry_over_aborted: boolean;
  rows: Pick<SeriesRow, "index" | "name" | "time" | "status" | "rwp" | "gof" | "held" | "message" | "fractions" | "theta" | "cells" | "profile_source">[];
}
export interface ReportInput {
  result: FitResult | null;
  run: FitRun | null;
  /** Version of the engine, which is the program's. */
  version: string | null;
  /** Atoms whose Uiso the MD table set and held in this session. */
  uisoFromMd: { phase: string; sites: string[] } | null;
  series: SeriesSummary | null;
  /** Bragg R factors of the phases with the model of the result, percent; null when they could not be had. */
  bragg?: { phase: string; rf: number | null; rf2: number | null; counted: number }[] | null;
  /** When the report is made, ISO 8601. */
  exported: string;
}

/** How a Uiso came to its value: refined, tied to another by an equation, held by a hold row, held at the MD value, or not known. */
export type UisoSource = "refined" | "tied" | "held" | "MD" | "unknown";
export interface PhaseReport {
  name: string;
  space_group: string;
  framework: string | null;
  /** a, b, c, α, β, γ; σ is null where symmetry fixes the value or the cell was not refined. */
  cell: number[];
  cell_sigma: (number | null)[];
  weight_fraction: number | null;
  weight_fraction_sigma: number | null;
  hydration_number: number | null;
  hydration_number_sigma: number | null;
  /** Bragg R factors in percent, as GSAS-II defines RF and RF², and how many reflections they count; null when not known. */
  r_f: number | null;
  r_f2: number | null;
  reflections: number | null;
}
export interface OccupancyReport {
  phase: string;
  cage: string;
  guest: string | null;
  theta: number;
  sigma: number | null;
  cages_per_cell: number;
  above_one: boolean;
  /** The phase was too small for its atoms to be refined: θ is the start value. */
  refined: boolean;
}
export interface UisoReport {
  phase: string;
  atom: string;
  element: string;
  /** `host`, or the cage and the guest molecule. */
  site: string;
  uiso: number | null;
  sigma: number | null;
  source: UisoSource;
}
export interface ResultsReport {
  schema: string;
  fit: {
    r_factors: { rwp: number; rp: number; r_exp: number; chi2: number; gof: number; chisq: number; nobs: number };
    converged: boolean;
    cancelled: boolean;
    /** Of a checked routine; null after another recipe, which gives no verdict. */
    verdict: { status: "stable_candidate" | "needs_review"; text: string } | null;
    held: Held[];
    warnings: string[];
    notes: string[];
    unexplained: { two_theta: number; weighted_residual: number }[];
    not_refined: string[];
    phases: PhaseReport[];
    occupancy: OccupancyReport[];
    uiso: UisoReport[];
  } | null;
  series: SeriesSummary | null;
  provenance: {
    program: "CLAVISXRD";
    version: string | null;
    project: string | null;
    data_file: string | null;
    recipe: string | null;
    switches: Record<string, unknown> | null;
    options: Record<string, unknown> | null;
    max_cycles: number | null;
    standard: string | null;
    /** In force for a checked routine; null for a recipe that has no gates. */
    limits: Limits | null;
    pose_search: PoseApplied | null;
    instrument_type: string | null;
    radiation: "X-ray" | "neutron" | null;
    wavelength: number | null;
    wavelength_2: number | null;
    ratio_2_1: number | null;
    /** The fitted range in degrees; null for time of flight, whose range is `tof_limits` in µs. */
    two_theta_limits: [number, number] | null;
    tof_limits: [number, number] | null;
    profile_source: string | null;
    calibration: string | null;
    fit_started: string | null;
    fit_finished: string | null;
    exported: string;
  };
}

export const VERDICT = { stable_candidate: "stable candidate", needs_review: "needs review" } as const;
const ROUTINES = ["identify", "quantify", "structure", "irf"];

/** σ of the six cell values: of a free one from the fit, of one that symmetry ties to it the same, else null. */
function cellSigma(project: Project, p: number): (number | null)[] {
  const ph = project.phases[p];
  const sigma = sigmas(project);
  const out: (number | null)[] = [null, null, null, null, null, null];
  const names = ["a", "b", "c", "alpha", "beta", "gamma"];
  for (const k of freeCell(ph.space_group)) out[k] = sigma.get(`${p}::${names[k]}`) ?? null;
  const system = crystalSystem(ph.space_group);
  if (system === "cubic") out[1] = out[2] = out[0];
  if (system === "hexagonal" || system === "tetragonal") out[1] = out[0];
  return out;
}

function uisoRows(result: FitResult, md: ReportInput["uisoFromMd"]): UisoReport[] {
  const project = result.project;
  const fitted = new Map(result.parameters.map((v) => [v.name, v]));
  const held = new Set(project.constraints.filter((c) => c.kind === "hold").flatMap((c) => c.vars));
  // In an equation the first value leads and the others follow it.
  const followers = new Set(project.constraints.filter((c) => c.kind === "equation").flatMap((c) => c.vars.slice(1)));
  // Only the structure routine refines atoms, and not those of a phase it found too small.
  const purpose = result.checked?.purpose;
  const fixed = new Set(result.checked?.minor_structure ?? []);
  return project.phases.flatMap((ph, p) => {
    const guests = guestAtoms(project, p);
    const cages = project.cages.filter((g) => g.phase === ph.name);
    return ph.atoms.flatMap((a, i): UisoReport[] => {
      if (a.adp !== "I") return [];
      const name = `${p}::AUiso:${i}`;
      const group = guests.has(i) ? cages.find((g) => g.atoms.includes(a.label)) : undefined;
      const v = fitted.get(name);
      let source: UisoSource = "unknown";
      if (held.has(name)) source = md && md.phase === ph.name && md.sites.includes(a.label) ? "MD" : "held";
      else if (followers.has(name)) source = "tied";
      else if (v) source = "refined";
      else if ((purpose && purpose !== "structure") || fixed.has(ph.name)) source = "held";
      return [{ phase: ph.name, atom: a.label, element: a.type, site: group ? [group.cage, group.guest].filter(Boolean).join("/") : "host", uiso: a.uiso ?? null, sigma: v && source !== "held" && source !== "MD" ? v.sigma : null, source }];
    });
  });
}

/** Everything the results panel shows and what the fit was run with. */
export function resultsReport(input: ReportInput): ResultsReport {
  const { result: r, run } = input;
  const p = r?.project ?? null;
  const h = p?.histogram ?? null;
  const k = r?.checked;
  const tof = h?.instrument.type === "PNT";
  const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const fixed = new Set(k?.minor_structure ?? []);
  return {
    schema: REPORT_SCHEMA,
    fit: r && {
      r_factors: { rwp: r.rwp, rp: r.rp, r_exp: r.r_exp, chi2: r.chi2, gof: r.gof, chisq: r.chisq, nobs: r.nobs },
      converged: r.converged,
      cancelled: r.cancelled,
      verdict: k ? { status: k.status, text: VERDICT[k.status] } : null,
      held: k?.held ?? [],
      warnings: [...new Set([...r.warnings, ...r.occupancy.warnings, ...(k?.warnings ?? [])])],
      notes: k?.notes ?? [],
      unexplained: k?.unexplained ?? [],
      not_refined: k?.minor_structure ?? [],
      phases: r.project.phases.map((ph, i) => {
        const w = r.weight_fractions.find((x) => x.phase === ph.name);
        const n = r.occupancy.hydration.find((x) => x.phase === ph.name);
        const b = input.bragg?.find((x) => x.phase === ph.name);
        return {
          name: ph.name, space_group: ph.space_group, framework: ph.framework ?? null, cell: [...ph.cell], cell_sigma: cellSigma(r.project, i),
          weight_fraction: w?.fraction ?? null, weight_fraction_sigma: w?.sigma ?? null, hydration_number: n?.number ?? null, hydration_number_sigma: n?.sigma ?? null,
          r_f: b?.rf ?? null, r_f2: b?.rf2 ?? null, reflections: b?.counted ?? null,
        };
      }),
      occupancy: r.occupancy.cages.map((c) => ({ phase: c.phase, cage: c.cage, guest: c.guest ?? null, theta: c.theta, sigma: c.sigma, cages_per_cell: c.cages_per_cell, above_one: !!c.above_one, refined: !fixed.has(c.phase) })),
      uiso: uisoRows(r, input.uisoFromMd),
    },
    series: input.series && input.series.rows.length ? input.series : null,
    provenance: {
      program: "CLAVISXRD",
      version: input.version,
      project: p?.name ?? null,
      data_file: r ? (run?.data_file ?? null) : null,
      recipe: r ? (run?.recipe ?? null) : null,
      switches: r ? (run?.switches ?? null) : null,
      options: r ? (run?.options ?? null) : null,
      max_cycles: r ? (run?.max_cycles ?? null) : null,
      standard: r ? (run?.standard ?? null) : null,
      limits: p && run && ROUTINES.includes(run.recipe) ? { ...DEFAULT_LIMITS, ...p.limits } : null,
      pose_search: r ? (run?.pose_search ?? null) : null,
      instrument_type: h?.instrument.type ?? null,
      radiation: h ? (h.instrument.type[1] === "X" ? "X-ray" : h.instrument.type[1] === "N" ? "neutron" : null) : null,
      wavelength: tof ? null : number(h?.instrument.lam),
      wavelength_2: tof ? null : number(h?.instrument.lam2),
      ratio_2_1: tof || number(h?.instrument.lam2) === null ? null : number(h?.instrument.i2_i1),
      two_theta_limits: h && !tof ? [h.limits[0], h.limits[1]] : null,
      tof_limits: h && tof ? [h.limits[0], h.limits[1]] : null,
      profile_source: k?.profile_source ?? h?.profile_source ?? null,
      calibration: h?.calibration ?? null,
      fit_started: r ? (run?.started ?? null) : null,
      fit_finished: r ? (run?.finished ?? null) : null,
      exported: input.exported,
    },
  };
}

export const resultsJson = (r: ResultsReport) => `${JSON.stringify(r, null, 1)}\n`;

type Cell = string | number | boolean | null | undefined;
/** A CSV cell: a number in full, nothing for a missing value; a text a spreadsheet would read as a formula gets a leading apostrophe. */
function cell(v: Cell): string {
  if (v === null || v === undefined || (typeof v === "number" && !Number.isFinite(v))) return "";
  if (typeof v !== "string") return String(v);
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_HEAD = ["section", "phase", "name", "quantity", "value", "sigma", "unit", "source", "text"];
const CELL = ["a", "b", "c", "alpha", "beta", "gamma"];
const flat = (v: unknown): Cell => (v === null || v === undefined || typeof v === "number" || typeof v === "boolean" || typeof v === "string" ? v : JSON.stringify(v));

/** One long table: a row per value with its σ, unit and source; the held gates and the provenance below it. */
export function resultsCsv(r: ResultsReport): string {
  const rows: Cell[][] = [];
  const add = (section: string, phase: Cell, name: Cell, quantity: Cell, value: Cell, sigma: Cell = null, unit: Cell = null, source: Cell = null, text: Cell = null) => rows.push([section, phase, name, quantity, value, sigma, unit, source, text]);
  const f = r.fit;
  if (f) {
    const q = f.r_factors;
    add("r_factors", null, null, "Rwp", q.rwp, null, "%");
    add("r_factors", null, null, "Rp", q.rp, null, "%");
    add("r_factors", null, null, "Rexp", q.r_exp, null, "%");
    add("r_factors", null, null, "chi2", q.chi2);
    add("r_factors", null, null, "GOF", q.gof);
    add("r_factors", null, null, "nobs", q.nobs);
    add("status", null, null, "verdict", f.verdict?.status ?? null, null, null, null, f.verdict?.text ?? null);
    add("status", null, null, "converged", f.converged);
    add("status", null, null, "cancelled", f.cancelled);
    for (const ph of f.phases) {
      ph.cell.forEach((v, i) => add("cell", ph.name, null, CELL[i], v, ph.cell_sigma[i], i < 3 ? "Å" : "°"));
      add("weight_fraction", ph.name, null, "weight fraction", ph.weight_fraction, ph.weight_fraction_sigma);
      add("hydration", ph.name, null, "hydration number", ph.hydration_number, ph.hydration_number_sigma);
      if (ph.r_f !== null) add("r_factor", ph.name, null, "RF", ph.r_f, null, "%");
      if (ph.r_f2 !== null) add("r_factor", ph.name, null, "RF2", ph.r_f2, null, "%");
    }
    for (const c of f.occupancy) add("occupancy", c.phase, [c.cage, c.guest].filter(Boolean).join("/"), "theta", c.theta, c.sigma, null, c.refined ? null : "not refined", c.above_one ? "above 1 by more than its sigma" : null);
    for (const u of f.uiso) add("uiso", u.phase, u.atom, "Uiso", u.uiso, u.sigma, "Å²", u.source, u.site);
    for (const x of f.held) add("held", null, x.stage, x.code, null, null, null, null, x.reason);
    for (const w of f.warnings) add("warning", null, null, null, null, null, null, null, w);
    for (const n of f.notes) add("note", null, null, null, null, null, null, null, n);
    for (const u of f.unexplained) add("unexplained", null, null, "two_theta", u.two_theta, null, "°", null, `weighted residual ${u.weighted_residual}`);
  }
  for (const [key, value] of Object.entries(r.provenance)) {
    if (value && typeof value === "object" && !Array.isArray(value)) for (const [k, v] of Object.entries(value)) add("provenance", null, key, k, flat(v));
    else add("provenance", null, null, key, flat(value));
  }
  return `${[CSV_HEAD, ...rows].map((row) => row.map(cell).join(",")).join("\n")}\n`;
}

/** A value to six figures, for a table that is read. */
const short = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "" : String(Number(v.toPrecision(6))));

/**
 * A value with its σ in brackets on the last digits, as in a crystallographic table: 11.8765(4).
 * σ keeps one digit, or two when it starts with 1. Without a σ above zero the value stands alone.
 */
export function withSu(value: number | null | undefined, sigma: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  if (sigma === null || sigma === undefined || !Number.isFinite(sigma) || sigma <= 0) return short(value);
  let exp = Math.floor(Math.log10(sigma));
  if (sigma / 10 ** exp < 1.95) exp -= 1;
  if (exp >= 0) return `${Math.round(value)}(${Math.round(sigma)})`;
  const decimals = Math.min(-exp, 20);
  return `${value.toFixed(decimals)}(${Math.round(sigma * 10 ** decimals)})`;
}

const mdCell = (v: Cell) => String(v ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const mdTable = (head: string[], rows: Cell[][]) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((row) => `| ${row.map(mdCell).join(" | ")} |`), ""];

/** The report for reading: values rounded at their σ, which follows in brackets. */
export function resultsMd(r: ResultsReport): string {
  const v = r.provenance;
  const out: string[] = [`# Refinement results${v.project ? `: ${v.project}` : ""}`, ""];
  const f = r.fit;
  if (f) {
    const q = f.r_factors;
    out.push(`Status: ${f.verdict ? f.verdict.text : "no verdict (the recipe has no gates)"}${f.cancelled ? "; the fit was stopped" : f.converged ? "" : "; the last stage did not converge"}.`, "");
    out.push(...mdTable(["Rwp (%)", "Rp (%)", "Rexp (%)", "χ²", "GOF", "points"], [[q.rwp.toFixed(3), q.rp.toFixed(3), q.r_exp.toFixed(3), q.chi2.toFixed(3), q.gof.toFixed(3), q.nobs]]));
    out.push("## Phases", "", ...mdTable(
      ["Phase", "Space group", "a (Å)", "b (Å)", "c (Å)", "α (°)", "β (°)", "γ (°)", "Weight fraction", "Hydration number", "RF (%)", "RF² (%)"],
      f.phases.map((ph) => [ph.name, ph.space_group, ...ph.cell.map((x, i) => withSu(x, ph.cell_sigma[i])), withSu(ph.weight_fraction, ph.weight_fraction_sigma), withSu(ph.hydration_number, ph.hydration_number_sigma), ph.r_f === null ? "" : ph.r_f.toFixed(2), ph.r_f2 === null ? "" : ph.r_f2.toFixed(2)]),
    ));
    if (f.occupancy.length) out.push("## Cage occupancy", "", ...mdTable(["Phase", "Cage", "Guest", "θ", "Note"], f.occupancy.map((c) => [c.phase, c.cage, c.guest ?? "", withSu(c.theta, c.sigma), [c.refined ? "" : "not refined", c.above_one ? "above 1" : ""].filter(Boolean).join("; ")])));
    if (f.uiso.length) out.push("## Uiso", "", ...mdTable(["Phase", "Atom", "Element", "Site", "Uiso (Å²)", "Source"], f.uiso.map((u) => [u.phase, u.atom, u.element, u.site, withSu(u.uiso, u.sigma), u.source])));
    out.push("## Held", "");
    if (f.held.length) out.push(...mdTable(["Stage", "Code", "Message"], f.held.map((x) => [x.stage, x.code, x.reason])));
    else out.push(f.verdict ? "Nothing was held." : "The recipe has no gates.", "");
    if (f.warnings.length) out.push("## Warnings", "", ...f.warnings.map((w) => `- ${w}`), "");
    if (f.notes.length) out.push("## Notes", "", ...f.notes.map((n) => `- ${n}`), "");
    if (f.unexplained.length) out.push("## Unexplained peaks", "", ...mdTable(["2θ (°)", "Weighted residual"], f.unexplained.map((u) => [short(u.two_theta), short(u.weighted_residual)])));
  }
  if (r.series) {
    const s = r.series;
    out.push("## Series", "", `Routine ${s.routine}, carry ${s.carry}${s.carry_over_aborted ? ", carried over stopped stages" : ""}; switches ${JSON.stringify(s.options)}.`, "");
    out.push(...mdTable(["#", "Pattern", "Time", "Status", "Rwp (%)", "GOF", "Held"], s.rows.map((x) => [x.index + 1, x.name, short(x.time), x.status === "failed" ? "failed" : VERDICT[x.status], short(x.rwp), short(x.gof), x.status === "failed" ? "" : x.held])));
  }
  const text = (x: unknown) => (x === null || x === undefined ? "" : typeof x === "object" ? JSON.stringify(x) : String(x));
  out.push("## Provenance", "", ...mdTable(["Item", "Value"], Object.entries(v).map(([key, value]) => [key, text(value)])));
  return out.join("\n");
}

export function resultsFile(r: ResultsReport, format: ResultFormat): { text: string; type: string } {
  if (format === "json") return { text: resultsJson(r), type: "application/json" };
  if (format === "md") return { text: resultsMd(r), type: "text/markdown" };
  return { text: resultsCsv(r), type: "text/csv" };
}
