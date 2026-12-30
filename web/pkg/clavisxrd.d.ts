/* tslint:disable */
/* eslint-disable */

/**
 * Method B: frame-averaged structure factors.
 */
export class MdAverageF {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * `{factors, pattern, warnings}` of the guests on their host, or the pattern of the whole box with
     * its number of frames.
     */
    finish(): any;
    /**
     * The bytes of one frame.
     */
    push(name: string, bytes: Uint8Array | number[]): void;
    replicate(topology_name: string, topology: Uint8Array | number[], align?: Uint8Array | number[] | null): any;
}

/**
 * The typical pose of each guest in its cage, over the frames of one or more runs.
 */
export class MdPoses {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * `[{guest, cage, pose, spread, share, n, warning}]`
     */
    finish(): any;
    /**
     * The bytes of one frame.
     */
    push(name: string, bytes: Uint8Array | number[]): void;
    replicate(topology_name: string, topology: Uint8Array | number[], align?: Uint8Array | number[] | null): any;
}

/**
 * Method A: displacement parameters.
 */
export class MdUiso {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Number of frames used.
     */
    finish_replicate(): number;
    /**
     * The bytes of one frame.
     */
    push(name: string, bytes: Uint8Array | number[]): void;
    replicate(topology_name: string, topology: Uint8Array | number[], align?: Uint8Array | number[] | null): any;
    table(): any;
}

/**
 * A minimization the page steps a slice at a time (`run`), so it can draw each slice and see
 * a stop in between. It keeps its L-BFGS memory between slices: the slices walk the path of one
 * `mol_optimize` call with the same options. Call `free()` when done with it.
 */
export class MolDescent {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Whether the descent has ended (converged, stalled or out of steps).
     */
    done(): boolean;
    /**
     * `options` as for `mol_optimize`; `max_steps` is the budget of the whole descent.
     */
    constructor(structure_js: any, options: any);
    /**
     * Up to `steps` more steps: `{structure, energy, steps, converged, reason, max_gradient,
     * force_field, estimated}`, with `steps` counted from the start of the descent.
     */
    run(steps: number): any;
}

/**
 * Frame index of a trajectory, by the ranges it asks for.
 */
export class TrajIndexer {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    feed(bytes: Uint8Array | number[]): void;
    /**
     * `{frames: [{start, end, atoms, step, time}], without_coordinates, cut}`
     */
    finish(): any;
    /**
     * Bytes looked at, of the whole file.
     */
    progress(): Float64Array;
    /**
     * [start, end) of the bytes to read next.
     */
    want(): Float64Array | undefined;
}

/**
 * Put the Uiso of a method-A table into a project: `{project, applied}`. `options` is
 * `{mode: "hold" | "start" | "limit", width: {relative: w} | {absolute: w}}`; without it the
 * values are held, as before. `applied` says which parameters got which value and how, and is
 * what `release_md_uiso` takes.
 */
export function apply_md_uiso(project_json: string, table: any, options: any): any;

/**
 * Project JSON with a guest moved to `pose`. A pose that touches the host is applied all the same:
 * `guest_contact` gives the warning for it.
 */
export function apply_pose(project_json: string, phase: string, guest: string, cage: string, pose_js: any): string;

/**
 * Project JSON with a new hydrate phase. `request`: `{framework, name?, cell?, guests: [{molecule,
 * cage, theta, pose?, full?}], hypothesis?}`; `molecules` come before the built-in ones of the same name.
 */
export function build_structure(project_json: string, request: any, molecules: any): string;

/**
 * Zip with the files and script that build the project in GSAS-II.
 */
export function export_bundle(project_json: string): Uint8Array;

/**
 * CIF of one phase of a project JSON.
 */
export function export_cif(project_json: string, phase: number): string;

/**
 * Observed and calculated pattern of a project JSON with points, as CSV.
 */
export function export_csv(project_json: string): string;

/**
 * The instrument of a project as a GSAS-II `.instprm` file. A sample-derived profile says in its
 * header that it is not a calibrated instrument profile.
 */
export function export_instprm(project_json: string): string;

/**
 * The refinement of a project JSON with points as a powder CIF: pattern, agreement factors, and
 * per phase the structure, weight fraction, Bragg R factors and reflections.
 */
