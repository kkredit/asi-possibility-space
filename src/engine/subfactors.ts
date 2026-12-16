import type { Credences, Dataset, Evaluator, SubCredences, ValueVector } from '@model/types';
import { analyze } from '@engine/analyze';
import { revisable, type MakeJoint } from '@engine/causal';
import type { Pins } from '@engine/scenarios';
import { sensitivityRow, type SensitivityRow } from '@engine/sensitivity';

// Point-mass copies of a sub-belief set, kept per source object so the compiled
// model for each is reused across renders.
const pinnedSubs = new WeakMap<SubCredences, Map<string, SubCredences>>();
function withSubPinned(dataset: Dataset, subCredences: SubCredences, subId: string, stateId: string): SubCredences {
  let per = pinnedSubs.get(subCredences);
  if (!per) pinnedSubs.set(subCredences, (per = new Map()));
  const key = `${subId}=${stateId}`;
  let out = per.get(key);
  if (!out) {
    const sf = dataset.subfactors!.find((x) => x.id === subId)!;
    out = { ...subCredences, [subId]: Object.fromEntries(sf.states.map((s) => [s.id, s.id === stateId ? 1 : 0])) };
    per.set(key, out);
  }
  return out;
}

/**
 * Tornado rows for the subfactors: set each sub-belief to each of its states and
 * record the EV range, the same read as the factor tornado. Sub-beliefs are roots
 * of the causal model, so learning one (objective) and moving one (a research
 * effort) are the same computation: the change flows through the rules to the
 * factors it causes, with every base-rate override held fixed.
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
  const joint = makeJoint ?? revisable(dataset, credences, subCredences);
  const evNow = analyze(dataset, credences, weights, evaluator, pins, joint(credences, subCredences)).ev;
  for (const sf of dataset.subfactors) {
    const states = sf.states.map((st) => ({
      stateId: st.id,
      label: st.label,
      p: subCredences[sf.id]?.[st.id] ?? 0,
      ev: analyze(dataset, credences, weights, evaluator, pins, joint(credences, withSubPinned(dataset, subCredences, sf.id, st.id))).ev,
    }));
    rows.push(sensitivityRow(sf.id, sf.label, sf.kind, states, evNow));
  }
  return rows.sort((a, b) => b.stake - a.stake);
}
