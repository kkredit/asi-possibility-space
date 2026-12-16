/**
 * Shared helpers for the doc-mining scripts (mine-findings, research-roi,
 * action-conditions, power-probe). Every number comes from the causal model the
 * app runs (`dataset.causal`) and the cached (hand-reasoned) value surface, read
 * the way the app reads them: beliefs are a resolved `World`, a slider move is
 * a revision of that world, and actions are interventions (`actionJoint`).
 */
import { writeFileSync } from 'node:fs';
import {
  actionJoint,
  analyze,
  applyAction,
  applySubDeltas,
  baselineWorld,
  buildWorld,
  cachedEvaluator,
  childFactorIds,
  jointMarginals,
  rankActions,
  reviseJoint,
  shiftJoint,
  solveTilt,
  withMarginal,
} from '@engine/index';
import type { Analysis, Joint, MakeJoint, Pins, World } from '@engine/index';
import { dataset } from '@model/dataset';
import type { Action, Scenario, StateId, ValueVector } from '@model/types';

/** The default belief state: baseline roots and sub-beliefs, every computed factor from its rule. */
export const world0 = baselineWorld(dataset);
/** Every factor's baseline marginal (computed factors included). */
export const base = world0.credences;
export const W = dataset.defaultWeights;
export const ev = cachedEvaluator;

