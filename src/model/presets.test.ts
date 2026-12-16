import { describe, expect, it } from 'vitest';
import { dataset } from '@model/dataset';
import type { Credences } from '@model/types';
import type { KnownFactorId } from '@model/ids';
import { presets } from '@model/presets';
import { analyze, buildWorld, cachedEvaluator, disempowermentMass, doomMass, isReasoned, scenarioKey, statedWorld } from '@engine/index';
import { VALUE_DIMENSION_IDS } from '@engine/value';
import type { SubCredences } from '@model/types';

describe('belief presets', () => {
  it('have unique ids', () => {
    const ids = presets.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('cover every factor with valid states that sum to 1 (unstated fall back to baseline)', () => {
    for (const p of presets) {
      // What the app actually applies: the preset over the dataset baseline, so a
      // factor a preset doesn't state (e.g. coordination) inherits the baseline.
      const effective: Credences = { ...dataset.baselineCredences, ...p.credences };
      for (const factor of dataset.factors) {
        const dist = effective[factor.id];
        expect(dist, `${p.id} missing ${factor.id}`).toBeDefined();
        const stateIds = factor.states.map((s) => s.id);
        for (const sid of Object.keys(dist)) expect(stateIds).toContain(sid);
        const sum = Object.values(dist).reduce((a, b) => a + b, 0);
        expect(sum, `${p.id}/${factor.id} sums to ${sum}`).toBeCloseTo(1, 6);
      }
    }
  });

  it('have per-factor accuracy in [0,1] and non-negative weights on all dimensions', () => {
    for (const p of presets) {
      for (const [fid, view] of Object.entries(p.factors)) {
        expect(view!.accuracy, `${p.id}/${fid} accuracy`).toBeGreaterThanOrEqual(0);
        expect(view!.accuracy, `${p.id}/${fid} accuracy`).toBeLessThanOrEqual(1);
        const known =
          dataset.factors.some((f) => f.id === fid) ||
          (dataset.subfactors ?? []).some((sf) => sf.id === fid);
        expect(known, `${p.id} unknown factor ${fid}`).toBe(true);
      }
      if (p.weights) {
        for (const dim of VALUE_DIMENSION_IDS) {
          expect(p.weights[dim], `${p.id} weight ${dim}`).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it('reference every current factor, each with a note', () => {
    for (const p of presets) {
      for (const factor of dataset.factors) {
        const view = p.factors[factor.id as KnownFactorId];
        expect(view, `${p.id} missing factor view ${factor.id}`).toBeDefined();
        expect(view!.note.length, `${p.id}/${factor.id} empty note`).toBeGreaterThan(0);
      }
    }
  });

  it('cite https references; factor refs are valid 1-based indices', () => {
    for (const p of presets) {
      expect(p.references.length, `${p.id} has no references`).toBeGreaterThan(0);
      for (const ref of p.references) {
        expect(ref.url, `${p.id} reference "${ref.label}"`).toMatch(/^https:\/\//);
      }
      for (const [fid, view] of Object.entries(p.factors)) {
        for (const r of view!.refs ?? []) {
          expect(r, `${p.id}/${fid} ref ${r} out of range`).toBeGreaterThanOrEqual(1);
          expect(r, `${p.id}/${fid} ref ${r} out of range`).toBeLessThanOrEqual(p.references.length);
        }
      }
    }
  });
});

describe('preset reconciliation notes', () => {
  it('every preset explains how its numbers were derived and where discrepancies come from', () => {
    for (const p of presets) {
      expect(p.reconciliation, `${p.id} missing reconciliation`).toBeDefined();
      expect(p.reconciliation!.length, `${p.id} reconciliation too thin`).toBeGreaterThan(80);
    }
  });
});

describe('preset sub-credences (alignment deep dive)', () => {
  it('every subfactor distribution sums to 1 over that subfactor\'s states', () => {
    for (const p of presets) {
      for (const sf of dataset.subfactors ?? []) {
        const dist = (p.subCredences as SubCredences | undefined)?.[sf.id];
        expect(dist, `${p.id} missing subCredences.${sf.id}`).toBeDefined();
        const ids = sf.states.map((s) => s.id);
        for (const sid of Object.keys(dist!)) expect(ids).toContain(sid);
        const sum = Object.values(dist!).reduce((a, b) => a + b, 0);
        expect(sum, `${p.id}/${sf.id} sums to ${sum}`).toBeCloseTo(1, 6);
      }
    }
  });

  it('the model’s own read of the deep dive stays near the stated tractability and alignment', () => {
    // Presets load their stated computed factors as base-rate overrides, so these
    // gaps never reach the headline. They measure how far each override has to pull:
    // a large gap means the entity's sub-beliefs and stated top-level view disagree.
    // Meta states that orthogonality probably fails yet only 70% on alignment in time,
    // which the model reads as more optimistic than that.
    const alignTolerance: Record<string, number> = { meta: 0.18 };
    for (const p of presets) {
      const w = statedWorld(dataset, p.credences, p.subCredences);
      const computed = buildWorld(dataset, w.credences, w.subCredences).credences;
      const dy = Math.abs(computed.alignmentInTime.yes - p.credences.alignmentInTime!.yes);
      expect(dy, `${p.id} alignYes computed-vs-stated gap ${dy.toFixed(2)}`).toBeLessThanOrEqual(alignTolerance[p.id] ?? 0.12);
      const l1 = (['easy', 'hard', 'nearImpossible'] as const).reduce(
        (a, st) => a + Math.abs(computed.tractability[st] - p.credences.tractability![st]), 0);
      expect(l1, `${p.id} tractability L1 gap ${l1.toFixed(2)}`).toBeLessThanOrEqual(0.45);
    }
  });

  it('loads with every stated computed factor at its stated level', () => {
    for (const p of presets) {
      const w = statedWorld(dataset, p.credences, p.subCredences);
      for (const f of dataset.factors) {
        const stated = p.credences[f.id as KnownFactorId] as Record<string, number> | undefined;
        if (!stated) continue;
        for (const st of f.states) expect(w.credences[f.id][st.id], `${p.id} ${f.id}`).toBeCloseTo(stated[st.id], 5);
      }
    }
  });
});

describe('preset doom calibration (stated vs model-implied)', () => {
  // Guard bands around each entity's clearly-stated numbers (extinction and/or
  // takeover-total = extinction + alive-but-disempowered), as reconciled in the
  // per-preset notes. Content edits that silently push an entity outside its
  // stated reading should fail here, not be discovered in the UI.
  const BANDS: Record<string, { ext?: [number, number]; total?: [number, number] }> = {
    yampolskiy: { ext: [0.95, 1] },
    yudkowsky: { ext: [0.9, 1] },
    kokotajlo: { total: [0.6, 0.8] },
    lifland: { ext: [0.15, 0.35], total: [0.45, 0.7] },
    bengio: { ext: [0.12, 0.32] },
    christiano: { ext: [0.08, 0.26], total: [0.3, 0.55] },
    acx: { ext: [0.1, 0.3] },
    hinton: { ext: [0.08, 0.28] },
    anthropic: { total: [0.15, 0.35] },
    xai: { ext: [0.08, 0.28] },
    lecun: { ext: [0, 0.05] },
    andreessen: { ext: [0, 0.05] },
    tegmark: { total: [0.6, 0.9] },
    hendrycks: { total: [0.6, 0.85] },
    ord: { total: [0.05, 0.25] },
    buterin: { ext: [0.04, 0.16] },
    greenblatt: { ext: [0.06, 0.2], total: [0.32, 0.58] },
  };

  it('every banded preset lands inside its stated reading', () => {
    for (const p of presets) {
      const band = BANDS[p.id];
      if (!band) continue;
      const w = statedWorld(dataset, p.credences, p.subCredences);
      const a = analyze(dataset, w.credences, p.weights ?? dataset.defaultWeights, cachedEvaluator, {}, w.joint);
      const ext = doomMass(a.scenarios);
      const total = ext + disempowermentMass(a.scenarios);
      if (band.ext) {
        expect(ext, `${p.id} extinction ${(ext * 100).toFixed(0)}%`).toBeGreaterThanOrEqual(band.ext[0]);
        expect(ext, `${p.id} extinction ${(ext * 100).toFixed(0)}%`).toBeLessThanOrEqual(band.ext[1]);
      }
      if (band.total) {
        expect(total, `${p.id} takeover-total ${(total * 100).toFixed(0)}%`).toBeGreaterThanOrEqual(band.total[0]);
        expect(total, `${p.id} takeover-total ${(total * 100).toFixed(0)}%`).toBeLessThanOrEqual(band.total[1]);
      }
    }
  });
});

describe('scenario threads (published futures)', () => {
  const threads = dataset.scenarioThreads ?? [];

  it('exist and every one maps to ≥1 scenario', () => {
    expect(threads.length).toBeGreaterThan(0);
    for (const t of threads) expect(t.scenarios.length).toBeGreaterThanOrEqual(1);
  });

  it('every thread maps to a real, fully-specified, hand-reasoned cell', () => {
    const factorIds = dataset.factors.map((f) => f.id);
    for (const t of threads) {
      for (const sc of t.scenarios) {
        for (const f of dataset.factors) {
          const states = f.states.map((s) => s.id);
          expect(states, `${t.id} ${f.id}=${sc[f.id]}`).toContain(sc[f.id]);
        }
        expect(Object.keys(sc).sort()).toEqual([...factorIds].sort()); // fully specified
        expect(isReasoned(sc, dataset), `${t.id} maps to an un-authored cell`).toBe(true);
      }
    }
  });

  it('every thread entity resolves to a preset', () => {
    for (const t of threads) {
      expect(presets.some((p) => p.id === t.entityId), `${t.id} entity ${t.entityId}`).toBe(true);
    }
  });

  it('has a source url and non-trivial summary per thread', () => {
    for (const t of threads) {
      expect(t.url).toMatch(/^https:\/\//);
      expect(t.summary.length).toBeGreaterThan(30);
    }
  });

  it('the AIFP plans land where their p(great future) implies (good vs doom)', () => {
    const aifp = presets.find((p) => p.id === 'aifp')!;
    const w = statedWorld(dataset, aifp.credences, aifp.subCredences);
    const a = analyze(dataset, w.credences, aifp.weights ?? dataset.defaultWeights, cachedEvaluator, {}, w.joint);
    const byKey = new Map(a.scenarios.map((s) => [scenarioKey(s.scenario), s]));
    const scalarOf = (id: string, i = 0) =>
      byKey.get(scenarioKey(threads.find((t) => t.id === id)!.scenarios[i]))!.scalar;
    // A (Verified Slowdown) and S (Shut It Down) are good; D (Race) is doom.
    expect(scalarOf('A')).toBeGreaterThan(0.3);
    expect(scalarOf('S')).toBeGreaterThan(0.3);
    expect(scalarOf('D')).toBeLessThan(-0.5);
    // B and C are coin-flips: first branch good, second catastrophic.
    expect(scalarOf('B', 0)).toBeGreaterThan(0.3);
    expect(scalarOf('B', 1)).toBeLessThan(-0.5);
    expect(scalarOf('C', 1)).toBeLessThan(-0.5);
    // AI 2027: Race ending is doom; Slowdown survives-and-prospers but with thinner
    // agency (concentrated aligned lock-in) than the distributed AI-2040 Plan A.
    expect(scalarOf('R')).toBeLessThan(-0.5);
    expect(scalarOf('SD')).toBeGreaterThan(0.3);
    const cellOf = (id: string) => byKey.get(scenarioKey(threads.find((t) => t.id === id)!.scenarios[0]))!.value;
    expect(cellOf('SD').agency).toBeLessThan(cellOf('A').agency);
  });
});
