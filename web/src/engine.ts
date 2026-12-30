// SPDX-License-Identifier: Apache-2.0
// What the commands need from the engine. The page uses `engine-wasm.ts`; tests use fakes.
import type { Recipe } from "./params";
import type { MdRequest, SimRequest } from "./physics";
import type { Project } from "./project";
import type { TrajJob } from "./traj-worker";

export interface RefInfo {
  id: string;
  label: string;
  cell: number[];
}
export interface Tick {
  hkl: number[];
  two_theta: number;
  d: number;
  i: number;
}
/** `two_theta` is in µs for time-of-flight patterns. */
export interface SimResult {
  two_theta: number[];
  y: number[];
  ticks: Tick[];
  warnings?: string[];
}
export interface ExpData {
  two_theta: number[];
  intensity: number[];
  sigma: number[] | null;
}
export interface SiteInfo {
  label: string;
  species: string;
  xyz: [number, number, number];
  occ: number;
  uiso: number;
  uij: number[] | null;
  mult: number;
}
export interface StructureInfo {
  handle: number;
  block: string;
  cell: number[];
  space_group: string | null;
  laue: string | null;
  atoms: SiteInfo[];
  warnings: string[];
}
export interface MdInfo {
  frames: number;
  atoms: number;
  elements: Record<string, number>;
  cell: number[];
  dropped_virtual: number;
}
export interface ImageInfo {
  width: number;
  height: number;
  description?: string | null;
  min: number;
  max: number;
  sum: number;
}
export interface Integrated {
  two_theta: number[];
  patterns: { azimuth: [number, number]; intensity: number[]; sigma: number[] }[];
  pixels_used: number;
}
export interface StageRow {
  stage: string;
  blocks: string[];
  vary: string[];
  rwp: number;
  gof: number;
  chisq: number;
  cycles: number;
  converged: boolean;
  aborted: boolean;
  no_effect: string[];
  singular: string[];
  /** Factors and Rwp of the cell scan before the stage. */
  scan?: { phase: string; best: number; factors: number[]; rwp: number[] }[];
  /** Checked routines: whether the stage was kept, whether it settled, and its calls. */
  check?: StageCheck;
}
export interface StageCheck {
  accepted: boolean;
  strict: boolean;
  attempts: number;
  error?: { code: string; message: string };
}
/** A block a checked routine could not refine inside its limits; `code` names the gate. */
export interface Held {
  stage: string;
  blocks: string[];
  code: string;
  reason: string;
}
export interface BackgroundDiagnostics {
  over_subtraction: number;
  under_subtraction: number;
  peak_free_points: number;
  /** Reflections (2θ, bump in σ) whose intensity the background takes. */
  absorbed: [number, number][];
  flags: string[];
}
/** What a checked routine reports beside the refined values. */
export interface Checked {
  purpose: "identify" | "quantify" | "structure" | "irf";
  status: "stable_candidate" | "needs_review";
  held: Held[];
  warnings: string[];
  notes: string[];
  profile_source: "instrument" | "sample-derived" | "standard";
  /** Profile values held in the structure stages. */
  fixed: [string, number][];
  background: {
    /** The first estimate on the fitted points. */
    initial: number[];
    updates: { pass: number; accepted: boolean; reverted?: string; rwp_before: number | null; rwp_after: number | null; mean_change: number; max_change: number; diagnostics: BackgroundDiagnostics }[];
    diagnostics: BackgroundDiagnostics;
  };
  /** Peaks the fitted phases do not explain. */
  unexplained: { two_theta: number; weighted_residual: number }[];
  shares: number[];
  minor_profile: string[];
  /** Phases too small for their atoms to be refined: θ and the hydration number are the start values. */
  minor_structure: string[];
  loops: number;
  /** `stable`, `plateau`, `limit` or empty. */
  loop_end: string;
}
export interface Curves {
  two_theta: number[];
  y_obs: number[];
  y_calc: number[];
  y_bkg: number[];
  diff: number[];
}
/** Correlations of the values the last stage refined; `total` is larger than the matrix when it was cut. */
export interface Correlation {
  names: string[];
  values: number[];
  sigma: number[];
  matrix: number[][];
  total: number;
}
export interface FitResult {
  project: Project;
  parameters: { name: string; value: number; sigma: number; refined: boolean }[];
  rwp: number;
  rp: number;
  gof: number;
  /** Rwp / GOF (%), and GOF². */
  r_exp: number;
  chi2: number;
  chisq: number;
  nobs: number;
  converged: boolean;
  cancelled: boolean;
  warnings: string[];
  correlation: Correlation;
  stages: StageRow[];
  occupancy: {
    cages: { phase: string; cage: string; guest?: string; theta: number; sigma: number | null; population: number; cages_per_cell: number; /** θ is above 1 by more than σ. */ above_one?: boolean }[];
    /** One row per cage with more than one guest. */
    sums?: { phase: string; cage: string; guests: string[]; theta: number; sigma: number | null; above_one?: boolean }[];
    hydration: { phase: string; number: number; sigma: number | null; waters_per_cell: number; guests_per_cell: number }[];
    warnings: string[];
  };
  weight_fractions: { phase: string; fraction: number; sigma: number | null }[];
  curves: Curves;
  ticks: { phase: string; ticks: { hkl: number[]; two_theta: number; d: number; mult: number }[] }[];
  /** Present after a checked routine. */
  checked?: Checked;
}
export type FitEvent =
  | { kind: "cycle"; stage: string; cycle: number; rwp: number; gof: number }
  | { kind: "scan"; phase: string; factor: number; rwp: number }
  /** The worker's clock adds which stage of an estimated `of` this is, the seconds since the job began and, after three stages, the seconds left. */
  | { kind: "stage"; stage: string; rwp: number; gof: number; cycles: number; converged: boolean; check?: StageCheck; index?: number; of?: number; elapsed_s?: number; eta_s?: number }
  /** A checked routine starts part `index` of `of`; `eta_ms` is the mean time of the finished parts times the parts left. */
  | { kind: "step"; name: string; index: number; of: number; eta_ms?: number }
  /** The curves after a stage, for the plot. */
  | { kind: "curves"; result: FitResult };

