// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { FitResult } from "./engine";
import { emptyProject, type Project } from "./project";
import { CSV_HEAD, REPORT_SCHEMA, resultsCsv, resultsFile, resultsJson, resultsMd, resultsReport, withSu, type FitRun, type ReportInput } from "./results";

/** A cubic hydrate with one guest in its small cage, a tied hydrogen, a held host oxygen and an atom the fit says nothing about. */
function project(): Project {
  const p = emptyProject();
  p.name = "demo";
  p.histogram.limits = [5, 60];
  p.histogram.data = { path: "demo.xy" };
  const atom = (label: string, type: string, uiso: number) => ({ label, type, xyz: [0, 0, 0] as [number, number, number], occ: 1, mult: 2, adp: "I" as const, uiso });
  p.phases = [
    {
      name: "sI", space_group: "P m -3 n", cell: [11.87654321, 11.87654321, 11.87654321, 90, 90, 90], framework: "sI", scale: 1,
      size: { model: "isotropic", value: 1, mix: 0 }, mustrain: { model: "isotropic", value: 0, mix: 0 },
      atoms: [atom("O1", "O", 0.02), atom("O2", "O", 0.03), atom("C1", "C", 0.05), atom("H1", "H", 0.075), atom("O3", "O", 0.04), { ...atom("O4", "O", 0), adp: "A", uiso: undefined, uij: [0.01, 0.01, 0.01, 0, 0, 0] }],
    },
  ];
  p.cages = [{ phase: "sI", cage: "SC", guest: "CH4", atoms: ["C1", "H1"], cages_per_cell: 2 }];
  p.constraints = [
    { kind: "equation", vars: ["0::AUiso:2", "0::AUiso:3"], mults: [1.5, -1], total: 0 },
    { kind: "hold", vars: ["0::AUiso:1"], mults: [1] },
  ];
  p.last_fit = { rwp: 4.5, converged: true, parameters: [{ name: "0::A0", value: 0.00709, sigma: 2.4e-7 }] };
  return p;
}
const fit = (more: Partial<FitResult> = {}): FitResult =>
  ({
    project: project(),
    parameters: [
      { name: "0::A0", value: 0.00709, sigma: 2.4e-7, refined: true },
      { name: "0::AUiso:0", value: 0.02, sigma: 0.0012, refined: true },
      { name: "0::AUiso:2", value: 0.05, sigma: 0.004, refined: false },
      { name: "0::AUiso:3", value: 0.075, sigma: 0.006, refined: false },
    ],
    rwp: 4.5123456789, rp: 3.4, gof: 1.1, r_exp: 4.1, chi2: 1.21, chisq: 1234.5, nobs: 1000, converged: true, cancelled: false, warnings: ["w1"],
    correlation: { names: [], values: [], sigma: [], matrix: [], total: 0 }, stages: [],
    occupancy: {
      cages: [{ phase: "sI", cage: "SC", guest: "CH4", theta: 0.8765, sigma: 0.0123, population: 1.75, cages_per_cell: 2 }],
      hydration: [{ phase: "sI", number: 6.2, sigma: 0.07, waters_per_cell: 46, guests_per_cell: 7.4 }],
      warnings: ["w1", "w2"],
    },
    weight_fractions: [{ phase: "sI", fraction: 1, sigma: null }],
    curves: { two_theta: [], y_obs: [], y_calc: [], y_bkg: [], diff: [] }, ticks: [],
    ...more,
  }) as FitResult;
const checked = (status: "stable_candidate" | "needs_review"): FitResult["checked"] => ({
  purpose: "structure", status, held: status === "needs_review" ? [{ stage: "guest_uiso", blocks: ["guest_uiso"], code: "guest_uiso_max", reason: "Uiso of C1, 0.3 Å², is above the limit 0.2" }] : [],
  warnings: ["w3"], notes: ["n1"], profile_source: "sample-derived", fixed: [], background: { initial: [], updates: [], diagnostics: { over_subtraction: 0, under_subtraction: 0, peak_free_points: 0, absorbed: [], flags: [] } },
  unexplained: [{ two_theta: 23.4, weighted_residual: 9 }], shares: [1], minor_profile: [], minor_structure: [], loops: 1, loop_end: "stable",
});
const run = (more: Partial<FitRun> = {}): FitRun => ({ recipe: "structure", switches: { refine_background: true }, options: { max_cycles: 30, refine_background: true }, max_cycles: null, standard: null, data_file: "demo.xy", pose_search: null, started: "2026-01-01T00:00:00.000Z", finished: "2026-01-01T00:00:05.000Z", ...more });
const input = (more: Partial<ReportInput> = {}): ReportInput => ({ result: fit({ checked: checked("needs_review") }), run: run(), version: "9.9.9", uisoFromMd: null, series: null, exported: "2026-01-02T00:00:00.000Z", ...more });