export function export_powder_cif(project_json: string): string;

/**
 * The reflections of every phase of a project JSON with points, as CSV.
 */
export function export_reflections(project_json: string): string;

export function fit_cancel(handle: number): void;

/**
 * Keep a fit for a project JSON whose `histogram.data.points` holds the pattern.
 */
export function fit_create(project_json: string): number;

export function fit_result(handle: number): any;

/**
 * Run a recipe (JSON) and return its result. `progress` is called with every cycle, scan point and
 * stage, and may call `fit_cancel`; the call blocks until the run ends.
 */
export function fit_run(handle: number, recipe_json: string, progress?: Function | null): any;

/**
 * How near `guest` in `cage` comes to the host water: `{heavy: [label, Å] | null, contact: {atom,
 * distance, limit} | null}`.
 */
export function guest_clearance(project_json: string, phase: string, guest: string, cage: string): any;

/**
 * The warning for `guest` in `cage` when a heavy atom of it is within 2 Å of a host oxygen, or null.
 */
export function guest_contact(project_json: string, phase: string, guest: string, cage: string): any;

/**
 * A molecule from the ATOM and HETATM records of PDB text.
 */
export function guest_from_pdb(name: string, text: string): any;

/**
 * Project JSON with the guests of the model `name` (`SC_only`, `SC_LC` or `pure`) built from `molecules`.
 */
export function guest_hypothesis(project_json: string, phase: string, name: string, molecules: any): string;

/**
 * The built-in guest molecules: `{name, title, elements, xyz}` with Cartesian Å about the centre of
 * mass, and beside these `formula` and `source` (where the geometry comes from). An entry is
 * still a molecule for the calls that take one: they read the first four keys and drop the others.
 */
export function guest_molecules(): any;

/**
 * `{offset, quaternion}` of a guest in its cage.
 */
export function guest_pose(project_json: string, phase: string, guest: string, cage: string): any;

export function guest_search_cancel(handle: number): void;

/**
 * Keep a pose search for `targets` (`[{phase, guest, cage}]`) of a project JSON whose
 * `histogram.data.points` holds the pattern. `options`: `{seed, steps, restarts, radius, orientations}`.
 */
export function guest_search_create(project_json: string, targets: any, options: any): number;

/**
 * `{ranked: [{rwp, poses: [{guest, cage, pose}], reached}], done, of, seed}` of a search, also of a stopped one.
 */
export function guest_search_result(handle: number): any;

/**
 * Up to `moves` moves (0: to the end); returns `{done, of, finished, best_rwp}`. `progress` gets
 * `{type: "step", done, of, restart, best_rwp}` every ten moves and `{type: "best", rwp, poses}` when
 * the best pose improves, and may call `guest_search_cancel`.
 */
export function guest_search_run(handle: number, moves: number, progress?: Function | null): any;

/**
 * 1D patterns from a TIFF image, an optional .bmp mask and image controls (JSON).
 */
export function integrate_image(tif: Uint8Array | number[], mask: Uint8Array | number[] | null | undefined, controls_json: string): any;

/**
 * Recipes `fit_run` can take, as objects: the staged default first, then the checked routines
 * `identify`, `quantify` and `structure`, which have no stage list of their own.
 */
export function list_recipes(): any;

export function list_references(): any;

/**
 * Start method B. With a project, the guests named in `job.guests` are averaged on the fixed atoms of
 * phase `phase`; without one, the whole box is averaged and `job.request` is a `simulate_md` request.
 */
export function md_average_f(project_json: string | null | undefined, phase: number, job: any): MdAverageF;

/**
 * Start the poses of the guests of phase `phase`: those named in `guests`, or all of them.
 */
export function md_pose(project_json: string, phase: number, guests: any): MdPoses;

/**
 * Start method A on phase `phase` of a project. For every trajectory: `replicate`, then `push` each
 * frame, then `finish_replicate`; `table` at the end.
 */
export function md_uiso(project_json: string, phase: number, job: any): MdUiso;

/**
 * One edit (`{op: "add_atom" | "add_bonded" | "delete" | "set_element" | "set_charge" |
 * "set_bond" | "add_hydrogens" | "remove_hydrogens", ...}`): `{structure, added}`.
 */