/** One pattern of a series; without `sigma` the intensities are counts. */
export interface SeriesPattern {
  name: string;
  time?: number | null;
  x: number[];
  y: number[];
  sigma?: number[];
}
export interface SeriesOptions {
  routine: "quantify" | "structure";
  /** Start every pattern from the template, or from the last pattern in which no value was refused. */
  carry: "template" | "previous";
  /** Settings of the routine. */
  options?: Record<string, unknown>;
  keep_projects?: boolean;
  /** `carry: previous` also starts from a pattern in which a stage stopped without an accepted step. */
  carry_over_aborted?: boolean;
}
export interface SeriesRow {
  index: number;
  name: string;
  time?: number | null;
  status: "stable_candidate" | "needs_review" | "failed";
  rwp?: number | null;
  gof?: number | null;
  /** Blocks the routine held. */
  held: number;
  /** Why the pattern failed. */
  message?: string | null;
  fractions: [string, number][];
  /** θ per `phase/cage/guest`. */
  theta: [string, number][];
  cells: [string, number[]][];
  /** Where the peak widths came from; none for a failed pattern. */
  profile_source?: "instrument" | "sample-derived" | "standard" | null;
  seconds?: number | null;
}
export type SeriesEvent =
  /** An event of the fit of pattern `frame` (from 0); the stage clock runs over the whole series. */
  | { kind: "fit"; frame: number; event: FitEvent }
  /** A pattern is done: its row and fit (none for a failed one), and the state to go on from. */
  | { kind: "frame"; row: SeriesRow; result: FitResult | null; done: number; of: number; state: string; elapsed_s: number };
