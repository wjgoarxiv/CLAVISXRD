// SPDX-License-Identifier: Apache-2.0
// Everything the page shows that is not in the project: overlays, files, jobs, results and the view.
import { Link, type AgentCli } from "./link";
import type { Engine, FitEvent, FitResult, HostAverage, ImageInfo, Integrated, Job, MdInfo, MdPose, Molecule, Progress, SearchEvent, SearchOptions, SearchResult, SearchTarget, SeriesPattern, SeriesResult, SeriesRow, SimResult, SiteReport, StructureInfo, Tick, UisoTable } from "./engine";
import { guestEntries, type GuestEntry } from "./guests";
import type { MolEditor } from "./molecule";
import type { FitRun, PoseApplied } from "./results";
import { ProjectStore } from "./project";
import type { Settings } from "./settings";
import type { TrajIndex } from "./traj-worker";
import type { TiffPreview } from "./tiff";
import type { BuilderError } from "./workflow";

export const VIEWS = ["plot", "structure", "image", "settings"] as const;
export const SIDES = ["inspect", "params", "fit", "agent"] as const;
export const BOTTOMS = ["results", "covariance", "series", "poses", "md", "log"] as const;
/** The ribbon tabs, in the order of the work. */
export const RIBBONS = ["file", "phases", "fit", "analyze", "export", "view"] as const;
export type View = (typeof VIEWS)[number];
export type Side = (typeof SIDES)[number];
export type Bottom = (typeof BOTTOMS)[number];
export type Ribbon = (typeof RIBBONS)[number];

export interface RefOverlay {
  id: string;
  label: string;
  cell: number[];
  on: boolean;
  scale: number;
  color: string;
  dash: number[];
}
export interface CifOverlay {
  id: string;
  name: string;
  text: string;
  info: StructureInfo;
  on: boolean;
  scale: number;
  color: string;
  dash: number[];
}
export interface MdState {
  name: string;
  info: MdInfo;
  load: number;
  frame: number;
  includeH: boolean;
  uiso: number;
  scale: number;
  on: boolean;
}
export interface ImageState {
  id: string;
  name: string;
  data: Uint8Array;
  info: ImageInfo;
  preview: TiffPreview | null;
  controls: Record<string, unknown>;
  controlsFrom: string | null;
  mask: { name: string; data: Uint8Array } | null;
  result: Integrated | null;
}
export interface TrajState {
  id: string;
  file: File;
  topology: File | null;
  index: TrajIndex | null;
}
/** The calculated pattern of the project: of the last fit, of a fit in progress, or of `calculate`. */
export interface Calculated {
  x: number[];
  calc: number[];
  bkg: number[];
  diff: number[];
  ticks: { phase: string; ticks: Tick[] }[];
  /** After a checked routine: its first background estimate, and the peaks the phases do not explain (2θ). */
  bkg0?: number[];
  unexplained?: number[];
  /** Project revision that it belongs to. */
  revision: number;
}
/** The staged recipe, one stage of the flagged parameters, or a checked routine. */
/** The automatic routine first: it is what a fit runs unless another is chosen. */
export const RECIPES = ["structure", "quantify", "identify", "hydrate_default", "flagged", "irf"] as const;
export type RecipeKind = (typeof RECIPES)[number];
export const ROUTINES: readonly RecipeKind[] = ["identify", "quantify", "structure", "irf"];
export const RECIPE_NAME = { hydrate_default: "recipeHydrate", flagged: "recipeFlagged", identify: "recipeIdentify", quantify: "recipeQuantify", structure: "recipeStructure", irf: "recipeIrf" } as const;
export const PLOT_MODES = ["fit", "background"] as const;
export type PlotMode = (typeof PLOT_MODES)[number];
export const PLOT_SCALES = ["linear", "sqrt", "log"] as const;
export type PlotScale = (typeof PLOT_SCALES)[number];
export const PLOT_DIFFS = ["plain", "weighted"] as const;
export type PlotDiff = (typeof PLOT_DIFFS)[number];
export interface Running {
  job: Job<unknown>;
  what: string;
  progress: Progress | null;
}
export interface PoseSearch {
  running: Job<SearchResult> | null;
  target: SearchTarget | null;
  options: SearchOptions | null;
  step: Extract<SearchEvent, { type: "step" }> | null;
  result: SearchResult | null;
  error: string | null;
}
/** Patterns refined one after another on the project as it was when the series began. */
export interface SeriesRun {
  patterns: SeriesPattern[];
  routine: "quantify" | "structure";
  carry: "template" | "previous";
  /** Whether the series began with "Fix a full cage at 1"; a change starts it anew. */
  atOne: boolean;
  /** Whether it began with "Hold a guest Uiso the fit puts below zero"; a change starts it anew. */
  holdUiso: boolean;
  /** Whether it began with "Refine guest orientation", with "Refine background", and with carrying over stopped stages; a change starts it anew. */
  orientation: boolean;
  background: boolean;
  carryAborted: boolean;
  /** One per pattern; null while it waits. */
  rows: (SeriesRow | null)[];
  /** The fits of finished patterns, for the plot; the oldest go first. */
  results: Map<number, FitResult>;
  running: Job<SeriesResult> | null;
  /** The project the series began with, and the state to go on from. */
  template: string | null;
  state: string | null;
  /** The pattern in work and the last stage of its fit. */
  frame: number | null;
  stage: Extract<FitEvent, { kind: "stage" }> | null;
  error: string | null;
  /** Why files of the last addition were left out, one line per file. */
  skipped: string[];
  /** The row whose fit the plot shows, and the quantity of the chart. */
  shown: number | null;
  quantity: string;
}
export const newSeries = (): SeriesRun => ({ patterns: [], routine: "quantify", carry: "template", atOne: false, holdUiso: false, orientation: false, background: false, carryAborted: false, rows: [], results: new Map(), running: null, template: null, state: null, frame: null, stage: null, error: null, skipped: [], shown: null, quantity: "rwp" });
export interface LogLine {
  time: string;
  level: "info" | "warn" | "error";
  text: string;
}

