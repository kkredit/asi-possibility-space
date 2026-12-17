import type { Credences, Dataset, FactorId, StateId } from '@model/types';
import { scenarioIndex, scenarioLayout } from '@engine/layout';
import { causalParents, type Joint } from '@engine/causal';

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
 * Descendants come from the causal model's graph; without one every factor is
 * treated as a leaf (set it, keep the rest).
 */

/** A joint as a dense array aligned with `enumerateScenarios(dataset.factors)`. */
type Dense = Float64Array;

const descendantCache = new WeakMap<Dataset, Record<FactorId, Set<FactorId>>>();

function descendantSets(dataset: Dataset): Record<FactorId, Set<FactorId>> {
  const hit = descendantCache.get(dataset);
  if (hit) return hit;
  const children: Record<FactorId, FactorId[]> = {};
  const parents = causalParents(dataset);
  for (const child of Object.keys(parents)) for (const p of parents[child]) (children[p] ??= []).push(child);
  const descendants: Record<FactorId, Set<FactorId>> = {};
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
  descendantCache.set(dataset, descendants);
  return descendants;
}

function layoutFor(dataset: Dataset) {
  return { ...scenarioLayout(dataset), descendants: descendantSets(dataset) };
}

/** The factors a change to `factorId` propagates to (its DAG descendants). */
export function descendantsOf(dataset: Dataset, factorId: FactorId): Set<FactorId> {
  return layoutFor(dataset).descendants[factorId] ?? new Set();
}

function toDense(dataset: Dataset, joint: Joint): Dense {
  const { scenarios } = scenarioLayout(dataset);
  const given = joint.dense?.();
  const p = given ? Float64Array.from(given) : new Float64Array(scenarios.length);
  if (!given) for (let i = 0; i < p.length; i++) p[i] = joint(scenarios[i]);
  let total = 0;
  for (let i = 0; i < p.length; i++) total += p[i];
  if (total > 0) for (let i = 0; i < p.length; i++) p[i] /= total;
  return p;
}

function fromDense(dataset: Dataset, p: Dense): Joint {
  const L = scenarioLayout(dataset);
  const joint: Joint = (s) => p[scenarioIndex(L, s)];
  joint.dense = () => p;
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