export interface SeriesResult {
  rows: SeriesRow[];
  done: number;
  of: number;
  /** For `Engine.series` to go on, and for `Engine.seriesCsv`. */
  state: string;
  csv: string;
  cancelled: boolean;
}
export interface GuestRequest {
  molecule: string;
  cage: string;
  theta: number;
  pose?: Pose;
  /** The guests of this cage fill it. */
  full?: boolean;
}
export interface BuildRequest {
  /** `sI`, `sII`, `sH`, `TBAB` or `TBPB`. */
  framework: string;
  name?: string;
  cell?: number[];
  guests?: GuestRequest[];
  hypothesis?: string;
}
export interface SiteRow {
  label: string;
  element: string;
  /** Sites per cell at the atom's position, and the number the project stores. */
  mult: number;
  stored_mult: number;
  site_symmetry: string;
  wyckoff?: string;
  /** For a guest atom: the nearest cage centre and its distance (Å). */
  cage?: string;
  cage_distance?: number;
  notes?: string[];
}
export interface SiteReport {
  rows: SiteRow[];
  /** Atoms whose site is another one than in the project given as `before`. */
  changes: { label: string; moved: number; note: string }[];
}

export interface UisoRow {
  site: string;
  cage: string;
  residue: string;
  element: string;
  uiso: number;
  uij: number[];
  biso: number;
  n: number;
  molecules: number;
  replicates: (number | null)[];
  mapped: boolean;
}
export interface UisoTable {
  space_group: string;
  cell: number[];
  md_cell: number[];
  rows: UisoRow[];
  frames: number[];
  site_moves: number[];
  cage_changes: number[];
  warnings: string[];
  notes: string[];
}
export interface HostAverage {
  factors: { phase: number; hkl: number[][]; f2: number[]; diffuse: number[]; frames: number; poses: number; warnings: string[] };
  pattern: { x: number[]; ycalc: number[]; ybkg: number[]; yobs: number[]; rwp: number } | null;
  warnings: string[];
}

/** The reflections of one phase and its Bragg agreement factors. */
export interface BraggTable {
  phase: string;
  /** Σ|Fobs − Fcalc| / ΣFobs, percent; null when no reflection counts. */
  rf: number | null;
  /** Σ|F²obs − F²calc| / ΣF²obs, percent. */
  rf2: number | null;
  counted: number;
  reflections: { hkl: [number, number, number]; multiplicity: number; d: number; position: number; f2_obs: number; f2_calc: number }[];
}
/** A rigid molecule: elements and Cartesian coordinates (Å) about its centre of mass. A built-in one also has its formula and where its geometry comes from. */
export interface Molecule {
  name: string;
  title?: string;
  elements: string[];
  xyz: [number, number, number][];
  /** Sum formula of a built-in molecule. */
  formula?: string;
  /** Where the geometry of a built-in molecule comes from. */
  source?: string;
}
/** Where a molecule sits in its cage: offset (Å) of its centre from the cage centre, and its orientation quaternion r, i, j, k. */
export interface Pose {
  offset: [number, number, number];
  quaternion: [number, number, number, number];
}
export interface SearchTarget {
  phase: string;
  guest: string;
  cage: string;
}
export interface SearchOptions {
  /** A run repeats exactly with its seed. */
  seed: number;
  /** Moves per restart. */
  steps: number;
  restarts: number;
  /** Where each restart begins: the cage centre in a random orientation, or the pose the guest has now. */
  start: "centre" | "current";
  /** Largest move from where a restart begins, Å. */
  radius: number;
  /** Score these orientations at the cage centre instead of searching. */
  orientations?: [number, number, number, number][] | null;
}
export interface FoundPose {
  guest: string;
  cage: string;
  pose: Pose;
}
/** One distinct pose of a search, best first: its Rwp and how many restarts ended there. */
export interface RankedPose {
  rwp: number;
  poses: FoundPose[];
  reached: number;
}
export interface SearchResult {
  ranked: RankedPose[];
  done: number;
  of: number;
  seed: number;
  cancelled: boolean;
}
export type SearchEvent =
  | { type: "step"; done: number; of: number; restart: number; best_rwp?: number | null }
  | { type: "best"; rwp: number; poses: FoundPose[] };
/** The typical pose of a guest in its cage from a trajectory. */
export interface MdPose {
  guest: string;
  cage: string;
  pose: Pose;
  /** Median heavy-atom rms distance (Å) of the poses to this one. */
  spread: number;
  /** Share of the poses within 0.5 Å of it. */
  share: number;
  n: number;
  warning?: string;
}