export function mol_edit(structure_js: any, op: any): any;

/**
 * A molecule from SMILES with hydrogens and a built 3D geometry only (no minimization).
 */
export function mol_embed_smiles(smiles: string): any;

/**
 * Energy (kcal/mol) of a structure as it stands in `force_field` (`uff`, `mmff94` or `mmff94s`);
 * UFF when left out.
 */
export function mol_energy(structure_js: any, force_field?: string | null): number;

/**
 * A guest (`{name, title, elements, xyz}`) as a bonded structure, bonds found from coordinates.
 */
export function mol_from_guest(guest: any): any;

/**
 * A molecule from SMILES with hydrogens and a UFF-minimized geometry, as `mol_optimize` returns it.
 */
export function mol_from_smiles(smiles: string): any;

/**
 * Distance (Å) of two atoms, angle (degrees) of three, dihedral (degrees) of four.
 */
export function mol_measure(structure_js: any, atoms: Uint32Array | number[]): number;

/**
 * Minimization in UFF (the default), MMFF94 or MMFF94s: `options` `{max_steps, grad_tol,
 * energy_tol, frozen, force_field}` (all optional; `force_field` is `uff`, `mmff94` or `mmff94s`);
 * returns `{structure, energy, steps, converged, reason, max_gradient, force_field, estimated}`.
 * Calling it again on the returned structure continues the descent.
 */
export function mol_optimize(structure_js: any, options: any): any;

/**
 * A molecule from PDB, MOL/SDF or XYZ text; `format` is a file extension (`pdb`, `mol`, `sdf`, `xyz`).
 */
export function mol_read(text: string, format: string): any;

/**
 * The rigid guest of a structure, about its centre of mass: `{name, title, elements, xyz}`.
 */
export function mol_to_guest(structure_js: any, name: string, title: string): any;

/**
 * File text of a structure in `format` (`pdb`, `mol`, `sdf` or `xyz`).
 */
export function mol_write(structure_js: any, format: string, title: string): string;

export function parse_experimental(text: string): any;

/**
 * A GSAS-II project file as `{project, histograms, warnings}`; `histogram` picks one by name (the
 * first by default).
 */
export function parse_gpx(data: Uint8Array | number[], histogram?: string | null): any;

/**
 * Size, range and description of a TIFF detector image.
 */
export function parse_image(data: Uint8Array | number[]): any;

export function parse_imctrl(text: string): any;

export function parse_md(text: string): any;

export function parse_structure(cif_text: string, block?: string | null): any;

/**
 * Project JSON with `molecule` in every `cage` of `phase` at occupancy `theta`, as one rigid body at
 * the cage centre or at `pose`. With `replace`, atoms on the cage centre go first. A molecule that
 * touches the host is placed all the same: `guest_contact` gives the warning for it.
 */
export function place_guest(project_json: string, phase: string, cage: string, molecule_js: any, theta: number, pose_js: any, replace: boolean): string;

/**
 * `[[2θ, FWHM]]` (degrees) of the instrument profile at `points` positions over the limits.
 */
export function profile_widths(project_json: string, points: number): any;

/**
 * Check a project JSON and return it as an object.
 */
export function project_from_json(json: string): any;

/**
 * What reading `project_json` found worth telling: a list of sentences, as that a molecule of the
 * project stands for a built-in guest of the same name. Empty for most projects.
 */
export function project_notes(project_json: string): any;

/**
 * Check a project object and return its JSON.
 */
export function project_to_json(project: any): string;

/**
 * The reflections of every phase of a project JSON with points: `[{phase, rf, rf2, counted,
 * reflections: [{hkl, multiplicity, d, position, f2_obs, f2_calc}]}]`, the R factors in percent.
 */
export function reflection_table(project_json: string): any;

/**
 * Take back the hold or the windows of an `applied` that `apply_md_uiso` returned:
 * `{project, released}`. The MD values stay as the start of a refinement; with `restore` true the
 * Uiso from before come back.
 */
export function release_md_uiso(project_json: string, applied: any, restore?: boolean | null): any;

/**
 * Project JSON without the guest `guest` of `cage`.
 */
export function remove_guest(project_json: string, phase: string, guest: string, cage: string): string;

