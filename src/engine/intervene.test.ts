import { describe, expect, it } from 'vitest';
import { dataset } from '@model/dataset';
import type { Credences, FactorId, Scenario } from '@model/types';
import {
  actionJoint,
  bayesNetProbability,
  cachedEvaluator,
  deriveCredences,
  descendantsOf,
  doJoint,
  enumerateScenarios,
  independenceJoint,
  rankActions,
  reconcileJoint,
  sensitivity,
  shiftJoint,
  type Joint,
} from '@engine/index';

const net = dataset.bayesNet!;
const scenarios = enumerateScenarios(dataset.factors);
const cr = deriveCredences(dataset, dataset.baselineCredences, dataset.subBaseline!);
const raked: Joint = reconcileJoint(net, dataset.factors, cr, cr).probability;
/** The net as authored: roots from the credences, children from their CPTs. */
const pureNet = (c: Credences): Joint => (s) => bayesNetProbability(net, s, c);

const total = (j: Joint) => scenarios.reduce((a, s) => a + j(s), 0);
/** Joint marginal over a set of factors, keyed by their states. */
function marginal(j: Joint, ids: FactorId[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of scenarios) {
    const k = ids.map((id) => s[id]).join('|');
    out[k] = (out[k] ?? 0) + j(s);
  }
  return out;
}
function expectSameDist(a: Record<string, number>, b: Record<string, number>, digits = 10) {
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) expect(a[k] ?? 0).toBeCloseTo(b[k] ?? 0, digits);
}
const objectiveIds = dataset.factors.filter((f) => f.kind === 'objective').map((f) => f.id);
const action = (id: string) => dataset.actions.find((a) => a.id === id)!;

describe('descendantsOf', () => {
  it('reads the Bayes-net DAG', () => {
    expect([...descendantsOf(dataset, 'coordination')].sort()).toEqual(
      ['alignmentInTime', 'controlDeployed', 'powerConcentration'].sort(),
    );
    expect(descendantsOf(dataset, 'alignmentInTime').size).toBe(0);
  });

  it('no action target has an objective descendant', () => {
    for (const f of dataset.factors.filter((x) => x.kind !== 'objective')) {
      for (const d of descendantsOf(dataset, f.id)) expect(objectiveIds).not.toContain(d);
    }
  });
});

describe('doJoint', () => {
  it('forces the state, preserves total mass, and leaves non-descendants untouched', () => {
    for (const j of [raked, independenceJoint(dataset, cr)]) {
      const forced = doJoint(dataset, j, 'coordination', 'regime');
      expect(total(forced)).toBeCloseTo(1, 10);
      expect(marginal(forced, ['coordination']).regime).toBeCloseTo(1, 10);
      const nonDesc = dataset.factors
        .map((f) => f.id)
        .filter((id) => id !== 'coordination' && !descendantsOf(dataset, 'coordination').has(id));
      expectSameDist(marginal(forced, nonDesc), marginal(j, nonDesc));
    }
  });

  it('on a leaf factor, sets it and keeps the joint of everything else', () => {
    const rest = dataset.factors.map((f) => f.id).filter((id) => id !== 'alignmentInTime');
    const forced = doJoint(dataset, raked, 'alignmentInTime', 'yes');
    expectSameDist(marginal(forced, rest), marginal(raked, rest));
  });

  it('matches the truncated factorization on the authored net', () => {
    // do(coordination = regime) on a causal Bayes net is the same net with that
    // root's prior replaced by a point mass.
    const forced = doJoint(dataset, pureNet(cr), 'coordination', 'regime');
    const truncated = pureNet({ ...cr, coordination: { regime: 1, none: 0 } });
    for (const s of scenarios) expect(forced(s)).toBeCloseTo(truncated(s), 12);
  });

  it('differs from conditioning: forcing a child does not revise its causes', () => {
    const forced = doJoint(dataset, raked, 'alignmentInTime', 'yes');
    expectSameDist(marginal(forced, ['deception']), marginal(raked, ['deception']));
    const given = (s: Scenario) => (s.alignmentInTime === 'yes' ? raked(s) : 0);
    const pDeceptiveGiven = marginal(given, ['deception']).deceptive / total(given);
    expect(pDeceptiveGiven).toBeLessThan(marginal(raked, ['deception']).deceptive - 0.02);
  });

  it('keeps total mass when the target state starts at zero credence', () => {
    const zero: Credences = { ...cr, coordination: { regime: 0, none: 1 } };
    const j = reconcileJoint(net, dataset.factors, zero, zero).probability;
    const forced = doJoint(dataset, j, 'coordination', 'regime');
    expect(total(forced)).toBeCloseTo(1, 10);
    expect(marginal(forced, ['coordination']).regime).toBeCloseTo(1, 10);
  });
});