/** A bond of the molecule builder: atom indices from 0 and an order of 1, 2 or 3. */
export interface MolBond {
  a: number;
  b: number;
  order: number;
}
/** A molecule with bonds, for the builder: Cartesian Å; `charges` is left out for a neutral molecule. */
export interface MolStructure {
  elements: string[];
  xyz: [number, number, number][];
  bonds: MolBond[];
  charges?: number[];
}
/** One change to a molecule; atom indices from 0. */
export type MolEdit =
  | { op: "add_atom"; element: string; at: [number, number, number] }
  | { op: "add_bonded"; element: string; to: number; order: number }
  | { op: "delete"; atoms: number[] }
  | { op: "set_element"; atom: number; element: string }
  | { op: "set_charge"; atom: number; charge: number }
  | { op: "set_bond"; a: number; b: number; order: number }
  | { op: "add_hydrogens" }
  | { op: "remove_hydrogens" };
/** The force fields the builder minimizes in. */
export type ForceFieldName = "uff" | "mmff94" | "mmff94s";
export interface OptimizeOptions {
  max_steps: number;
  /** kcal/mol/Å. */
  grad_tol: number;
  energy_tol: number;
  /** One flag per atom; frozen atoms do not move. */
  frozen: boolean[];
  /** UFF when left out. */
  force_field?: ForceFieldName;
}
export interface OptimizeResult {
  structure: MolStructure;
  /** Energy in the force field below, kcal/mol. */
  energy: number;
  steps: number;
  converged: boolean;
  reason: "gradient" | "energy" | "steps" | "line search";
  /** kcal/mol/Å. */
  max_gradient: number;
  force_field: ForceFieldName;
  /** Atoms of each bond, angle, stretch-bend or torsion term MMFF had no tabulated parameter for; empty for UFF. */
  estimated: number[][];
}
export interface MolFile {
  structure: MolStructure;
  title: string;
  /** The bonds were found from the coordinates. */
  perceived: boolean;
  /** Bond orders that satisfy every valence were found. */
  orders_ok: boolean;
}
export type MolFormat = "pdb" | "mol" | "sdf" | "xyz";
/** A slice of an optimization: where it got to and the steps so far. */
export type OptimizeEvent = OptimizeResult & { total: number };

export interface Progress {
  stage: string;
  replicate: number;
  done: number;
  total: number;
}
/** Work in another thread that can be stopped. */
export interface Job<T> {
  done: Promise<T>;
  cancel(): void;
}

