// SPDX-License-Identifier: Apache-2.0
// The engine of the page: the WASM build, with MD patterns, trajectories and fits in workers.
import init, * as wasm from "../pkg/clavisxrd.js";
import { Cancelled, type BraggTable, type Engine, type FitEvent, type FitResult, type Job, type MdInfo, type MolFile, type MolStructure, type Molecule, type OptimizeEvent, type OptimizeResult, type Pose, type Progress, type SearchResult, type SeriesEvent, type SeriesResult, type SimResult, type SiteReport, type StructureInfo } from "./engine";
import type { FitMessage, FitReply } from "./fit-worker";
import type { SearchMessage, SearchReply } from "./search-worker";
import type { MdJob, MdReply } from "./md-worker";
import type { MolMessage, MolReply } from "./mol-worker";
import type { Recipe } from "./params";
import type { Project } from "./project";
import type { TrajJob, TrajReply } from "./traj-worker";

/** How long a worker may take to stop by itself before it is ended. */
const STOP_MS = 400;

type Reply = MdReply | TrajReply | FitReply | SearchReply | MolReply;

/** A worker that is made again after it was ended or failed. */
class Pool {
  private worker: Worker | null = null;
  private waiting = new Map<number, { reply: (r: Reply) => void; fail: (e: Error) => void }>();
  private next = 1;

  constructor(private make: () => Worker) {}

  private get live(): Worker {
    if (this.worker) return this.worker;
    const w = this.make();
    w.onmessage = (e: MessageEvent<Reply>) => {
      const entry = this.waiting.get(e.data.id);
      if ("ok" in e.data) this.waiting.delete(e.data.id);
      entry?.reply(e.data);
    };
    w.onerror = w.onmessageerror = () => this.end(new Error("the worker stopped"));
    return (this.worker = w);
  }

  /** End the worker; every call that waits fails with `why`. */
  end(why: Error) {
    this.worker?.terminate();
    this.worker = null;
    const all = [...this.waiting.values()];
    this.waiting.clear();
    for (const { fail } of all) fail(why);
  }

  call<T>(message: object, on?: (r: Reply) => void): Job<T> {
    const id = this.next++;
    const done = new Promise<T>((resolve, reject) => {
      this.waiting.set(id, {
        fail: reject,
        reply: (r) => {
          if (!("ok" in r)) on?.(r);
          else if (r.ok) resolve(r.value as T);
          else reject("cancelled" in r && r.cancelled ? new Cancelled() : new Error(r.error));
        },
      });
      this.live.postMessage({ ...message, id });
    });
    return {
      done,
      cancel: () => {
        if (!this.waiting.has(id)) return;
        this.live.postMessage({ kind: "cancel", id });
        setTimeout(() => {
          if (this.waiting.has(id)) this.end(new Cancelled());
        }, STOP_MS);
      },
    };
  }
}

const cifs = import.meta.glob("../../fixtures/structures/*.cif", { query: "?raw", import: "default" }) as Record<string, () => Promise<string>>;