describe('independenceJoint', () => {
  it('carries exactly the slider marginals: couplings shape co-occurrence only', () => {
    const j = independenceJoint(dataset, cr);
    for (const f of dataset.factors) {
      const m = marginal(j, [f.id]);
      for (const st of f.states) expect(m[st.id]).toBeCloseTo(cr[f.id][st.id], 8);
    }
  });

  it('keeps the couplings’ associations', () => {
    const j = independenceJoint(dataset, cr);
    const m = marginal(j, ['takeoff', 'powerConcentration']);
    const concentratedGivenFast = m['fast|concentrated'] / (m['fast|concentrated'] + m['fast|diffuse']);
    expect(concentratedGivenFast).toBeGreaterThan(cr.powerConcentration.concentrated + 0.05);
  });
});

describe('shiftJoint', () => {
  it('lands the target marginal exactly when the joint carries the `from` marginal', () => {
    const to: Credences = { ...cr, controlDeployed: { yes: 0.65, no: 0.35 } };
    const m = marginal(shiftJoint(dataset, raked, cr, to), ['controlDeployed']);
    expect(m.yes).toBeCloseTo(0.65, 10);
    expect(m.no).toBeCloseTo(0.35, 10);
  });

  it('handles a general three-state shift', () => {
    const to: Credences = { ...cr, takeoff: { fast: 0.1, medium: 0.5, slow: 0.4 } };
    const m = marginal(shiftJoint(dataset, raked, cr, to), ['takeoff']);
    expect(m.fast).toBeCloseTo(0.1, 10);
    expect(m.medium).toBeCloseTo(0.5, 10);
    expect(m.slow).toBeCloseTo(0.4, 10);
  });

  it('is the identity when nothing moved', () => {
    expect(shiftJoint(dataset, raked, cr, cr)).toBe(raked);
  });
});

describe('actions as interventions', () => {
  const subs = dataset.subBaseline!;

  it('never move the objective factors', () => {
    for (const j of [raked, independenceJoint(dataset, cr)]) {
      for (const a of dataset.actions) {
        expectSameDist(marginal(actionJoint(dataset, j, cr, a, subs), objectiveIds), marginal(j, objectiveIds));
      }
    }
  });

  it('a coordination regime raises the odds of alignment and control under the net', () => {
    const after = actionJoint(dataset, raked, cr, action('computeGovernance'), subs);
    expect(marginal(after, ['alignmentInTime']).yes).toBeGreaterThan(cr.alignmentInTime.yes + 0.005);
    expect(marginal(after, ['controlDeployed']).yes).toBeGreaterThan(cr.controlDeployed.yes + 0.005);
  });

  it('a single-factor action gains λ times the tornado gap for that factor', () => {
    const w = dataset.defaultWeights;
    const { ranked, baselineEv } = rankActions(dataset, cr, w, cachedEvaluator, {}, subs, raked);
    const control = ranked.find((r) => r.action.id === 'standardizeControl')!;
    const row = sensitivity(dataset, cr, w, cachedEvaluator, {}, raked).find((r) => r.factorId === 'controlDeployed')!;
    const evForcedYes = row.bestStateId === 'yes' ? row.evHigh : row.evLow;
    const lambda = action('standardizeControl').deltas[0].magnitude;
    expect(control.evGain).toBeCloseTo(lambda * (evForcedYes - baselineEv), 10);
  });
});
