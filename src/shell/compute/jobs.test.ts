import { describe, expect, it } from 'vitest';
import { dataset } from '@model/dataset';
import { presets } from '@model/presets';
import { analyze, baselineWorld, cachedEvaluator, rankActions, reviseJoint, statedWorld } from '@engine/index';
import { jobs, type Beliefs } from '@shell/compute/jobs';

const world = baselineWorld(dataset);
const beliefs: Beliefs = {
  credences: world.credences,
  subCredences: world.subCredences,
  tilts: world.tilts,
  weights: dataset.defaultWeights,
  evaluatorId: cachedEvaluator.id,
  pins: {},
};
// What the worker receives: a structured clone, not the store's own objects.
const sent = structuredClone(beliefs);

describe('compute jobs', () => {
  it('return data that can cross the worker boundary', () => {
    const results = [
      jobs.actionsTab(sent, null, 'gain'),
      jobs.actionSweep(sent, dataset.actions[0].id, 'orthogonality', 'holds', 'margin'),
      jobs.tornado(sent, dataset.defaultWeights),
      jobs.factorSweep(sent, { factor: 'powerConcentration', toward: 'diffuse', baseline: 'concentrated' }, 'orthogonality', 'holds'),
      jobs.presetStat(presets[0].id, cachedEvaluator.id),
    ];
    for (const r of results) expect(structuredClone(r)).toEqual(r);
  });

  it('rank actions as the engine does for the same beliefs', () => {
    const direct = rankActions(dataset, world.credences, dataset.defaultWeights, cachedEvaluator, {}, world.subCredences, world.joint, (c, s) =>
      reviseJoint(dataset, world, c, s),
    );
    const { ranking, actionId } = jobs.actionsTab(sent, null, 'gain');
    expect(ranking.ranked.map((r) => [r.action.id, r.evGain])).toEqual(direct.ranked.map((r) => [r.action.id, r.evGain]));
    expect(actionId).toBe(direct.ranked[0].action.id);
    expect(jobs.actionsTab(sent, dataset.actions[2].id, 'gain').actionId).toBe(dataset.actions[2].id);
  });

  it('places each deep-dive belief under the factor it feeds', () => {
    const rows = jobs.tornado(sent, dataset.defaultWeights).map((r) => r.factorId);
    const parentOf = Object.fromEntries((dataset.subfactors ?? []).map((sf) => [sf.id, sf.parent]));
    rows.forEach((id, i) => {
      if (!parentOf[id]) return;
      const above = rows.slice(0, i).reverse().find((x) => !parentOf[x]);
      expect(above).toBe(parentOf[id]);
    });
  });

  it('give a preset the EV the store shows once it is loaded', () => {
    const p = presets[0];
    const w = statedWorld(dataset, p.credences, p.subCredences);
    const a = analyze(dataset, w.credences, p.weights ?? dataset.defaultWeights, cachedEvaluator, {}, w.joint);
    expect(jobs.presetStat(p.id, cachedEvaluator.id).ev).toBeCloseTo(a.ev, 12);
  });
});
