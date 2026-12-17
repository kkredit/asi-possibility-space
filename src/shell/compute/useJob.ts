import { useEffect, useId, useMemo, useState } from 'react';
import { runJobSync, type JobName, type JobResult, type Jobs } from '@shell/compute/jobs';
import type { JobRequest, JobResponse } from '@shell/compute/worker';

type Waiting = { request: JobRequest; done: (result: unknown) => void };

let worker: Worker | null = null;
// Without a worker (server render, tests, or a worker that failed to load) jobs run inline.
let inline = typeof Worker === 'undefined';
const waiting = new Map<string, Waiting>();

function runInline(w: Waiting) {
  w.done(runJobSync(w.request.name, w.request.args));
}

function post(request: JobRequest, done: (result: unknown) => void) {
  const entry = { request, done };
  if (inline) return runInline(entry);
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<JobResponse>) => {
      const w = waiting.get(e.data.slot);
      if (!w || w.request.key !== e.data.key) return;
      waiting.delete(e.data.slot);
      if ('error' in e.data) console.error(e.data.error);
      else w.done(e.data.result);
    };
    worker.onerror = () => {
      inline = true;
      const stranded = [...waiting.values()];
      waiting.clear();
      stranded.forEach(runInline);
    };
  }
  waiting.set(request.slot, entry);
  worker.postMessage(request);
}

/** Run a job off the main thread. A later request in the same slot supersedes it. */
export function runJob<K extends JobName>(name: K, args: Parameters<Jobs[K]>, slot: string, priority = 0): Promise<JobResult<K>> {
  return new Promise((resolve) =>
    post({ slot, key: JSON.stringify(args), name, args, priority }, (r) => resolve(r as JobResult<K>)),
  );
}

interface Options {
  /** Wait until the arguments have been still this long (for the costliest jobs). */
  settleMs?: number;
  priority?: number;
}

/**
 * The result of a job for the given arguments. While a newer result is on its way
 * the previous one is returned with `pending` set; `args` of null asks for nothing.
 */
export function useJob<K extends JobName>(
  name: K,
  args: Parameters<Jobs[K]> | null,
  { settleMs = 0, priority = 0 }: Options = {},
): { data: JobResult<K> | null; pending: boolean } {
  const slot = useId();
  const key = args ? JSON.stringify(args) : null;
  const immediate = useMemo(() => (inline && args ? runJobSync(name, args) : null), [name, key]);
  const [got, setGot] = useState<{ key: string; data: JobResult<K> } | null>(null);

  useEffect(() => {
    if (inline || !key || !args) return;
    let live = true;
    const timer = setTimeout(
      () => post({ slot, key, name, args, priority }, (data) => live && setGot({ key, data: data as JobResult<K> })),
      settleMs,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [slot, name, key, settleMs, priority]);

  if (immediate) return { data: immediate, pending: false };
  return { data: key ? (got?.data ?? null) : null, pending: key !== null && got?.key !== key };
}
