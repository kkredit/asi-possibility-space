import type { Credences, Dataset, Evaluator, FactorKind, Scenario, ValueVector } from '@model/types';
import { analyze } from '@engine/analyze';
import { worldFor } from '@engine/causal';
import { doJoint } from '@engine/intervene';
import type { Pins } from '@engine/scenarios';

/** One state of a tornado row: the EV if the factor took it, and how likely it is now. */
export interface SensitivityState {
  stateId: string;
  label: string;
  /** Current probability of this state. */
  p: number;
  /** EV with the factor set to this state. */
  ev: number;
}

export interface SensitivityRow {
  factorId: string;
  label: string;
  kind: FactorKind;
  states: SensitivityState[];
  /** EV at the current beliefs (the point every row departs from). */
  evNow: number;
  /** EV at the factor's worst / best state. */
  evLow: number;
  evHigh: number;
  bestStateId: string;
  worstStateId: string;
  /** evHigh - evLow: the full range across states, however unlikely the extremes. */
  swing: number;
  /**
   * What is actually at stake at the current beliefs, and the ranking key:
   *  - objective: the expected size of the EV revision on learning the answer,
   *    Σ p(state)·|EV(state) − EV now|. A wide range you are already 95% sure
   *    about is worth little.
   *  - influenceable / contingent: the gain still available by steering it to its
   *    best state, evHigh − EV now.
   */
  stake: number;
}

/** Assemble a row from its per-state EVs (shared by the factor and subfactor tornados). */
export function sensitivityRow(
  factorId: string,
  label: string,
  kind: FactorKind,
  states: SensitivityState[],
  evNow: number,
): SensitivityRow {
  const best = states.reduce((a, b) => (b.ev > a.ev ? b : a));
  const worst = states.reduce((a, b) => (b.ev < a.ev ? b : a));
  const stake =
    kind === 'objective'
      ? states.reduce((acc, st) => acc + st.p * Math.abs(st.ev - evNow), 0)
      : Math.max(0, best.ev - evNow);
  return {
    factorId,
    label,
    kind,
    states,
    evNow,
    evLow: worst.ev,
    evHigh: best.ev,
    bestStateId: best.stateId,
    worstStateId: worst.stateId,
    swing: best.ev - worst.ev,
    stake,
  };
}

/**
 * Tornado sensitivity: for each factor, the EV range across its states, the other
 * factors' beliefs held as they are. What "set the factor to this state" means
 * depends on kind, because the two kinds answer different questions:
 *  - objective     -> LEARN it: condition on the state, so everything correlated
 *                     with the fact updates. The swing is what finding out is worth
 *                     (value of information).
 *  - influenceable / contingent -> MOVE it: intervene (see {@link doJoint}), so only
 *                     what the factor causes responds. The swing is what steering
 *                     it buys (where to act / situational awareness), on the same
 *                     footing as the action ranking.
 */
export function sensitivity(
  dataset: Dataset,
  credences: Credences,
  weights: ValueVector,
  evaluator: Evaluator,
  pins: Pins = {},
  /** The joint to read. Defaults to the world whose marginals are `credences`. */
  jointProbability?: (s: Scenario) => number,
): SensitivityRow[] {
  const base = jointProbability ?? worldFor(dataset, credences).joint;
  const now = analyze(dataset, credences, weights, evaluator, pins, base);
  const rows: SensitivityRow[] = [];

  for (const factor of dataset.factors) {
    if (pins[factor.id]) continue; // pinned factors have no swing
    const states = factor.states.map((state) => ({
      stateId: state.id,
      label: state.label,
      p: now.scenarios.reduce((acc, sc) => acc + (sc.scenario[factor.id] === state.id ? sc.probability : 0), 0),
      ev:
        factor.kind === 'objective'
          ? analyze(dataset, credences, weights, evaluator, { ...pins, [factor.id]: state.id }, base).ev
          : analyze(dataset, credences, weights, evaluator, pins, doJoint(dataset, base, factor.id, state.id)).ev,
    }));
    rows.push(sensitivityRow(factor.id, factor.label, factor.kind, states, now.ev));
  }

  return rows.sort((a, b) => b.stake - a.stake);
}
