import type { Credences, Dataset, Evaluator, FactorKind, Scenario, ValueVector } from '@model/types';
import { analyze } from '@engine/analyze';
import { doJoint, independenceJoint } from '@engine/intervene';
import type { Pins } from '@engine/scenarios';

export interface SensitivityRow {
  factorId: string;
  label: string;
  kind: FactorKind;
  /** EV when this factor is pinned to its best/worst state, others left as-is. */
  evLow: number;
  evHigh: number;
  bestStateId: string;
  worstStateId: string;
  /** evHigh - evLow: how much EV swings across this factor's states. */
  swing: number;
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
  /** The joint to read (e.g. the Bayes-net joint). Defaults to independence × couplings. */
  jointProbability?: (s: Scenario) => number,
): SensitivityRow[] {
  const base = jointProbability ?? independenceJoint(dataset, credences);
  const rows: SensitivityRow[] = [];

  for (const factor of dataset.factors) {
    if (pins[factor.id]) continue; // pinned factors have no swing

    let evLow = Infinity;
    let evHigh = -Infinity;
    let bestStateId = factor.states[0].id;
    let worstStateId = factor.states[0].id;

    for (const state of factor.states) {
      const ev =
        factor.kind === 'objective'
          ? analyze(dataset, credences, weights, evaluator, { ...pins, [factor.id]: state.id }, base).ev
          : analyze(dataset, credences, weights, evaluator, pins, doJoint(dataset, base, factor.id, state.id)).ev;
      if (ev > evHigh) {
        evHigh = ev;
        bestStateId = state.id;
      }
      if (ev < evLow) {
        evLow = ev;
        worstStateId = state.id;
      }
    }

    rows.push({
      factorId: factor.id,
      label: factor.label,
      kind: factor.kind,
      evLow,
      evHigh,
      bestStateId,
      worstStateId,
      swing: evHigh - evLow,
    });
  }

  return rows.sort((a, b) => b.swing - a.swing);
}