export class App {
  store = new ProjectStore();
  /** Files the user handed over, by name. */
  shelf = new Map<string, File>();
  refs: RefOverlay[] = [];
  cifs: CifOverlay[] = [];
  md: MdState | null = null;
  mdSim: SimResult | null = null;
  mdError: string | null = null;
  mdBusy = false;
  images: ImageState[] = [];
  trajectories: TrajState[] = [];
  calculated: Calculated | null = null;
  /** `run` is what the fit of `result` was started with, for the results file. */
  fit: { running: Job<FitResult> | null; events: FitEvent[]; result: FitResult | null; error: string | null; run?: FitRun | null } = { running: null, events: [], result: null, error: null };
  /** The fit before guests or water became pseudo atoms, to compare with. */
  baseline: { rwp: number; cages: { phase: string; cage: string; theta: number; sigma: number | null }[] } | null = null;
  /** The pose search of one guest: the run, its last progress and what it found. */
  search: PoseSearch = { running: null, target: null, options: null, step: null, result: null, error: null };
  /** Typical poses of the guests from the trajectories. */
  mdPoses: { phase: string; poses: MdPose[] } | null = null;
  /** The pose of a search that apply_pose put into the model last; none after another project, a renumbered model or its undo. */
  poseApplied: PoseApplied | null = null;
  series: SeriesRun = newSeries();
  /** A pattern of the series in place of the project's own in the plot. */
  shownPattern: { name: string; two_theta: number[]; intensity: number[]; sigma?: number[] } | null = null;
  /** The phase that is the standard of the instrument-profile routine. */
  standard = 0;
  /** [2θ, FWHM] of the instrument profile the routine found last. */
  widths: [number, number][] | null = null;
  /** Why the phase builder refused its last request, and on which line of its form. */
  builderError: BuilderError | null = null;
  /** The site table of a phase by its name, with the project revision it belongs to. */
  sites = new Map<string, { revision: number; report: SiteReport }>();
  /** The model before the last fit, to mark the sites it changed. */
  beforeFit: string | null = null;
  /** The structure routine also refines the origin and the orientation of guest molecules. */
  refineOrientation = false;
  /** The structure routine also refines the background terms against the structure model. */
  refineBackground = false;
  /** The structure routine fixes a cage at θ = 1 when the fit asks for more and 1 lies within 3 σ. */
  fullCageAtOne = false;
  holdGuestUiso = false;
  /** The molecule in the builder; null until one is started or opened. */
  editor: MolEditor | null = null;
  /** The builder's mouse tool and the element it draws. */
  molTool: { tool: "draw" | "select"; element: string } = { tool: "draw", element: "C" };
  private library: Molecule[] | null = null;
  mdRun: Running | null = null;
  uiso: { table: UisoTable; cuts: string[]; runs: unknown[] } | null = null;
  /** The atoms whose Uiso apply_md_uiso set and held, for the source column of the results file. */
  uisoApplied: { phase: string; sites: string[] } | null = null;
  average: HostAverage | null = null;
  boxPattern: { name: string; sim: SimResult; frames: number } | null = null;
  /** The recipe the user chose; null until then. */
  recipeChoice: RecipeKind | null = null;
  /**
   * The recipe a fit runs: the one chosen, and until one is chosen the automatic routine `structure`, which goes from
   * background and profile over the phase fractions to occupancies and checks every step. A time-of-flight pattern
   * starts with the staged recipe, because the checked routines are for constant wavelength.
   */
  get recipe(): RecipeKind {
    return this.recipeChoice ?? (this.store.project.histogram.instrument.tof ? "hydrate_default" : "structure");
  }
  set recipe(kind: RecipeKind) {
    this.recipeChoice = kind;
  }
  /** The fit curves, or the background against the pattern. */
  plotMode: PlotMode = "fit";
  /** The intensity axis; the difference as obs − calc or divided by σ; the running χ² over the pattern. */
  plotScale: PlotScale = "linear";
  plotDiff: PlotDiff = "plain";
  cumulative = false;
  maxCycles = 20;
  axis: "tth" | "q" | "d" = "tth";
  view: View = "plot";
  side: Side = "inspect";
  bottom: Bottom = "results";
  /** The ribbon tab, and whether its commands show or only the tabs. */
  ribbon: Ribbon = "file";
  ribbonOpen = true;
  /** Tree node the inspector shows. */
  selected = "project";
  log: LogLine[] = [];
  engine: Engine | null = null;
  engineError: string | null = null;
  engineStarted!: () => void;
  /** Settles at `engineStarted()`, once `engine` is set or `engineError` says why it is not. */
  readonly engineUp = new Promise<void>((resolve) => (this.engineStarted = resolve));
  /** Tree groups that are folded. */
  folded = new Set<string>();
  /** Text filter of the parameter table. */
  filter = "";
  /** Literature records built into the page, for built-in guests whose engine entry has none; null until loaded. */
  /** What is typed to find a guest, per list of the page (place, build, molecule). */
  guestFilter: Record<string, string> = {};
  /** The guest chosen in a list before its form is sent, per list or row (place, build0…, molecule). */
  guestPick: Record<string, string> = {};
  /** Bumped to draw the plot at its full range again. */
  zoomReset = 0;
  private listeners = new Set<() => void>();
  private queued = false;

