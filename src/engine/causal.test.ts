import { describe, expect, it } from 'vitest';
import { dataset } from '@model/dataset';
import { enumerateScenarios } from '@engine/scenarios';
import {
  baselineWorld,
  buildWorld,
  causalJoint,
  impliedSubCredences,
  causalParents,
  childFactorIds,
  jointMarginals,
  reviseJoint,
  solveTilt,
  statedWorld,
  worldFor,
} from '@engine/causal';

const subs = dataset.subBaseline!;
const world = statedWorld(dataset, {});
const cr = world.credences;
const CHILDREN = ['tractability', 'alignmentInTime', 'controlDeployed', 'powerConcentration'];
const ROOTS = dataset.factors.map((f) => f.id).filter((id) => !CHILDREN.includes(id));
const total = (joint: (s: Record<string, string>) => number) =>
  enumerateScenarios(dataset.factors).reduce((a, s) => a + joint(s), 0);

describe('causal model', () => {
  it('every factor is a root or a computed child, and the graph is acyclic by rule order', () => {
    expect([...childFactorIds(dataset)].sort()).toEqual([...CHILDREN].sort());
    const parents = causalParents(dataset);
    const order = dataset.causal.rules.map((r) => r.factor);
    for (const child of order) {
      for (const p of parents[child]) {
        if (CHILDREN.includes(p)) expect(order.indexOf(p)).toBeLessThan(order.indexOf(child));
      }
    }
    for (const root of ROOTS) expect(parents[root]).toEqual([]);
  });

  it('is a probability distribution whose roots carry their credences', () => {
    expect(total(world.joint)).toBeCloseTo(1, 10);
    const m = jointMarginals(dataset, world.joint);
    for (const f of ROOTS) for (const st of Object.keys(cr[f])) expect(m[f][st]).toBeCloseTo(dataset.baselineCredences[f][st], 10);
    for (const f of CHILDREN) for (const st of Object.keys(cr[f])) expect(m[f][st]).toBeCloseTo(cr[f][st], 10);
  });

  it('children respond to their causes', () => {
    const at = (takeoff: Record<string, number>) => buildWorld(dataset, { ...cr, takeoff }, subs).credences;
    const slow = at({ fast: 0, medium: 0, slow: 1 });
    const fast = at({ fast: 1, medium: 0, slow: 0 });
    expect(slow.alignmentInTime.yes).toBeGreaterThan(fast.alignmentInTime.yes + 0.1);
    expect(slow.controlDeployed.yes).toBeGreaterThan(fast.controlDeployed.yes + 0.1);
    expect(fast.powerConcentration.concentrated).toBeGreaterThan(slow.powerConcentration.concentrated + 0.1);
    expect(slow.tractability.easy).toBeCloseTo(fast.tractability.easy, 10);
  });

  it('sub-beliefs reach alignment both through difficulty and through the research gates', () => {
    const opaque = buildWorld(dataset, cr, { ...subs, interpLegibility: { legible: 0, partially: 0, opaque: 1 } }).credences;
    const legible = buildWorld(dataset, cr, { ...subs, interpLegibility: { legible: 1, partially: 0, opaque: 0 } }).credences;
    expect(legible.tractability.easy).toBeGreaterThan(opaque.tractability.easy);
    expect(legible.alignmentInTime.yes).toBeGreaterThan(opaque.alignmentInTime.yes);
  });
});

describe('base-rate overrides', () => {
  it('a binary override hits its target and leaves roots and unrelated children alone', () => {
    const tilt = solveTilt(dataset, cr, subs, {}, 'alignmentInTime', { yes: 0.3, no: 0.7 });
    const after = buildWorld(dataset, cr, subs, { alignmentInTime: tilt }).credences;
    expect(after.alignmentInTime.yes).toBeCloseTo(0.3, 6);
    for (const f of [...ROOTS, 'tractability', 'controlDeployed', 'powerConcentration'])
      for (const st of Object.keys(cr[f])) expect(after[f][st]).toBeCloseTo(cr[f][st], 10);
  });

  it('a three-state override hits its target and moves what the factor causes', () => {
    const target = { easy: 0.05, hard: 0.25, nearImpossible: 0.7 };
    const tilt = solveTilt(dataset, cr, subs, {}, 'tractability', target);
    const after = buildWorld(dataset, cr, subs, { tractability: tilt }).credences;
    for (const st of Object.keys(target)) expect(after.tractability[st]).toBeCloseTo(target[st as keyof typeof target], 6);
    expect(after.alignmentInTime.yes).toBeLessThan(cr.alignmentInTime.yes - 0.1);
  });

  it('keeps the rule’s structure: an overridden child still responds to its causes', () => {
    const tilts = { controlDeployed: solveTilt(dataset, cr, subs, {}, 'controlDeployed', { yes: 0.2, no: 0.8 }) };
    const slow = buildWorld(dataset, { ...cr, takeoff: { fast: 0, medium: 0, slow: 1 } }, subs, tilts).credences;
    const fast = buildWorld(dataset, { ...cr, takeoff: { fast: 1, medium: 0, slow: 0 } }, subs, tilts).credences;
    expect(slow.controlDeployed.yes).toBeGreaterThan(fast.controlDeployed.yes + 0.05);
  });

  it('reaches extreme levels', () => {
    const tilt = solveTilt(dataset, cr, subs, {}, 'controlDeployed', { yes: 0.001, no: 0.999 });
    expect(buildWorld(dataset, cr, subs, { controlDeployed: tilt }).credences.controlDeployed.yes).toBeCloseTo(0.001, 6);
  });
});