export async function loadEngine(): Promise<Engine> {
  await init();
  const md = new Pool(() => new Worker(new URL("./md-worker.ts", import.meta.url), { type: "module" }));
  const traj = new Pool(() => new Worker(new URL("./traj-worker.ts", import.meta.url), { type: "module" }));
  const fits = new Pool(() => new Worker(new URL("./fit-worker.ts", import.meta.url), { type: "module" }));
  const searches = new Pool(() => new Worker(new URL("./search-worker.ts", import.meta.url), { type: "module" }));
  const mols = new Pool(() => new Worker(new URL("./mol-worker.ts", import.meta.url), { type: "module" }));
  return {
    version: wasm.version(),
    references: () => wasm.list_references(),
    referenceCif: (id) => {
      const load = cifs[`../../fixtures/structures/${id}.cif`];
      return load ? load() : Promise.reject(new Error(`no structure for ${id}`));
    },
    simulateReference: (id, req) => wasm.simulate(id, req) as SimResult,
    parseStructure: (cif, block) => wasm.parse_structure(cif, block) as StructureInfo,
    simulateStructure: (handle, req) => {
      const r = wasm.simulate_structure(handle, req) as SimResult & { tof?: number[] };
      if (!r.tof) return r;
      return { two_theta: r.tof, y: r.y, ticks: r.ticks.map((t) => ({ ...t, two_theta: (t as { tof?: number }).tof ?? 0 })) };
    },
    parseExperimental: (text) => wasm.parse_experimental(text),
    recipes: () => wasm.list_recipes() as Recipe[],
    parseImage: (data) => wasm.parse_image(data),
    parseImctrl: (text) => wasm.parse_imctrl(text),
    integrateImage: (tif, mask, controls) => wasm.integrate_image(tif, mask, controls),
    parseGpx: (data, histogram) => wasm.parse_gpx(data, histogram),
    normalize: (json) => JSON.parse(wasm.project_to_json(wasm.project_from_json(json))) as Project,
    toPseudo: (json, which) => JSON.parse(wasm.to_pseudo(json, which)) as Project,
    exportCif: wasm.export_cif,
    exportCsv: wasm.export_csv,
    reflectionTable: (json) => ((wasm as { reflection_table?: (json: string) => unknown }).reflection_table?.(json) as BraggTable[] | undefined) ?? null,
    exportReflections: (json) => wasm.export_reflections(json),
    exportPowderCif: (json) => wasm.export_powder_cif(json),
    exportInstprm: wasm.export_instprm,
    exportBundle: wasm.export_bundle,
    loadMd: (text) => md.call<MdInfo>({ kind: "load", text } satisfies MdJob).done,
    simulateMd: (frame, req) => md.call<SimResult>({ kind: "simulate", frame, req } satisfies MdJob).done,
    guestMolecules: () => wasm.guest_molecules() as Molecule[],
    guestFromPdb: (name, text) => wasm.guest_from_pdb(name, text) as Molecule,
    placeGuest: (json, phase, cage, molecule, theta, pose, replace) => JSON.parse(wasm.place_guest(json, phase, cage, molecule, theta, pose, replace ?? false)) as Project,
    removeGuest: (json, phase, guest, cage) => JSON.parse(wasm.remove_guest(json, phase, guest, cage)) as Project,
    guestHypothesis: (json, phase, name, molecules) => JSON.parse(wasm.guest_hypothesis(json, phase, name, molecules)) as Project,
    guestPose: (json, phase, guest, cage) => wasm.guest_pose(json, phase, guest, cage) as Pose,
    applyPose: (json, phase, guest, cage, pose) => JSON.parse(wasm.apply_pose(json, phase, guest, cage, pose)) as Project,
    projectNotes: (json) => ((wasm as { project_notes?: (json: string) => unknown }).project_notes?.(json) as string[] | undefined) ?? [],
    guestContact: (json, phase, guest, cage) => ((wasm as { guest_contact?: (...a: string[]) => unknown }).guest_contact?.(json, phase, guest, cage) as string | null | undefined) ?? null,
    searchPose: (project, targets, options, on) =>
      searches.call<SearchResult>({ kind: "search", project, targets, options } satisfies Omit<Extract<SearchMessage, { kind: "search" }>, "id">, (r) => "event" in r && "type" in r.event && on(r.event)),
    fit: (project, recipe, on: (e: FitEvent) => void) =>
      fits.call<FitResult>({ kind: "fit", project, recipe } satisfies Omit<Extract<FitMessage, { kind: "fit" }>, "id">, (r) => "event" in r && on(r.event as FitEvent)),
    series: (template, patterns, options, state, on) =>
      fits.call<SeriesResult>({ kind: "series", template, patterns, options, state } satisfies Omit<Extract<FitMessage, { kind: "series" }>, "id">, (r) => "event" in r && on(r.event as SeriesEvent)),
    seriesCsv: (state, template, patterns) => {
      const handle = wasm.series_resume(state, template, patterns);
      try {
        return wasm.series_csv(handle);
      } finally {
        wasm.series_free(handle);
      }
    },
    buildStructure: (json, request, molecules) => JSON.parse(wasm.build_structure(json, request, molecules ?? [])) as Project,
    siteReport: (json, phase, before) => wasm.site_report(json, phase, before) as SiteReport,
    profileWidths: (json, points) => wasm.profile_widths(json, points) as [number, number][],
    trajectory: (job: TrajJob, on: (p: Progress) => void) =>
      traj.call(job, (r) => "stage" in r && on({ stage: r.stage, replicate: r.replicate, done: r.done, total: r.total })),
    molRead: (text, format) => wasm.mol_read(text, format) as MolFile,
    molWrite: (structure, format, title) => wasm.mol_write(structure, format, title),
    molEdit: (structure, edit) => wasm.mol_edit(structure, edit) as { structure: MolStructure; added: number[] },
    molEnergy: (structure, forceField) => wasm.mol_energy(structure, forceField),
    molMeasure: (structure, atoms) => wasm.mol_measure(structure, new Uint32Array(atoms)),
    molFromGuest: (molecule) => wasm.mol_from_guest(molecule) as MolStructure,
    molToGuest: (structure, name, title) => wasm.mol_to_guest(structure, name, title) as Molecule,
    molFromSmiles: (smiles) => mols.call<OptimizeResult>({ kind: "smiles", smiles } satisfies Omit<Extract<MolMessage, { kind: "smiles" }>, "id">).done,
    molOptimize: (structure, options, on) =>
      mols.call({ kind: "optimize", structure, options } satisfies Omit<Extract<MolMessage, { kind: "optimize" }>, "id">, (r) => "event" in r && "total" in r.event && on(r.event as OptimizeEvent)),
  };
}
