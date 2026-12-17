import type { Dataset, FactorId, Scenario, StateId } from '@model/types';
import { enumerateScenarios } from '@engine/scenarios';

/** The full scenario space as flat arrays, aligned with `enumerateScenarios(dataset.factors)`. */
export interface Layout {
  scenarios: Scenario[];
  /** Each scenario object's position in `scenarios`. */
  indexOf: WeakMap<Scenario, number>;
  /** Per factor: index distance between scenarios differing by one state of it. */
  stride: Record<FactorId, number>;
  /** Per factor: each scenario's state index. */
  stateIdx: Record<FactorId, Uint8Array>;
  stateIds: Record<FactorId, StateId[]>;
}

const cache = new WeakMap<Dataset, Layout>();

export function scenarioLayout(dataset: Dataset): Layout {
  const hit = cache.get(dataset);
  if (hit) return hit;
  const scenarios = enumerateScenarios(dataset.factors);
  const n = scenarios.length;
  const indexOf = new WeakMap<Scenario, number>();
  scenarios.forEach((s, i) => indexOf.set(s, i));
  const stride: Layout['stride'] = {};
  const stateIdx: Layout['stateIdx'] = {};
  const stateIds: Layout['stateIds'] = {};
  // enumerateScenarios varies the LAST factor fastest.
  let s = n;
  for (const f of dataset.factors) {
    s /= f.states.length;
    stride[f.id] = s;
    stateIds[f.id] = f.states.map((st) => st.id);
    const pos = new Map(stateIds[f.id].map((sid, i) => [sid, i]));
    const idx = new Uint8Array(n);
    for (let i = 0; i < n; i++) idx[i] = pos.get(scenarios[i][f.id]) ?? 0;
    stateIdx[f.id] = idx;
  }
  const layout = { scenarios, indexOf, stride, stateIdx, stateIds };
  cache.set(dataset, layout);
  return layout;
}

/** The position of any scenario object, including those of a pinned enumeration. */
export function scenarioIndex(layout: Layout, s: Scenario): number {
  let i = layout.indexOf.get(s);
  if (i === undefined) {
    i = 0;
    for (const fid of Object.keys(layout.stride)) i += Math.max(0, layout.stateIds[fid].indexOf(s[fid])) * layout.stride[fid];
    layout.indexOf.set(s, i);
  }
  return i;
}
