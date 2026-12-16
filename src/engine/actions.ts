import type { Action, Credences, Dataset, Evaluator, StateId, SubCredences, ValueVector } from '@model/types';
import { analyze } from '@engine/analyze';
import { jointMarginals, revisable, worldFor, type Joint, type MakeJoint } from '@engine/causal';
import { shiftJoint } from '@engine/intervene';
import type { Pins } from '@engine/scenarios';

/**
 * Set one state's probability to `value` (clamped to [0, 1]), redistributing the
 * remaining mass across the other states in proportion to their prior weights.
 * The one marginal-shift rule shared by actions and belief-threshold sweeps.
 */
export function withMarginal(
  dist: Record<StateId, number>,
  state: StateId,
  value: number,
): Record<StateId, number> {
  const v = Math.max(0, Math.min(1, value));
  const others = Object.keys(dist).filter((s) => s !== state);
  const priorOthers = others.reduce((a, s) => a + dist[s], 0);
  const remaining = 1 - v;
  const out: Record<StateId, number> = { [state]: v };
  for (const s of others) out[s] = priorOthers > 0 ? remaining * (dist[s] / priorOthers) : remaining / others.length;
  return out;
}

/** A push of strength `magnitude` closes that share of the gap between the target
 *  state's probability and 1, so the same push yields less the nearer it is to done. */
function pushed(p: number, magnitude: number): number {
  return p + magnitude * (1 - p);
}

/**
 * Apply an action's deltas to a copy of the credences. Each delta moves the target
 * state's probability a share of the way to 1 (see `pushed`); the remaining mass is
 * redistributed across the other states in proportion to their prior weights.
 */
export function applyAction(credences: Credences, action: Action): Credences {
  const next: Credences = {};
  for (const fid of Object.keys(credences)) next[fid] = { ...credences[fid] };

  for (const delta of action.deltas) {
    const dist = next[delta.factor];
    if (!dist || dist[delta.towardState] === undefined) continue;
    next[delta.factor] = withMarginal(dist, delta.towardState, pushed(dist[delta.towardState], delta.magnitude));
  }
  return next;
}

// An action's shifted sub-beliefs, kept per source object so the compiled model for
// each is reused across renders.
const shiftedSubs = new WeakMap<SubCredences, WeakMap<Action, SubCredences>>();

/** The sub-beliefs after an action's sub-deltas (the same object when it has none). */
export function applySubDeltas(subCredences: SubCredences, action: Action): SubCredences {
  if (!action.subDeltas?.length) return subCredences;
  let per = shiftedSubs.get(subCredences);
  if (!per) shiftedSubs.set(subCredences, (per = new WeakMap()));
  let sub = per.get(action);
  if (!sub) {
    sub = { ...subCredences };
    for (const d of action.subDeltas) {
      const dist = sub[d.subfactor];
      if (!dist || dist[d.towardState] === undefined) continue;
      sub[d.subfactor] = withMarginal(dist, d.towardState, pushed(dist[d.towardState], d.magnitude));
    }
    per.set(action, sub);
  }
  return sub;
}

/**
 * The joint after taking an action. Sub-deltas move sub-beliefs, which are roots of
 * the causal model, so they flow through the rules with every base-rate override
 * held fixed. Factor deltas are applied as partial interventions on the result, so
 * their effect reaches what the factor causes and never its causes.
 */
export function actionJoint(
  dataset: Dataset,
  baseJoint: Joint,
  credences: Credences,
  action: Action,
  subCredences?: SubCredences,
  makeJoint?: MakeJoint,
): Joint {
  const subs = subCredences ?? dataset.subBaseline;
  const moved = subs ? applySubDeltas(subs, action) : undefined;
  const joint = moved && moved !== subs ? (makeJoint ?? revisable(dataset, credences, subs))(credences, moved) : baseJoint;
  if (action.deltas.length === 0) return joint;
  const from = jointMarginals(dataset, joint);
  return shiftJoint(dataset, joint, from, applyAction(from, action));
}

export interface RankedAction {
  action: Action;
  ev: number;
  evGain: number;
  evVector: ValueVector;
}

/**
 * Rank actions by the EV gain they produce vs. the baseline (no action), each
 * applied as an intervention on the baseline joint. Ranked by raw EV gain — no
 * cost term (see design doc §9.5).
 */
export function rankActions(
  dataset: Dataset,
  credences: Credences,
  weights: ValueVector,
  evaluator: Evaluator,
  pins: Pins = {},
  subCredences?: SubCredences,
  /** The baseline joint. Defaults to the world whose marginals are `credences`. */
  jointProbability?: Joint,
  makeJoint?: MakeJoint,
): { baselineEv: number; ranked: RankedAction[] } {
  const base = jointProbability ?? worldFor(dataset, credences, subCredences).joint;
  const baselineEv = analyze(dataset, credences, weights, evaluator, pins, base).ev;
  const ranked = dataset.actions
    .map((action) => {
      const joint = actionJoint(dataset, base, credences, action, subCredences, makeJoint);
      const result = analyze(dataset, credences, weights, evaluator, pins, joint);
      return { action, ev: result.ev, evGain: result.ev - baselineEv, evVector: result.evVector };
    })
    .sort((a, b) => b.evGain - a.evGain);
  return { baselineEv, ranked };
}