describe("a value with its σ", () => {
  it("is rounded at the σ, which follows in brackets with one digit, or two when it starts with 1", () => {
    expect(withSu(11.87654321, 0.0004)).toBe("11.8765(4)");
    expect(withSu(0.7840488, 0.0170958)).toBe("0.784(17)");
    expect(withSu(39.523, 0.274)).toBe("39.5(3)");
    expect(withSu(6.414, 0.0675)).toBe("6.41(7)");
    expect(withSu(1234.4, 12)).toBe("1234(12)");
    expect(withSu(0.5, 0.196)).toBe("0.5(2)");
  });
  it("stands alone without a σ above zero, and is empty when there is no value", () => {
    expect(withSu(1, 0)).toBe("1");
    expect(withSu(0.123456789, null)).toBe("0.123457");
    expect(withSu(null, 0.1)).toBe("");
    expect(withSu(Number.NaN, 0.1)).toBe("");
  });
});

describe("the results report", () => {
  it("holds the R factors, the cell with σ, θ, the hydration number, the verdict and the held gates of the fit", () => {
    const r = resultsReport(input());
    expect(r.schema).toBe(REPORT_SCHEMA);
    expect(r.fit!.r_factors).toEqual({ rwp: 4.5123456789, rp: 3.4, r_exp: 4.1, chi2: 1.21, gof: 1.1, chisq: 1234.5, nobs: 1000 });
    expect(r.fit!.verdict).toEqual({ status: "needs_review", text: "needs review" });
    expect(r.fit!.held).toEqual([{ stage: "guest_uiso", blocks: ["guest_uiso"], code: "guest_uiso_max", reason: "Uiso of C1, 0.3 Å², is above the limit 0.2" }]);
    expect(r.fit!.warnings).toEqual(["w1", "w2", "w3"]);
    const ph = r.fit!.phases[0];
    // A cubic cell: one σ for the three lengths, none for the angles that symmetry fixes.
    expect(ph.cell).toEqual([11.87654321, 11.87654321, 11.87654321, 90, 90, 90]);
    expect(ph.cell_sigma[0]).toBeCloseTo((0.5 * 11.87654321 * 2.4e-7) / 0.00709, 12);
    expect(ph.cell_sigma.slice(1)).toEqual([ph.cell_sigma[0], ph.cell_sigma[0], null, null, null]);
    expect([ph.weight_fraction, ph.weight_fraction_sigma, ph.hydration_number, ph.hydration_number_sigma]).toEqual([1, null, 6.2, 0.07]);
    expect(r.fit!.occupancy).toEqual([{ phase: "sI", cage: "SC", guest: "CH4", theta: 0.8765, sigma: 0.0123, cages_per_cell: 2, above_one: false, refined: true }]);
    expect(resultsReport(input({ result: fit({ checked: checked("stable_candidate") }) })).fit!.verdict!.text).toBe("stable candidate");
  });

  it("says where each Uiso came from, and unknown rather than a guess", () => {
    const rows = (i: ReportInput) => Object.fromEntries(resultsReport(i).fit!.uiso.map((u) => [u.atom, [u.source, u.sigma, u.site]]));
    // Refined; held by a hold row; the leader of an equation and its follower; and one the fit lists nowhere.
    expect(rows(input())).toEqual({ O1: ["refined", 0.0012, "host"], O2: ["held", null, "host"], C1: ["refined", 0.004, "SC/CH4"], H1: ["tied", 0.006, "SC/CH4"], O3: ["unknown", null, "host"] });
    // The hold row is the MD table's only when this session applied the table to that atom of that phase.
    expect(rows(input({ uisoFromMd: { phase: "sI", sites: ["O2", "O3"] } })).O2[0]).toBe("MD");
    expect(rows(input({ uisoFromMd: { phase: "sI", sites: ["O2", "O3"] } })).O3[0]).toBe("unknown");
    expect(rows(input({ uisoFromMd: { phase: "other", sites: ["O2"] } })).O2[0]).toBe("held");
    // A routine that refines no atom held what it did not vary; so did the structure routine in a phase it found too small.
    expect(rows(input({ result: fit({ checked: { ...checked("stable_candidate")!, purpose: "quantify" } }) })).O3[0]).toBe("held");
    expect(rows(input({ result: fit({ checked: { ...checked("stable_candidate")!, minor_structure: ["sI"] } }) })).O3[0]).toBe("held");
    expect(resultsReport(input({ result: fit({ checked: { ...checked("stable_candidate")!, minor_structure: ["sI"] } }) })).fit!.occupancy[0].refined).toBe(false);
    // The staged recipe has no gates: what it does not list is not known.
    expect(rows(input({ result: fit(), run: run({ recipe: "hydrate_default" }) })).O3[0]).toBe("unknown");
  });

  it("carries the provenance, and nulls for what is not known", () => {
    const pose = { phase: "sI", guest: "CH4", cage: "SC", seed: 7, steps: 300, restarts: 4, radius: 0.8, start: "centre", rank: 0, rwp: 5.1, reached: 3 };
    const v = resultsReport(input({ run: run({ pose_search: pose }) })).provenance;
    expect(v).toMatchObject({
      program: "CLAVISXRD", version: "9.9.9", project: "demo", data_file: "demo.xy", recipe: "structure", switches: { refine_background: true }, options: { max_cycles: 30, refine_background: true }, max_cycles: null,
      pose_search: { seed: 7 }, instrument_type: "PXC", radiation: "X-ray", wavelength: 1.540598, wavelength_2: null, ratio_2_1: null, two_theta_limits: [5, 60], tof_limits: null, profile_source: "sample-derived",
      fit_started: "2026-01-01T00:00:00.000Z", fit_finished: "2026-01-01T00:00:05.000Z", exported: "2026-01-02T00:00:00.000Z",
    });
    // The limits in force are the defaults with the project's own over them; a recipe without gates has none.
    expect(v.limits).toMatchObject({ guest_uiso: { min: 0, max: 0.2, warn: 0.15 }, host_shift_max: 0.5 });
    const staged = resultsReport(input({ result: fit(), run: run({ recipe: "hydrate_default", switches: {}, options: null, max_cycles: 20 }) }));
    expect([staged.fit!.verdict, staged.fit!.held, staged.provenance.limits, staged.provenance.max_cycles]).toEqual([null, [], null, 20]);
    // A result without a record of its run, and no result at all.
    const bare = resultsReport(input({ run: null, version: null })).provenance;
    expect([bare.version, bare.recipe, bare.switches, bare.options, bare.data_file, bare.pose_search, bare.limits, bare.fit_started]).toEqual([null, null, null, null, null, null, null, null]);
    const none = resultsReport(input({ result: null }));
    expect(none.fit).toBeNull();
    expect(Object.entries(none.provenance).filter(([, x]) => x !== null).map(([k]) => k)).toEqual(["program", "version", "exported"]);
    // Time of flight has no wavelength and no 2θ.
    const tof = fit();
    tof.project.histogram.instrument = { type: "PNT", tof: { fltPath: 60, "2-theta": 90, difC: 5000 } };
    tof.project.histogram.limits = [1000, 20000];
    expect(resultsReport(input({ result: tof })).provenance).toMatchObject({ radiation: "neutron", wavelength: null, two_theta_limits: null, tof_limits: [1000, 20000] });
  });

  it("keeps the rows of a series, and none when no pattern is done", () => {
    const series = { routine: "structure", carry: "previous", options: { hold_guest_uiso: true }, carry_over_aborted: true, rows: [{ index: 0, name: "f1.xy", time: 1.5, status: "needs_review" as const, rwp: 5, gof: 1.2, held: 1, message: null, fractions: [["sI", 1]] as [string, number][], theta: [], cells: [], profile_source: null }] };
    expect(resultsReport(input({ series })).series).toEqual(series);
    expect(resultsReport(input({ series: { ...series, rows: [] } })).series).toBeNull();
    expect(resultsMd(resultsReport(input({ result: null, series })))).toContain("| 1 | f1.xy | 1.5 | needs review | 5 | 1.2 | 1 |");
  });
});

