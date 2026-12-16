import { describe, expect, it } from 'vitest';
import { dataset } from '@model/dataset';
import type { Credences, FactorId, Scenario } from '@model/types';
import {
  actionJoint,
  buildWorld,
  cachedEvaluator,
  causalJoint,
  descendantsOf,
  doJoint,
  enumerateScenarios,
  rankActions,
  reviseJoint,
  sensitivity,
  shiftJoint,
  statedWorld,
  type Joint,
} from '@engine/index';

const scenarios = enumerateScenarios(dataset.factors);
const subs = dataset.subBaseline!;
const world = statedWorld(dataset, {});
const cr = world.credences;
const base: Joint = world.joint;
/** A world with a base-rate override, to check interventions respect tilts too. */
const tilted = statedWorld(dataset, { controlDeployed: { yes: 0.2, no: 0.8 } });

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
  it('reads the causal model’s graph', () => {
    expect([...descendantsOf(dataset, 'coordination')].sort()).toEqual(
      ['alignmentInTime', 'controlDeployed', 'powerConcentration'].sort(),
    );
    expect([...descendantsOf(dataset, 'tractability')].sort()).toEqual(['alignmentInTime', 'controlDeployed']);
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
    for (const j of [base, tilted.joint]) {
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
    const forced = doJoint(dataset, base, 'alignmentInTime', 'yes');
    expectSameDist(marginal(forced, rest), marginal(base, rest));
  });

  it('matches the truncated factorization: the same model with that root set', () => {
    for (const w of [world, tilted]) {
      const forced = doJoint(dataset, w.joint, 'coordination', 'regime');
      const truncated = causalJoint(dataset, { ...w.credences, coordination: { regime: 1, none: 0 } }, subs, w.tilts);
      for (const sc of scenarios) expect(forced(sc)).toBeCloseTo(truncated(sc), 12);
    }
  });

  it('differs from conditioning: forcing a child does not revise its causes', () => {
    const forced = doJoint(dataset, base, 'alignmentInTime', 'yes');
    expectSameDist(marginal(forced, ['deception']), marginal(base, ['deception']));
    const given = (s: Scenario) => (s.alignmentInTime === 'yes' ? base(s) : 0);
    const pDeceptiveGiven = marginal(given, ['deception']).deceptive / total(given);
    expect(pDeceptiveGiven).toBeLessThan(marginal(base, ['deception']).deceptive - 0.02);
  });

  it('keeps total mass when the target state starts at zero credence', () => {
    const j = buildWorld(dataset, { ...cr, coordination: { regime: 0, none: 1 } }, subs).joint;
    const forced = doJoint(dataset, j, 'coordination', 'regime');
    expect(total(forced)).toBeCloseTo(1, 10);
    expect(marginal(forced, ['coordination']).regime).toBeCloseTo(1, 10);
  });
});

describe('shiftJoint', () => {
  it('lands the target marginal exactly when the joint carries the `from` marginal', () => {
    const to: Credences = { ...cr, controlDeployed: { yes: 0.65, no: 0.35 } };
    const m = marginal(shiftJoint(dataset, base, cr, to), ['controlDeployed']);
    expect(m.yes).toBeCloseTo(0.65, 10);
    expect(m.no).toBeCloseTo(0.35, 10);
  });

  it('handles a general three-state shift', () => {
    const to: Credences = { ...cr, takeoff: { fast: 0.1, medium: 0.5, slow: 0.4 } };
    const m = marginal(shiftJoint(dataset, base, cr, to), ['takeoff']);
    expect(m.fast).toBeCloseTo(0.1, 10);
    expect(m.medium).toBeCloseTo(0.5, 10);
    expect(m.slow).toBeCloseTo(0.4, 10);
  });

  it('is the identity when nothing moved', () => {
    expect(shiftJoint(dataset, base, cr, cr)).toBe(base);
  });
});

describe('actions as interventions', () => {
  const makeJoint = (c: Credences, sc = subs) => reviseJoint(dataset, world, c, sc);

  it('never move the objective factors', () => {
    for (const a of dataset.actions) {
      expectSameDist(marginal(actionJoint(dataset, base, cr, a, subs, makeJoint), objectiveIds), marginal(base, objectiveIds));
    }
  });

  it('a coordination regime raises the odds of alignment and control', () => {
    const after = actionJoint(dataset, base, cr, action('computeGovernance'), subs, makeJoint);
    expect(marginal(after, ['alignmentInTime']).yes).toBeGreaterThan(cr.alignmentInTime.yes + 0.002);
    expect(marginal(after, ['controlDeployed']).yes).toBeGreaterThan(cr.controlDeployed.yes + 0.002);
  });

  it('a single-factor action gains λ times the tornado gap for that factor', () => {
    const w = dataset.defaultWeights;
    const { ranked, baselineEv } = rankActions(dataset, cr, w, cachedEvaluator, {}, subs, base, makeJoint);
    const control = ranked.find((r) => r.action.id === 'standardizeControl')!;
    const row = sensitivity(dataset, cr, w, cachedEvaluator, {}, base).find((r) => r.factorId === 'controlDeployed')!;
    const evForcedYes = row.bestStateId === 'yes' ? row.evHigh : row.evLow;
    const lambda = action('standardizeControl').deltas[0].magnitude;
    expect(control.evGain).toBeCloseTo(lambda * (evForcedYes - baselineEv), 10);
  });

  it('a research bet moves its area and reaches alignment only through the rule', () => {
    const fund = action('fundInterp');
    const after = actionJoint(dataset, base, cr, fund, subs, makeJoint);
    expect(marginal(after, ['alignmentInTime']).yes).toBeGreaterThan(cr.alignmentInTime.yes + 0.005);
    const untouched = dataset.factors.map((f) => f.id).filter((id) => id !== 'alignmentInTime');
    expectSameDist(marginal(after, untouched), marginal(base, untouched));
  });

  it('holds a base-rate override fixed: the overridden factor still responds', () => {
    const lowAlign = statedWorld(dataset, { alignmentInTime: { yes: 0.2, no: 0.8 } });
    const mj = (c: Credences, sc = subs) => reviseJoint(dataset, lowAlign, c, sc);
    const after = actionJoint(dataset, lowAlign.joint, lowAlign.credences, action('fundInterp'), subs, mj);
    const yes = marginal(after, ['alignmentInTime']).yes;
    expect(yes).toBeGreaterThan(0.2 + 0.002);
    expect(yes).toBeLessThan(0.3);
  });
});