  link = new Link(() => this.changed());
  /** The agent CLI the Agent link tab explains. */
  agentCli: AgentCli = "claude";
  /** The step the connection guide shows; null while it is closed. */
  connectStep: number | null = null;

  constructor(public settings: Settings) {
    this.store.onChange(() => this.changed());
  }

  onChange(f: () => void) {
    this.listeners.add(f);
  }

  /** Tell the views, once per turn. */
  changed() {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      for (const f of this.listeners) f();
    });
  }

  say(level: LogLine["level"], text: string) {
    this.log.push({ time: new Date().toTimeString().slice(0, 8), level, text });
    if (this.log.length > 500) this.log.shift();
    this.changed();
  }

  image(id?: string): ImageState | null {
    if (id) return this.images.find((i) => i.id === id) ?? null;
    return this.images.find((i) => this.selected === i.id) ?? this.images[0] ?? null;
  }

  /** The built-in guest molecules, then the project's own. */
  get molecules(): Molecule[] {
    if (!this.library && this.engine) this.library = this.engine.guestMolecules();
    return [...(this.library ?? []), ...(this.store.project.molecules ?? [])];
  }

  /** The same molecules as the page lists them: each with its formula. */
  get guests(): GuestEntry[] {
    void this.molecules;
    return guestEntries(this.library ?? [], this.store.project.molecules ?? []);
  }

  /** Whether the calculated pattern belongs to the project as it is now. */
  get fresh() {
    return !!this.calculated && this.calculated.revision === this.store.revision;
  }
}