describe("the results file", () => {
  const r = resultsReport(input({ run: run({ pose_search: { phase: "sI", guest: "CH4", cage: "SC", seed: 7, steps: 300, restarts: 4, radius: 0.8, start: "centre", rank: 0, rwp: 5.1, reached: 3 } }) }));

  it("is the report itself as JSON", () => {
    expect(JSON.parse(resultsJson(r))).toEqual(JSON.parse(JSON.stringify(r)));
    expect(resultsFile(r, "json")).toEqual({ text: resultsJson(r), type: "application/json" });
  });

  it("is one table in full precision as CSV, with empty cells for what is missing", () => {
    const lines = resultsCsv(r).trimEnd().split("\n");
    expect(lines[0]).toBe(CSV_HEAD.join(","));
    expect(lines.every((l) => !l.includes("null") && !l.includes("undefined") && !l.includes("NaN"))).toBe(true);
    expect(lines).toContain("r_factors,,,Rwp,4.5123456789,,%,,");
    expect(lines).toContain("r_factors,,,Rexp,4.1,,%,,");
    expect(lines).toContain("r_factors,,,chi2,1.21,,,,");
    expect(lines).toContain("status,,,verdict,needs_review,,,,needs review");
    expect(lines).toContain(`cell,sI,,a,11.87654321,${r.fit!.phases[0].cell_sigma[0]},Å,,`);
    expect(lines).toContain("cell,sI,,alpha,90,,°,,");
    expect(lines).toContain("weight_fraction,sI,,weight fraction,1,,,,");
    expect(lines).toContain("hydration,sI,,hydration number,6.2,0.07,,,");
    expect(lines).toContain("occupancy,sI,SC/CH4,theta,0.8765,0.0123,,,");
    expect(lines).toContain("uiso,sI,H1,Uiso,0.075,0.006,Å²,tied,SC/CH4");
    expect(lines).toContain("uiso,sI,O3,Uiso,0.04,,Å²,unknown,host");
    expect(lines).toContain('held,,guest_uiso,guest_uiso_max,,,,,"Uiso of C1, 0.3 Å², is above the limit 0.2"');
    expect(lines).toContain("provenance,,,version,9.9.9,,,,");
    expect(lines).toContain("provenance,,pose_search,seed,7,,,,");
    expect(lines).toContain("provenance,,switches,refine_background,true,,,,");
    expect(lines).toContain("provenance,,,wavelength,1.540598,,,,");
    expect(lines).toContain('provenance,,,two_theta_limits,"[5,60]",,,,');
    expect(lines).toContain("provenance,,,wavelength_2,,,,,");
    // A text a spreadsheet would run is kept as text.
    const formula = resultsReport(input({ result: fit({ warnings: ["=1+1"] }) }));
    expect(resultsCsv(formula)).toContain("warning,,,,,,,,'=1+1");
  });

  it("is rounded at the σ as Markdown", () => {
    const md = resultsMd(r);
    expect(md).toContain("# Refinement results: demo");
    expect(md).toContain("Status: needs review.");
    expect(md).toContain("| 4.512 | 3.400 | 4.100 | 1.210 | 1.100 | 1000 |");
    expect(md).toContain("| sI | P m -3 n | 11.8765(2) | 11.8765(2) | 11.8765(2) | 90 | 90 | 90 | 1 | 6.20(7) |");
    expect(md).toContain("| sI | SC | CH4 | 0.876(12) |  |");
    expect(md).toContain("| sI | H1 | H | SC/CH4 | 0.075(6) | tied |");
    expect(md).toContain("| guest_uiso | guest_uiso_max | Uiso of C1, 0.3 Å², is above the limit 0.2 |");
    expect(md).toContain("| version | 9.9.9 |");
    expect(md).toContain('"seed":7');
    expect(resultsMd(resultsReport(input({ result: fit(), run: run({ recipe: "flagged" }) })))).toContain("Status: no verdict (the recipe has no gates).");
  });
});