export function series_cancel(handle: number): void;

/**
 * Keep a series of `patterns` (`[{name, time?, x, y, sigma?}]`) on the project of `template_json`.
 * `options`: `{routine: "quantify" | "structure", carry: "template" | "previous", options, keep_projects}`.
 */
export function series_create(template_json: string, patterns: any, options: any): number;

/**
 * The summary of a series as CSV, one row per finished pattern.
 */
export function series_csv(handle: number): string;

/**
 * Forget a series: its patterns leave the module's memory. A running series is refused.
 */
export function series_free(handle: number): void;

/**
 * Keep a series that goes on from `state_json` (`series_state`), with the template and patterns it was started with.
 */
export function series_resume(state_json: string, template_json: string, patterns: any): number;

/**
 * Refine the next pattern; returns `{row?, result?, done, of, finished}`. `progress` gets the fit
 * events of the routine and may call `series_cancel`, which stops inside the pattern without a row.
 */
export function series_run(handle: number, progress?: Function | null): any;

/**
 * Write the seconds pattern `index` (from 0) took into its row.
 */
export function series_stamp(handle: number, index: number, seconds: number): void;

/**
 * The state of a series as JSON text, for `series_resume`.
 */
export function series_state(handle: number): string;

export function simulate(ref_id: string, request: any): any;

export function simulate_md(text: string, frame: number, request: any): any;

/**
 * Pattern of a parsed structure: X-ray or constant-wavelength neutron ([`StructRequest`]), or
 * time-of-flight neutron when `radiation` is "tof" ([`TofRequest`]).
 */
export function simulate_structure(handle: number, request: any): any;

/**
 * `{rows, changes}`: the site table of `phase`, and what differs from `before_json` when given.
 */
export function site_report(project_json: string, phase: string, before_json?: string | null): any;

export function start(): void;

/**
 * Project JSON with "guests", "water" or "both" as pseudo atoms.
 */
export function to_pseudo(project_json: string, which: string): string;

/**
 * Decode the frames in `bytes` (whole frames of one file): `[{step, time, cell, x}]` in nm, `x` a
 * Float32Array of 3 × atoms.
 */
export function traj_frames(name: string, bytes: Uint8Array | number[]): any;

/**
 * Start indexing a .trr, .xtc or .gro trajectory of `size` bytes: read the range of `want`, hand it to
 * `feed`, repeat until `want` is undefined, then `finish`.
 */
export function traj_index(name: string, size: number): TrajIndexer;

/**
 * Residues of a .gro or .tpr topology with their class and counts.
 */
export function traj_topology(name: string, bytes: Uint8Array | number[]): any;