// ── formatters ──────────────────────────────────────────────────────────────
/** Signed, 3-decimal EV-delta formatter (unicode minus). */
export const sev = (x: number): string => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(3)}`;
export const pct = (x: number, digits = 0): string => `${(x * 100).toFixed(digits)}%`;

// ── label lookups ───────────────────────────────────────────────────────────
export const actionLabel = (id: string): string => dataset.actions.find((a) => a.id === id)?.label ?? id;
export const factorLabel = (fid: string): string => dataset.factors.find((f) => f.id === fid)?.label ?? fid;
export const stateLabel = (fid: string, sid: string): string =>
  dataset.factors.find((f) => f.id === fid)?.states.find((s) => s.id === sid)?.label ?? sid;
const subLabel = (sid: string): string => dataset.subfactors?.find((s) => s.id === sid)?.label ?? sid;
const subStateLabel = (sid: string, st: string): string =>
  dataset.subfactors?.find((s) => s.id === sid)?.states.find((x) => x.id === st)?.label ?? st;

/** What an action pushes on: factor deltas and sub-belief deltas alike. */
export function actionTargets(a: Action): string {
  return [
    ...a.deltas.map((d) => `${factorLabel(d.factor)} → ${stateLabel(d.factor, d.towardState)}`),
    ...(a.subDeltas ?? []).map((d) => `${subLabel(d.subfactor)} → ${subStateLabel(d.subfactor, d.towardState)}`),
  ].join(', ');
}

// ── worlds ──────────────────────────────────────────────────────────────────
const CHILDREN = childFactorIds(dataset);

/** The app's joint factory for a world: revisions with its base-rate overrides held fixed. */
export function makeJointFor(world: World): MakeJoint {
  return (c, s) => reviseJoint(dataset, world, c, s);
}

/**
 * Move one slider, as the app does: a root takes the new prior and the computed
 * factors follow; a computed factor keeps its rule and has its base rate shifted.
 */
export function setBelief(world: World, factorId: string, stateId: StateId, p: number): World {
  const target = withMarginal(world.credences[factorId], stateId, p);
  if (CHILDREN.has(factorId)) {
    const tilt = solveTilt(dataset, world.credences, world.subCredences, world.tilts, factorId, target);
    return buildWorld(dataset, world.credences, world.subCredences, { ...world.tilts, [factorId]: tilt });
  }
  return buildWorld(dataset, { ...world.credences, [factorId]: target }, world.subCredences, world.tilts);
}

/** The analysis the app shows for a world (pins condition; the result is renormalized). */
export function analyzeWorld(world: World, weights: ValueVector = W, pins: Pins = {}, joint: Joint = world.joint): Analysis {
  return analyze(dataset, world.credences, weights, ev, pins, joint);
}

/** Conditional-mean EV given `pins`, read from `joint` (default: the world's own). */
export function condMean(world: World, pins: Pins, weights: ValueVector = W, joint: Joint = world.joint): number {
  const a = analyzeWorld(world, weights, pins, joint);
  return a.totalProbability > 0 ? a.ev / a.totalProbability : 0;
}

/** The Actions tab ranking for a world. */
export function rankWorld(world: World, weights: ValueVector = W, pins: Pins = {}) {
  return rankActions(dataset, world.credences, weights, ev, pins, world.subCredences, world.joint, makeJointFor(world)).ranked;
}

/** The joint after taking `action` in `world` (an intervention; see `actionJoint`). */
export function jointAfter(world: World, action: Action): Joint {
  return actionJoint(dataset, world.joint, world.credences, action, world.subCredences, makeJointFor(world));
}

/**
 * The joint after taking several actions together: every sub-belief push flows
 * through the rules, then each factor push is applied as an intervention in turn.
 * For one action this is `jointAfter`.
 */
export function jointAfterAll(world: World, actions: Action[]): Joint {
  const subs = actions.reduce((s, a) => applySubDeltas(s, a), world.subCredences);
  let joint = subs === world.subCredences ? world.joint : reviseJoint(dataset, world, world.credences, subs);
  for (const a of actions) {
    if (a.deltas.length === 0) continue;
    const from = jointMarginals(dataset, joint);
    joint = shiftJoint(dataset, joint, from, applyAction(from, a));
  }
  return joint;
}

/** Each action's post-action joint at the baseline world, computed once. */
export const baselineActionJoints: Record<string, Joint> = Object.fromEntries(
  dataset.actions.map((a) => [a.id, jointAfter(world0, a)]),
);

/** concentrated − diffuse conditional-mean EV at baseline, under `weights` and an extra condition. */
export function powerGap(cond: Pins, weights: ValueVector): number {
  return (
    condMean(world0, { ...cond, powerConcentration: 'concentrated' }, weights) -
    condMean(world0, { ...cond, powerConcentration: 'diffuse' }, weights)
  );
}

/**
 * The objective-world distribution (the "conditions" space): for every joint
 * assignment of the objective factors, its probability under the baseline world
 * and the pins that select it.
 */
export function objectiveWorlds(): {
  worlds: string[];
  worldProb: Record<string, number>;
  worldPins: Record<string, Pins>;
} {
  const objIds = dataset.factors.filter((f) => f.kind === 'objective').map((f) => f.id);
  const scenarios = analyzeWorld(world0).scenarios;
  const wKey = (s: Scenario) => objIds.map((id) => s[id]).join('|');
  const worldProb: Record<string, number> = {};
  const worldPins: Record<string, Pins> = {};
  for (const sc of scenarios) {
    const k = wKey(sc.scenario);
    worldProb[k] = (worldProb[k] ?? 0) + sc.probability;
    if (!worldPins[k]) worldPins[k] = Object.fromEntries(objIds.map((id) => [id, sc.scenario[id]])) as Pins;
  }
  return { worlds: Object.keys(worldProb), worldProb, worldPins };
}

/**
 * Per objective world, each action's conditional-mean EV gain at baseline: the
 * post-action joint conditioned on the world, minus the baseline joint conditioned
 * on it. The same quantity the Actions tab's conditions view aggregates.
 */
export function objectiveWorldGains(): {
  worlds: string[];
  worldProb: Record<string, number>;
  worldPins: Record<string, Pins>;
  gain: Record<string, Record<string, number>>;
} {
  const ow = objectiveWorlds();
  const baseByWorld: Record<string, number> = {};
  for (const w of ow.worlds) baseByWorld[w] = condMean(world0, ow.worldPins[w]);
  const gain: Record<string, Record<string, number>> = {};
  for (const a of dataset.actions) {
    gain[a.id] = {};
    for (const w of ow.worlds) gain[a.id][w] = condMean(world0, ow.worldPins[w], W, baselineActionJoints[a.id]) - baseByWorld[w];
  }
  return { ...ow, gain };
}

// ── markdown accumulator ────────────────────────────────────────────────────
/** Line accumulator: `P()` appends, `save(path)` writes and logs. */
export function docLines(): { P: (s?: string) => void; save: (path: string) => void } {
  const lines: string[] = [];
  return {
    P: (s = '') => lines.push(s),
    save(path: string) {
      writeFileSync(path, lines.join('\n') + '\n', 'utf8');
      // eslint-disable-next-line no-console
      console.log(`\nWrote ${lines.length} lines to ${path}\n`);
    },
  };
}
