import type { Credences, FactorId, StateId, SubCredences, ValueVector } from '@model/types';
import { dataset } from '@model/dataset';
import { presets } from '@model/presets';
import {
  actionBeliefThreshold,
  actionConditions,
  actionContrastGrid,
  analyze,
  beliefThreshold,
  buildWorld,
  cachedEvaluator,
  doomMass,
  getEvaluator,
  rankActions,
  reviseJoint,
  sensitivity,
  statedWorld,
  subfactorSensitivity,
  type ActionMetric,
  type Decision,
  type MakeJoint,
  type Tilts,
  type World,
} from '@engine/index';
import type { Pins } from '@engine/scenarios';

/** A belief state as plain data, so it can cross to the worker. */
export interface Beliefs {
  credences: Credences;
  subCredences: SubCredences;
  tilts: Tilts;
  weights: ValueVector;
  evaluatorId: string;
  pins: Pins;
}

let lastWorld: { key: string; world: World } | null = null;

function context(b: Beliefs) {
  const key = JSON.stringify([b.credences, b.subCredences, b.tilts]);
  if (lastWorld?.key !== key) lastWorld = { key, world: buildWorld(dataset, b.credences, b.subCredences, b.tilts) };
  const world = lastWorld.world;
  const makeJoint: MakeJoint = (c, subs) => reviseJoint(dataset, world, c, subs);
  return { world, evaluator: getEvaluator(b.evaluatorId), makeJoint };
}

const SUB_PARENT: Record<string, string> = Object.fromEntries((dataset.subfactors ?? []).map((sf) => [sf.id, sf.parent]));

/**
 * The slow calculations behind the Actions and Factors tabs and the preset list.
 * Each takes and returns plain data: they run in a worker where one is available.
 */
export const jobs = {
  /** The ranking, plus the conditions and two-way map for one action (the
   *  top-ranked one unless `picked`). */
  actionsTab(b: Beliefs, picked: string | null, metric: ActionMetric) {
    const { world, evaluator, makeJoint } = context(b);
    const ranking = rankActions(dataset, b.credences, b.weights, evaluator, b.pins, b.subCredences, world.joint, makeJoint);
    const actionId = picked ?? ranking.ranked[0]?.action.id ?? dataset.actions[0].id;
    const action = dataset.actions.find((a) => a.id === actionId)!;
    const conditions = actionConditions(dataset, b.credences, b.weights, evaluator, action, b.pins, metric, b.subCredences, makeJoint);
    const [f1, f2] = conditions.cruxes.map((x) => x.factorId);
    const grid =
      f1 && f2
        ? actionContrastGrid(dataset, b.credences, b.weights, evaluator, action, f1, f2, b.pins, metric, b.subCredences, makeJoint)
        : null;
    return { ranking, actionId, conditions, grid };
  },

  actionSweep(b: Beliefs, actionId: string, factorId: FactorId, stateId: StateId, metric: ActionMetric) {
    const { evaluator, makeJoint } = context(b);
    const action = dataset.actions.find((a) => a.id === actionId)!;
    return actionBeliefThreshold(dataset, b.credences, b.weights, evaluator, action, factorId, stateId, b.pins, metric, b.subCredences, makeJoint);
  },

  /** Sensitivity rows by stake, each deep-dive belief under the factor it feeds. */
  tornado(b: Beliefs, measure: ValueVector) {
    const { world, evaluator, makeJoint } = context(b);
    const factorRows = sensitivity(dataset, b.credences, measure, evaluator, b.pins, world.joint);
    const subRows = subfactorSensitivity(dataset, b.credences, b.subCredences, measure, evaluator, b.pins, makeJoint);
    const byStake = (x: { stake: number }, y: { stake: number }) => y.stake - x.stake;
    return [...factorRows]
      .sort(byStake)
      .flatMap((row) => [row, ...subRows.filter((r) => SUB_PARENT[r.factorId] === row.factorId).sort(byStake)]);
  },

  factorSweep(b: Beliefs, decision: Decision, factorId: FactorId, stateId: StateId) {
    const { evaluator, makeJoint } = context(b);
    return beliefThreshold(dataset, b.credences, b.weights, evaluator, decision, factorId, stateId, b.pins, makeJoint);
  },

  /** A preset's EV and implied p(doom), resolved exactly as the store loads it. */
  presetStat(presetId: string, evaluatorId: string) {
    const p = presets.find((x) => x.id === presetId)!;
    const world = statedWorld(dataset, p.credences, p.subCredences);
    const run = (evaluator: ReturnType<typeof getEvaluator>) =>
      analyze(dataset, world.credences, p.weights ?? dataset.defaultWeights, evaluator, {}, world.joint);
    const evaluator = getEvaluator(evaluatorId);
    const a = run(evaluator);
    return { ev: a.ev, doom: doomMass((evaluator.id === cachedEvaluator.id ? a : run(cachedEvaluator)).scenarios) };
  },
};

export type Jobs = typeof jobs;
export type JobName = keyof Jobs;
export type JobResult<K extends JobName> = ReturnType<Jobs[K]>;

export function runJobSync<K extends JobName>(name: K, args: Parameters<Jobs[K]>): JobResult<K> {
  return (jobs[name] as (...a: unknown[]) => JobResult<K>)(...args);
}
