import { afterEach, describe, expect, it, vi } from 'vitest';
import { useBeliefs } from '@shell/store';
import { presets } from '@model/presets';
import { dataset } from '@model/dataset';
import { analyze, baselineWorld, cachedEvaluator, doomMass, enumerateScenarios, jointMarginals } from '@engine/index';
import { encodeBeliefs } from '@shell/urlBeliefs';

const s = () => useBeliefs.getState();
const preset = (id: string) => presets.find((p) => p.id === id)!;

afterEach(() => s().reset());

describe('belief store — the causal world', () => {
  it('starts at the baseline: roots as authored, every computed factor from the model', () => {
    expect(s().tilts).toEqual({});
    expect(s().credences).toEqual(baselineWorld(dataset).credences);
    const total = enumerateScenarios(dataset.factors).reduce((a, sc) => a + s().world.joint(sc), 0);
    expect(total).toBeCloseTo(1, 10);
  });

  it('credences are always the marginals of the joint', () => {
    s().applyPreset('kokotajlo');
    s().setCredence('takeoff', 'fast', 0.7);
    s().setSubCredence('interpResearch', 'mature', 0.6);
    const m = jointMarginals(dataset, s().world.joint);
    for (const f of dataset.factors) for (const st of f.states) expect(m[f.id][st.id]).toBeCloseTo(s().credences[f.id][st.id], 8);
  });

  it('moving a root moves the computed factors that depend on it', () => {
    const before = s().credences;
    s().setCredence('takeoff', 'fast', 0.9);
    expect(s().credences.takeoff.fast).toBeCloseTo(0.9, 10);
    expect(s().credences.alignmentInTime.yes).toBeLessThan(before.alignmentInTime.yes - 0.03);
    expect(s().credences.powerConcentration.concentrated).toBeGreaterThan(before.powerConcentration.concentrated + 0.1);
    expect(s().credences.tractability.easy).toBeCloseTo(before.tractability.easy, 10);
    expect(s().tilts).toEqual({});
  });

  it('moving a sub-belief moves its parents', () => {
    const before = s().credences;
    s().setSubCredence('corrigibility', 'antiNatural', 0.9);
    expect(s().credences.tractability.nearImpossible).toBeGreaterThan(before.tractability.nearImpossible + 0.1);
    expect(s().credences.alignmentInTime.yes).toBeLessThan(before.alignmentInTime.yes);
  });

  it('setting a computed factor overrides its base rate, and it still follows its causes', () => {
    s().setCredence('controlDeployed', 'yes', 0.2);
    expect(s().credences.controlDeployed.yes).toBeCloseTo(0.2, 6);
    expect(Object.keys(s().tilts)).toEqual(['controlDeployed']);
    s().setCredence('takeoff', 'slow', 0.9);
    expect(s().credences.controlDeployed.yes).toBeGreaterThan(0.2 + 0.02);
  });

  it('clearOverride returns the factor to what the model computes', () => {
    const computed = s().credences.controlDeployed.yes;
    s().setCredence('controlDeployed', 'yes', 0.9);
    s().clearOverride('controlDeployed');
    expect(s().tilts).toEqual({});
    expect(s().credences.controlDeployed.yes).toBeCloseTo(computed, 10);
  });

  it('a preset loads its stated computed factors as overrides', () => {
    s().applyPreset('yampolskiy');
    const stated = preset('yampolskiy').credences;
    for (const f of ['tractability', 'alignmentInTime', 'controlDeployed', 'powerConcentration'] as const) {
      for (const [st, v] of Object.entries(stated[f]!)) expect(s().credences[f][st]).toBeCloseTo(v, 5);
    }
    expect(s().credences.orthogonality).toEqual(stated.orthogonality);
    const a = analyze(dataset, s().credences, s().weights, cachedEvaluator, {}, s().world.joint);
    expect(doomMass(a.scenarios)).toBeGreaterThan(0.9);
  });

  it('a hand edit leaves preset mode; reset returns to the baseline', () => {
    s().applyPreset(presets[0].id);
    expect(s().activePresetId).toBe(presets[0].id);
    s().setCredence('takeoff', 'fast', 0.5);
    expect(s().activePresetId).toBeNull();
    s().reset();
    expect(s().credences).toEqual(baselineWorld(dataset).credences);
    expect(s().startedFrom).toBeNull();
  });

  it('viewing a preset keeps the user’s own beliefs to return to', () => {
    s().reset();
    s().setCredence('takeoff', 'fast', 0.5);
    const mine = s().credences;
    s().applyPreset('yampolskiy');
    s().applyPreset(presets[0].id);
    expect(s().credences).not.toEqual(mine);
    s().backToOwn();
    expect(s().activePresetId).toBeNull();
    expect(s().credences).toEqual(mine);
  });

  it('editing a preset makes it the user’s own, remembering where it started', () => {
    s().reset();
    s().applyPreset('yampolskiy');
    s().setCredence('takeoff', 'fast', 0.5);
    expect(s().activePresetId).toBeNull();
    expect(s().startedFrom).toBe('yampolskiy');
    expect(s().own).toBeNull();
  });

  it('initial state from a #preset= URL is that preset’s world, not the baseline', async () => {
    vi.resetModules();
    vi.stubGlobal('window', {
      location: { hash: '#preset=yampolskiy', href: 'https://example.test/#preset=yampolskiy' },
      history: { replaceState: () => {} },
    });
    try {
      const { useBeliefs: freshStore } = await import('@shell/store');
      const st = freshStore.getState();
      expect(st.activePresetId).toBe('yampolskiy');
      const m = jointMarginals(dataset, st.world.joint);
      expect(m.orthogonality.holds).toBeCloseTo(preset('yampolskiy').credences.orthogonality!.holds, 8);
      expect(m.orthogonality.holds).toBeGreaterThan(0.95);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('initial state from a #beliefs= URL restores a custom belief set and its overrides', async () => {
    s().setCredence('orthogonality', 'holds', 0.97);
    s().setCredence('controlDeployed', 'yes', 0.15);
    const computedAlign = s().credences.alignmentInTime.yes;
    const encoded = encodeBeliefs({
      credences: s().credences,
      subCredences: s().subCredences,
      weights: { survival: 0.5, agency: 0.1, suffering: 0.25, flourishing: 0.15 },
      overrides: Object.keys(s().tilts),
    });

    vi.resetModules();
    vi.stubGlobal('window', {
      location: { hash: `#beliefs=${encoded}`, href: `https://example.test/#beliefs=${encoded}` },
      history: { replaceState: () => {} },
    });
    try {
      const { useBeliefs: freshStore } = await import('@shell/store');
      const st = freshStore.getState();
      expect(st.activePresetId).toBeNull();
      expect(st.credences.orthogonality.holds).toBeCloseTo(0.97, 3);
      expect(st.weights.survival).toBeCloseTo(0.5, 3);
      expect(Object.keys(st.tilts)).toEqual(['controlDeployed']);
      expect(st.credences.controlDeployed.yes).toBeCloseTo(0.15, 3);
      // Not flagged as an override, so recomputed (to full precision) by the model.
      expect(st.credences.alignmentInTime.yes).toBeCloseTo(computedAlign, 3);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
