import type { Credences, Dataset, FactorId, Scenario, StateId } from '@model/types';
import { couplingMultiplier, enumerateScenarios, scenarioKey, scenarioProbability } from '@engine/scenarios';
import { rakeJoint } from '@engine/softevidence';

/**
 * Interventions on a joint — the causal counterpart of pinning.
 *
 * Pinning a factor CONDITIONS on it: every correlated factor updates, causes and
 * effects alike. That is the right read for learning a fact ("suppose we found out
 * orthogonality fails"). It is the wrong read for acting: pushing a coordination
 * regime into place does not make takeoff slower or deception rarer, it only moves
 * what coordination causes. An intervention keeps the joint of the factor's
 * NON-DESCENDANTS exactly as it was and lets its DESCENDANTS respond through their
 * conditional distribution:
 *
 *     P_do(X=t)(s) = P(nonDescendants) · 1[x = t] · P(descendants | nonDescendants, X = t)
 *
 * Descendants come from the dataset's Bayes-net DAG; without a net every factor is
 * treated as a leaf (set it, keep the rest).
 */
export type Joint = (s: Scenario) => number;

/** A joint as a dense array aligned with `enumerateScenarios(dataset.factors)`. */
type Dense = Float64Array;

interface Layout {
  scenarios: Scenario[];
  /** Per factor: index distance between scenarios differing by one state of it. */
  stride: Record<FactorId, number>;
  /** Per factor: each scenario's state index. */
  stateIdx: Record<FactorId, Uint8Array>;
  stateIds: Record<FactorId, StateId[]>;
  descendants: Record<FactorId, Set<FactorId>>;
}

const layoutCache = new WeakMap<Dataset, Layout>();

function layoutFor(dataset: Dataset): Layout {
  const hit = layoutCache.get(dataset);
  if (hit) return hit;
  const scenarios = enumerateScenarios(dataset.factors);
  const n = scenarios.length;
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

  const children: Record<FactorId, FactorId[]> = {};
  for (const node of dataset.bayesNet?.nodes ?? []) {
    for (const p of node.parents) (children[p] ??= []).push(node.factor);
  }
  const descendants: Layout['descendants'] = {};
  for (const f of dataset.factors) {
    const seen = new Set<FactorId>();
    const stack = [...(children[f.id] ?? [])];
    while (stack.length) {
      const c = stack.pop()!;
      if (seen.has(c)) continue;
      seen.add(c);
      stack.push(...(children[c] ?? []));
    }
    descendants[f.id] = seen;
  }

  const layout = { scenarios, stride, stateIdx, stateIds, descendants };
  layoutCache.set(dataset, layout);
  return layout;
}

/** The factors a change to `factorId` propagates to (its DAG descendants). */
export function descendantsOf(dataset: Dataset, factorId: FactorId): Set<FactorId> {
  return layoutFor(dataset).descendants[factorId] ?? new Set();
}

function toDense(dataset: Dataset, joint: Joint): Dense {
  const { scenarios } = layoutFor(dataset);
  const p = new Float64Array(scenarios.length);
  let total = 0;
  for (let i = 0; i < p.length; i++) total += p[i] = joint(scenarios[i]);
  if (total > 0) for (let i = 0; i < p.length; i++) p[i] /= total;
  return p;
}

function fromDense(dataset: Dataset, p: Dense): Joint {
  const { scenarios } = layoutFor(dataset);
  const byKey = new Map<string, number>();
  for (let i = 0; i < p.length; i++) byKey.set(scenarioKey(scenarios[i]), p[i]);
  return (s) => byKey.get(scenarioKey(s)) ?? 0;
}

/**
 * The independence × couplings joint as an explicit P(scenario): the independent
 * product of the credences, tilted by the couplings, then raked so every factor's
 * marginal is exactly its credence. The couplings set how factors co-occur; they
 * never move a slider's own probability. Memoized per credences object (the
 * tornado and the sweeps ask for the same joint many times per render).
 */
const independenceCache = new WeakMap<Dataset, WeakMap<Credences, Joint>>();
export function independenceJoint(dataset: Dataset, credences: Credences): Joint {
  let perDataset = independenceCache.get(dataset);
  if (!perDataset) independenceCache.set(dataset, (perDataset = new WeakMap()));
  let joint = perDataset.get(credences);
  if (!joint) {
    const couplings = dataset.couplings ?? [];
    const tilted = (s: Scenario) => scenarioProbability(s, credences) * couplingMultiplier(s, couplings);
    const targets: Credences = {};
    for (const f of dataset.factors) if (credences[f.id]) targets[f.id] = credences[f.id];
    joint = couplings.length ? rakeJoint(dataset.factors, tilted, targets).probability : fromDense(dataset, toDense(dataset, tilted));
    perDataset.set(credences, joint);
  }
  return joint;
}