describe('worldFor / statedWorld / reviseJoint', () => {
  it('worldFor reproduces every stated marginal', () => {
    const stated: Record<string, Record<string, number>> = {
      ...cr,
      tractability: { easy: 0.1, hard: 0.4, nearImpossible: 0.5 },
      alignmentInTime: { yes: 0.25, no: 0.75 },
      controlDeployed: { yes: 0.3, no: 0.7 },
      powerConcentration: { concentrated: 0.85, diffuse: 0.15 },
    };
    const w = worldFor(dataset, stated, subs);
    for (const f of dataset.factors) for (const st of f.states) expect(w.credences[f.id][st.id]).toBeCloseTo(stated[f.id][st.id], 6);
    expect(Object.keys(w.tilts).sort()).toEqual([...CHILDREN].sort());
    expect(total(w.joint)).toBeCloseTo(1, 10);
  });

  it('worldFor adds no tilt where the stated level is what the model computes', () => {
    expect(Object.keys(worldFor(dataset, { ...cr }, subs).tilts)).toEqual([]);
  });

  it('statedWorld leaves unstated children to the model and overrides stated ones', () => {
    expect(Object.keys(world.tilts)).toEqual([]);
    const w = statedWorld(dataset, { controlDeployed: { yes: 0.1, no: 0.9 } });
    expect(Object.keys(w.tilts)).toEqual(['controlDeployed']);
    expect(w.credences.controlDeployed.yes).toBeCloseTo(0.1, 6);
    expect(w.credences.alignmentInTime.yes).toBeCloseTo(cr.alignmentInTime.yes, 10);
  });

  it('reviseJoint: a changed root flows to the children; a changed child is re-tilted to that level', () => {
    const fast = { ...cr, takeoff: { fast: 1, medium: 0, slow: 0 } };
    const viaRoot = jointMarginals(dataset, reviseJoint(dataset, world, fast));
    expect(viaRoot.alignmentInTime.yes).toBeLessThan(cr.alignmentInTime.yes - 0.05);
    const retargeted = jointMarginals(dataset, reviseJoint(dataset, world, { ...cr, alignmentInTime: { yes: 0.9, no: 0.1 } }));
    expect(retargeted.alignmentInTime.yes).toBeCloseTo(0.9, 6);
    expect(reviseJoint(dataset, world, world.credences)).toBe(world.joint);
  });

  it('causalJoint with no tilts is the plain product of roots and rules', () => {
    const j = causalJoint(dataset, cr, subs);
    for (const s of enumerateScenarios(dataset.factors).slice(0, 200)) expect(j(s)).toBeCloseTo(world.joint(s), 14);
  });
});

describe('implied sub-beliefs', () => {
  it('are the stated ones without a tractability override', () => {
    const w = baselineWorld(dataset);
    expect(impliedSubCredences(dataset, w)).toEqual(w.subCredences);
  });

  it('shift toward the states that explain an overridden tractability, and reproduce it', () => {
    const base = baselineWorld(dataset);
    const target = { easy: 0.02, hard: 0.08, nearImpossible: 0.9 };
    const tilt = solveTilt(dataset, base.credences, base.subCredences, {}, 'tractability', target);
    const w = buildWorld(dataset, base.credences, base.subCredences, { tractability: tilt });
    const implied = impliedSubCredences(dataset, w);
    expect(implied.interpLegibility.opaque).toBeGreaterThan(base.subCredences.interpLegibility.opaque);
    for (const dist of Object.values(implied)) expect(Object.values(dist).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    expect(w.credences.tractability.nearImpossible).toBeCloseTo(0.9, 6);
    expect(implied.interpResearch).toEqual(base.subCredences.interpResearch);
  });
});
