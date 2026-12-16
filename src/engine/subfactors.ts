import type { Credences, Dataset, Evaluator, SubCredences, ValueVector } from '@model/types';
import { analyze } from '@engine/analyze';
import { deriveCredences } from '@engine/derive';
import { independenceJoint, shiftJoint } from '@engine/intervene';
import type { MakeJoint } from '@engine/conditions';
import type { Pins } from '@engine/scenarios';
import type { SensitivityRow } from '@engine/sensitivity';

/**
 * Tornado rows for the subfactors: pin each sub-state (point mass), re-derive the
 * parents, and record the EV range — the same read as the factor tornado, with the
 * same split by kind. An OBJECTIVE subfactor is something you learn, so the
 * re-derived parent marginals are taken as new beliefs (re-raked via `makeJoint`
 * under the Bayes-net model). An INFLUENCEABLE one is a research effort you move,
 * so the change it makes to the parents is applied as an intervention on the
 * current joint, matching how the research actions are scored.
 */
export function subfactorSensitivity(
  dataset: Dataset,
  credences: Credences,
  subCredences: SubCredences,
  weights: ValueVector,
  evaluator: Evaluator,
  pins: Pins = {},
  makeJoint?: MakeJoint,
): SensitivityRow[] {
  if (!dataset.subfactors?.length) return [];
  const rows: SensitivityRow[] = [];
  const base = makeJoint?.(credences) ?? independenceJoint(dataset, credences);
  for (const sf of dataset.subfactors) {
    let evLow = Infinity;
    let evHigh = -Infinity;
    let bestStateId = sf.states[0].id;
    let worstStateId = sf.states[0].id;
    for (const st of sf.states) {
      const pinned: SubCredences = {
        ...subCredences,
        [sf.id]: Object.fromEntries(sf.states.map((s) => [s.id, s.id === st.id ? 1 : 0])),
      };
      const derived = deriveCredences(dataset, credences, pinned);
      const joint =
        sf.kind === 'objective'
          ? makeJoint?.(derived) ?? independenceJoint(dataset, derived)
          : shiftJoint(dataset, base, credences, derived);
      const ev = analyze(dataset, derived, weights, evaluator, pins, joint).ev;
      if (ev > evHigh) {
        evHigh = ev;
        bestStateId = st.id;
      }
      if (ev < evLow) {
        evLow = ev;
        worstStateId = st.id;
      }
    }
    rows.push({
      factorId: sf.id,
      label: sf.label,
      kind: sf.kind,
      evLow,
      evHigh,
      bestStateId,
      worstStateId,
      swing: evHigh - evLow,
    });
  }
  return rows.sort((a, b) => b.swing - a.swing);
}