function doDense(dataset: Dataset, p: Dense, factorId: FactorId, stateId: StateId): Dense {
  const L = layoutFor(dataset);
  const n = p.length;
  const out = new Float64Array(n);
  const t = L.stateIds[factorId]?.indexOf(stateId) ?? -1;
  if (t < 0) return out;
  const xi = L.stateIdx[factorId];
  const k = L.stateIds[factorId].length;
  const stride = L.stride[factorId];

  // Code each scenario by its non-descendant states (the context the intervention
  // leaves untouched), excluding the intervened factor itself.
  const desc = L.descendants[factorId];
  const code = new Uint32Array(n);
  let contexts = 1;
  for (const f of dataset.factors) {
    if (f.id === factorId || desc.has(f.id)) continue;
    const idx = L.stateIdx[f.id];
    const size = L.stateIds[f.id].length;
    for (let i = 0; i < n; i++) code[i] = code[i] * size + idx[i];
    contexts *= size;
  }

  const contextMass = new Float64Array(contexts); // P(nonDescendants)
  const targetMass = new Float64Array(contexts); // P(nonDescendants, X = t)
  for (let i = 0; i < n; i++) {
    contextMass[code[i]] += p[i];
    if (xi[i] === t) targetMass[code[i]] += p[i];
  }

  for (let i = 0; i < n; i++) {
    if (xi[i] !== t) continue;
    const c = code[i];
    if (targetMass[c] > 0) {
      out[i] = (contextMass[c] * p[i]) / targetMass[c];
    } else {
      // The target state has no mass in this context, so the joint carries no
      // P(descendants | context, t). Keep the descendants' distribution as it is
      // across the factor's other states.
      let acc = 0;
      for (let x = 0; x < k; x++) acc += p[i + (x - t) * stride];
      out[i] = acc;
    }
  }
  return out;
}

/** do(factor = state): force the state, keep non-descendants, propagate to descendants. */
export function doJoint(dataset: Dataset, joint: Joint, factorId: FactorId, stateId: StateId): Joint {
  return fromDense(dataset, doDense(dataset, toDense(dataset, joint), factorId, stateId));
}

/**
 * Move one factor's marginal `from` → `to` as a PARTIAL intervention: the unique
 * mixture `(1 − λ)·P + λ·Σ e(x)·P_do(x)` with the smallest λ that produces the
 * shift. For the usual action shape (one state up by m, the others scaled down
 * proportionally) this is "with chance λ = m / (1 − p) the push succeeds and the
 * target state is forced". Linear in λ, so an action's gain is λ times the gap the
 * tornado shows for that factor.
 */
function shiftDense(
  dataset: Dataset,
  p: Dense,
  factorId: FactorId,
  from: Record<StateId, number>,
  to: Record<StateId, number>,
): Dense {
  const states = layoutFor(dataset).stateIds[factorId] ?? [];
  let lambda = 0;
  for (const s of states) {
    const f = from[s] ?? 0;
    if (f > 0) lambda = Math.max(lambda, 1 - (to[s] ?? 0) / f);
  }
  if (lambda < 1e-12) return p;
  const out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i++) out[i] = (1 - lambda) * p[i];
  for (const s of states) {
    const e = ((to[s] ?? 0) - (1 - lambda) * (from[s] ?? 0)) / lambda;
    if (e < 1e-12) continue;
    const forced = doDense(dataset, p, factorId, s);
    for (let i = 0; i < p.length; i++) out[i] += lambda * e * forced[i];
  }
  return out;
}

/**
 * Carry a change of credences `from` → `to` into a joint as interventions, one per
 * factor whose distribution moved, causes before effects.
 */
export function shiftJoint(dataset: Dataset, joint: Joint, from: Credences, to: Credences): Joint {
  const L = layoutFor(dataset);
  const moved = dataset.factors
    .map((f) => f.id)
    .filter((fid) => L.stateIds[fid].some((s) => Math.abs((to[fid]?.[s] ?? 0) - (from[fid]?.[s] ?? 0)) > 1e-12))
    // An ancestor's descendant set strictly contains its descendants' sets.
    .sort((a, b) => L.descendants[b].size - L.descendants[a].size);
  if (moved.length === 0) return joint;
  let p = toDense(dataset, joint);
  for (const fid of moved) p = shiftDense(dataset, p, fid, from[fid], to[fid]);
  return fromDense(dataset, p);
}