export function version(): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_mdaveragef_free: (a: number, b: number) => void;
    readonly __wbg_mdposes_free: (a: number, b: number) => void;
    readonly __wbg_mduiso_free: (a: number, b: number) => void;
    readonly __wbg_moldescent_free: (a: number, b: number) => void;
    readonly __wbg_trajindexer_free: (a: number, b: number) => void;
    readonly apply_md_uiso: (a: number, b: number, c: any, d: any) => [number, number, number];
    readonly apply_pose: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: any) => [number, number, number, number];
    readonly build_structure: (a: number, b: number, c: any, d: any) => [number, number, number, number];
    readonly export_bundle: (a: number, b: number) => [number, number, number, number];
    readonly export_cif: (a: number, b: number, c: number) => [number, number, number, number];
    readonly export_csv: (a: number, b: number) => [number, number, number, number];
    readonly export_instprm: (a: number, b: number) => [number, number, number, number];
    readonly export_powder_cif: (a: number, b: number) => [number, number, number, number];
    readonly export_reflections: (a: number, b: number) => [number, number, number, number];
    readonly fit_cancel: (a: number) => [number, number];
    readonly fit_create: (a: number, b: number) => [number, number, number];
    readonly fit_result: (a: number) => [number, number, number];
    readonly fit_run: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly guest_clearance: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number];
    readonly guest_contact: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number];
    readonly guest_from_pdb: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly guest_hypothesis: (a: number, b: number, c: number, d: number, e: number, f: number, g: any) => [number, number, number, number];
    readonly guest_molecules: () => [number, number, number];
    readonly guest_pose: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number];
    readonly guest_search_cancel: (a: number) => [number, number];
    readonly guest_search_create: (a: number, b: number, c: any, d: any) => [number, number, number];
    readonly guest_search_result: (a: number) => [number, number, number];
    readonly guest_search_run: (a: number, b: number, c: number) => [number, number, number];
    readonly integrate_image: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly list_recipes: () => [number, number, number];
    readonly list_references: () => [number, number, number];
    readonly md_average_f: (a: number, b: number, c: number, d: any) => [number, number, number];
    readonly md_pose: (a: number, b: number, c: number, d: any) => [number, number, number];
    readonly md_uiso: (a: number, b: number, c: number, d: any) => [number, number, number];
    readonly mdaveragef_finish: (a: number) => [number, number, number];
    readonly mdaveragef_push: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly mdaveragef_replicate: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly mdposes_finish: (a: number) => [number, number, number];
    readonly mdposes_push: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly mdposes_replicate: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly mduiso_finish_replicate: (a: number) => [number, number, number];
    readonly mduiso_push: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly mduiso_replicate: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly mduiso_table: (a: number) => [number, number, number];
    readonly mol_edit: (a: any, b: any) => [number, number, number];
    readonly mol_embed_smiles: (a: number, b: number) => [number, number, number];
    readonly mol_energy: (a: any, b: number, c: number) => [number, number, number];
    readonly mol_from_guest: (a: any) => [number, number, number];
    readonly mol_from_smiles: (a: number, b: number) => [number, number, number];
    readonly mol_measure: (a: any, b: number, c: number) => [number, number, number];
    readonly mol_optimize: (a: any, b: any) => [number, number, number];
    readonly mol_read: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly mol_to_guest: (a: any, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly mol_write: (a: any, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly moldescent_done: (a: number) => number;
    readonly moldescent_new: (a: any, b: any) => [number, number, number];
    readonly moldescent_run: (a: number, b: number) => [number, number, number];
    readonly parse_experimental: (a: number, b: number) => [number, number, number];
    readonly parse_gpx: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly parse_image: (a: number, b: number) => [number, number, number];
    readonly parse_imctrl: (a: number, b: number) => [number, number, number];
    readonly parse_md: (a: number, b: number) => [number, number, number];
    readonly parse_structure: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly place_guest: (a: number, b: number, c: number, d: number, e: number, f: number, g: any, h: number, i: any, j: number) => [number, number, number, number];
    readonly profile_widths: (a: number, b: number, c: number) => [number, number, number];
    readonly project_from_json: (a: number, b: number) => [number, number, number];
    readonly project_notes: (a: number, b: number) => [number, number, number];
    readonly project_to_json: (a: any) => [number, number, number, number];
    readonly reflection_table: (a: number, b: number) => [number, number, number];
    readonly release_md_uiso: (a: number, b: number, c: any, d: number) => [number, number, number];
    readonly remove_guest: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly series_cancel: (a: number) => [number, number];
    readonly series_create: (a: number, b: number, c: any, d: any) => [number, number, number];
    readonly series_csv: (a: number) => [number, number, number, number];
    readonly series_free: (a: number) => [number, number];
    readonly series_resume: (a: number, b: number, c: number, d: number, e: any) => [number, number, number];
    readonly series_run: (a: number, b: number) => [number, number, number];
    readonly series_stamp: (a: number, b: number, c: number) => [number, number];
    readonly series_state: (a: number) => [number, number, number, number];
    readonly simulate: (a: number, b: number, c: any) => [number, number, number];
    readonly simulate_md: (a: number, b: number, c: number, d: any) => [number, number, number];
    readonly simulate_structure: (a: number, b: any) => [number, number, number];
    readonly site_report: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly start: () => void;
    readonly to_pseudo: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly traj_frames: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly traj_index: (a: number, b: number, c: number) => [number, number, number];
    readonly traj_topology: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly trajindexer_feed: (a: number, b: number, c: number) => [number, number];
    readonly trajindexer_finish: (a: number) => [number, number, number];
    readonly trajindexer_progress: (a: number) => [number, number, number, number];
    readonly trajindexer_want: (a: number) => [number, number, number, number];
    readonly version: () => [number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