export interface Engine {
  version: string;
  references(): RefInfo[];
  referenceCif(id: string): Promise<string>;
  simulateReference(id: string, req: SimRequest): SimResult;
  parseStructure(cif: string, block?: string): StructureInfo;
  simulateStructure(handle: number, req: object): SimResult;
  parseExperimental(text: string): ExpData;
  recipes(): Recipe[];
  parseImage(data: Uint8Array): ImageInfo;
  parseImctrl(text: string): Record<string, unknown>;
  integrateImage(tif: Uint8Array, mask: Uint8Array | undefined, controls: string): Integrated;
  parseGpx(data: Uint8Array, histogram?: string): { project: Project; histograms: string[]; warnings: string[] };
  /** Read, check and write again in the engine's own form. */
  normalize(json: string): Project;
  /** The project with guests and/or water as pseudo atoms. */
  toPseudo(json: string, which: "guests" | "water" | "both"): Project;
  exportCif(json: string, phase: number): string;
  exportCsv(json: string): string;
  /** Every phase's reflections with observed and calculated |F|² and its Bragg R factors (percent). Null from an engine built before this. */
  reflectionTable(json: string): BraggTable[] | null;
  /** The reflections of every phase as CSV. */
  exportReflections(json: string): string;
  /** The refinement as a powder CIF: pattern, agreement factors, and per phase structure, weight fraction, Bragg R and reflections. */
  exportPowderCif(json: string): string;
  /** The instrument as a GSAS-II `.instprm` file. */
  exportInstprm(json: string): string;
  exportBundle(json: string): Uint8Array;
  loadMd(text: string): Promise<MdInfo>;
  simulateMd(frame: number, req: MdRequest): Promise<SimResult>;
  /** The built-in guest molecules. */
  guestMolecules(): Molecule[];
  /** A molecule from PDB text, about its centre of mass. */
  guestFromPdb(name: string, text: string): Molecule;
  /** The project with `molecule` in every `cage` of the phase at occupancy `theta`; `replace` takes out atoms on the cage centre first. */
  placeGuest(json: string, phase: string, cage: string, molecule: Molecule, theta: number, pose?: Pose, replace?: boolean): Project;
  removeGuest(json: string, phase: string, guest: string, cage: string): Project;
  /** The project with the guests of a named model (`SC_only`, `SC_LC`, `pure`). */
  guestHypothesis(json: string, phase: string, name: string, molecules: Molecule[]): Project;
  guestPose(json: string, phase: string, guest: string, cage: string): Pose;
  applyPose(json: string, phase: string, guest: string, cage: string, pose: Pose): Project;
  /** What reading a project found worth telling, as that one of its molecules stands for a built-in guest of the same name. An engine built before this gives none. */
  projectNotes(json: string): string[];
  /** The warning for a guest with a heavy atom within 2 Å of a host oxygen, or null. An engine built before this check gives null. */
  guestContact(json: string, phase: string, guest: string, cage: string): string | null;
  searchPose(projectJson: string, targets: SearchTarget[], options: Partial<SearchOptions>, on: (e: SearchEvent) => void): Job<SearchResult>;
  fit(projectJson: string, recipe: Recipe, on: (e: FitEvent) => void): Job<FitResult>;
  /** Refine `patterns` one after another on the project `templateJson`; with `state` it goes on where a stopped series ended. Shares its worker with `fit`: one of them at a time. */
  series(templateJson: string, patterns: SeriesPattern[], options: Partial<SeriesOptions>, state: string | null, on: (e: SeriesEvent) => void): Job<SeriesResult>;
  /** The summary table of a series state. */
  seriesCsv(state: string, templateJson: string, patterns: SeriesPattern[]): string;
  /** The project with a new hydrate phase built from a framework and its guests. */
  buildStructure(json: string, request: BuildRequest, molecules?: Molecule[]): Project;
  siteReport(json: string, phase: string, beforeJson?: string): SiteReport;
  /** [2θ, FWHM] of the instrument profile over the limits. */
  profileWidths(json: string, points: number): [number, number][];
  trajectory(job: TrajJob, on: (p: Progress) => void): Job<unknown>;
  /** A molecule from PDB, MOL/SDF or XYZ text. */
  molRead(text: string, format: MolFormat): MolFile;
  molWrite(structure: MolStructure, format: MolFormat, title: string): string;
  /** The molecule after one edit, and the atoms the edit added. */
  molEdit(structure: MolStructure, edit: MolEdit): { structure: MolStructure; added: number[] };
  /** Energy in `forceField` (UFF when left out), kcal/mol. */
  molEnergy(structure: MolStructure, forceField?: ForceFieldName): number;
  /** Distance (Å) of two atoms, angle of three, dihedral of four (degrees). */
  molMeasure(structure: MolStructure, atoms: number[]): number;
  /** A guest molecule with bonds found from its coordinates. */
  molFromGuest(molecule: Molecule): MolStructure;
  /** The rigid guest of a molecule, about its centre of mass. */
  molToGuest(structure: MolStructure, name: string, title: string): Molecule;
  /** A molecule from SMILES with a UFF-minimized geometry, built in a worker. */
  molFromSmiles(smiles: string): Promise<OptimizeResult>;
  /** UFF optimization in a worker, in slices; `on` gets the geometry after each. */
  molOptimize(structure: MolStructure, options: Partial<OptimizeOptions>, on: (e: OptimizeEvent) => void): Job<OptimizeResult & { total: number; cancelled: boolean }>;
}

export class Cancelled extends Error {
  constructor() {
    super("cancelled");
  }
}
