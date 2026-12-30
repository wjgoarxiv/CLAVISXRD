// SPDX-License-Identifier: Apache-2.0
// MD trajectories (.trr, .xtc, .gro) are indexed and reduced here, off the page thread. The files stay
// on disk: only the slice in work is in memory.
import init, {
  apply_md_uiso,
  md_average_f,
  md_pose,
  md_uiso,
  traj_frames,
  traj_index,
  type MdAverageF,
  type MdPoses,
  type MdUiso,
} from "../pkg/clavisxrd.js";

export type FrameRef = { start: number; end: number; atoms: number; step: number; time: number };
export type TrajIndex = { frames: FrameRef[]; without_coordinates: number; cut?: string };

/** One run: its trajectory, its topology (.gro or .tpr) and a .gro frame to align on, if not the topology's. */
export type Replicate = { trajectory: File; topology: File; align?: File };

export type TrajJob =
  | { kind: "index"; files: File[] }
  | { kind: "frames"; file: File; frames: FrameRef[] }
  | { kind: "uiso"; project: string; phase: number; options?: unknown; replicates: Replicate[] }
  | { kind: "average"; project?: string; phase: number; options?: unknown; replicates: Replicate[] }
  /** The typical pose of the guests of the phase's cage groups; `guests` names some of them. */
  | { kind: "pose"; project: string; phase: number; guests?: string[]; replicates: Replicate[] }
  | { kind: "apply"; project: string; table: unknown; options?: { mode: "hold" | "limit" | "start"; width?: { relative: number } } };
export type TrajMessage = (TrajJob & { id: number }) | { kind: "cancel"; id: number };

export type TrajReply =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string; cancelled: boolean }
  | { id: number; stage: "index" | "frames"; replicate: number; done: number; total: number };

/** Bytes of a file read at a time, and the most that is ever held. */
export const CHUNK = 8 << 20;
const MAX_BYTES = 64 << 20;
/** Milliseconds of work between two looks at the messages. */
const SLICE_MS = 50;

class Cancelled extends Error {}

async function read(file: File, start = 0, end = file.size): Promise<Uint8Array> {
  if (end - start > MAX_BYTES) throw new Error(`${file.name}: ${end - start} bytes at once; at most ${MAX_BYTES} are read`);
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

/** Handler of the messages of one worker; `init` must have run. */
export function serve(post: (reply: TrajReply) => void): (m: TrajMessage) => Promise<void> {
  const running = new Set<number>();
  const cancelled = new Set<number>();

  async function run(m: TrajJob & { id: number }): Promise<unknown> {
    const { id } = m;
    let last = performance.now();
    /** Let messages in now and then, and stop when one of them cancels this job. */
    const turn = async (stage: "index" | "frames", replicate: number, done: number, total: number) => {
      if (performance.now() - last >= SLICE_MS) {
        post({ id, stage, replicate, done, total });
        await new Promise((r) => setTimeout(r));
        last = performance.now();
      }
      if (cancelled.has(id)) throw new Cancelled("cancelled");
    };

    const index = async (file: File, replicate: number): Promise<TrajIndex> => {
      const ix = traj_index(file.name, file.size);
      try {
        for (let w = ix.want(); w; w = ix.want()) {
          ix.feed(await read(file, w[0], w[1]));
          const [done, total] = ix.progress();
          await turn("index", replicate, done, total);
        }
        return ix.finish() as TrajIndex;
      } finally {
        ix.free();
      }
    };

    /** Hand the bytes of every frame to `each`, in order. */
    const scan = async (file: File, frames: FrameRef[], replicate: number, each: (bytes: Uint8Array) => void) => {
      for (let i = 0; i < frames.length; ) {
        const start = frames[i].start;
        let n = i + 1;
        while (n < frames.length && frames[n].end - start <= CHUNK) n++;
        const bytes = await read(file, start, frames[n - 1].end);
        for (; i < n; i++) {
          each(bytes.subarray(frames[i].start - start, frames[i].end - start));
          await turn("frames", replicate, i + 1, frames.length);
        }
      }
    };

    const reduce = async (
      job: MdUiso | MdAverageF | MdPoses,
      replicates: Replicate[],
      finished: (cut: string | undefined) => void,
    ): Promise<unknown[]> => {
      const runs: unknown[] = [];
      for (const [k, r] of replicates.entries()) {
        const { frames, cut } = await index(r.trajectory, k);
        runs.push(job.replicate(r.topology.name, await read(r.topology), r.align && (await read(r.align))));
        await scan(r.trajectory, frames, k, (bytes) => job.push(r.trajectory.name, bytes));
        finished(cut && `${r.trajectory.name}: ${cut}`);
      }
      return runs;
    };

    switch (m.kind) {
      case "index": {
        const out: TrajIndex[] = [];
        for (const [k, f] of m.files.entries()) out.push(await index(f, k));
        return out;
      }
      case "frames": {
        const size = m.frames.reduce((n, f) => n + f.end - f.start, 0);
        if (size > MAX_BYTES) throw new Error(`${size} bytes of frames; at most ${MAX_BYTES} are decoded at once`);
        const out: unknown[] = [];
        await scan(m.file, m.frames, 0, (bytes) => out.push(...(traj_frames(m.file.name, bytes) as unknown[])));
        return out;
      }
      case "uiso": {
        const job = md_uiso(m.project, m.phase, m.options);
        const cuts: string[] = [];
        try {
          const replicates = await reduce(job, m.replicates, (cut) => {
            job.finish_replicate();
            if (cut) cuts.push(cut);
          });
          return { table: job.table(), replicates, cuts };
        } finally {
          job.free();
        }
      }
      case "average": {
        const job = md_average_f(m.project, m.phase, m.options);
        const cuts: string[] = [];
        try {
          const replicates = await reduce(job, m.replicates, (cut) => {
            if (cut) cuts.push(cut);
          });
          return { average: job.finish(), replicates, cuts };
        } finally {
          job.free();
        }
      }
      case "pose": {
        const job = md_pose(m.project, m.phase, m.guests);
        const cuts: string[] = [];
        try {
          const replicates = await reduce(job, m.replicates, (cut) => {
            if (cut) cuts.push(cut);
          });
          return { poses: job.finish(), replicates, cuts };
        } finally {
          job.free();
        }
      }
      case "apply":
        // The engine takes an optional third value (the mode; none holds, as before). A package built
        // before that types two values and one built after types three, so the call is typed loosely.
        return (apply_md_uiso as unknown as (project: string, table: unknown, options?: unknown) => unknown)(m.project, m.table, m.options);
    }
  }

  return async (m) => {
    if (m.kind === "cancel") {
      if (running.has(m.id)) cancelled.add(m.id);
      return;
    }
    running.add(m.id);
    try {
      post({ id: m.id, ok: true, value: await run(m) });
    } catch (err) {
      post({ id: m.id, ok: false, error: String((err as Error)?.message ?? err), cancelled: err instanceof Cancelled });
    } finally {
      running.delete(m.id);
      cancelled.delete(m.id);
    }
  };
}

if ("importScripts" in globalThis) {
  const ready = init();
  const handle = serve((reply) => (self as unknown as Worker).postMessage(reply));
  self.onmessage = async (e: MessageEvent<TrajMessage>) => {
    try {
      await ready;
    } catch (err) {
      (self as unknown as Worker).postMessage({ id: e.data.id, ok: false, error: String(err), cancelled: false });
      return;
    }
    await handle(e.data);
  };
}
