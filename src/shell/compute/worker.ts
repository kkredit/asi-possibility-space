import { runJobSync, type JobName, type Jobs } from '@shell/compute/jobs';

export interface JobRequest {
  /** Requests in the same slot supersede each other. */
  slot: string;
  key: string;
  name: JobName;
  args: Parameters<Jobs[JobName]>;
  /** Lower runs first. */
  priority: number;
}

export type JobResponse = { slot: string; key: string } & ({ result: unknown } | { error: string });

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<JobRequest>) => void) | null;
  postMessage(message: JobResponse): void;
};

const pending = new Map<string, JobRequest>();
let scheduled = false;

// One job per task, so requests that arrived meanwhile can replace queued ones.
function pump() {
  scheduled = false;
  let next: JobRequest | undefined;
  for (const r of pending.values()) if (!next || r.priority < next.priority) next = r;
  if (!next) return;
  pending.delete(next.slot);
  const { slot, key } = next;
  try {
    scope.postMessage({ slot, key, result: runJobSync(next.name, next.args) });
  } catch (e) {
    scope.postMessage({ slot, key, error: String(e) });
  }
  schedule();
}

function schedule() {
  if (scheduled || pending.size === 0) return;
  scheduled = true;
  setTimeout(pump, 0);
}

scope.onmessage = (e) => {
  pending.set(e.data.slot, e.data);
  schedule();
};
