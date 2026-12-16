import { describe, expect, it } from 'vitest';
import { dataset } from '@model/dataset';
import { baselineWorld } from '@engine/causal';
import { decodeBeliefs, encodeBeliefs, sharedWorld, type SharedBeliefs } from '@shell/urlBeliefs';

const sample = (): SharedBeliefs => ({
  credences: structuredClone(baselineWorld(dataset).credences),
  subCredences: structuredClone(dataset.subBaseline!),
  weights: { survival: 0.4, agency: 0.15, suffering: 0.3, flourishing: 0.15 },
  overrides: ['controlDeployed'],
});

describe('shareable belief links', () => {
  it('round-trips every distribution within quantization (±0.001)', () => {
    const b = sample();
    // Make it a genuinely custom set, including 3-decimal extremes.
    b.credences.orthogonality = { holds: 0.998, fails: 0.002 };
    b.credences.takeoff = { fast: 0.07, medium: 0.61, slow: 0.32 };
    b.subCredences.corrigibility = { broadBasin: 0.61, narrow: 0.27, antiNatural: 0.12 };
    const out = decodeBeliefs(encodeBeliefs(b))!;
    expect(out).not.toBeNull();
    for (const fid of Object.keys(b.credences)) {
      for (const st of Object.keys(b.credences[fid])) {
        expect(out.credences[fid][st]).toBeCloseTo(b.credences[fid][st], 2.5);
        expect(Math.abs(out.credences[fid][st] - b.credences[fid][st])).toBeLessThanOrEqual(0.0011);
      }
      const sum = Object.values(out.credences[fid]).reduce((a, v) => a + v, 0);
      expect(sum).toBeCloseTo(1, 9);
    }
    for (const sid of Object.keys(b.subCredences)) {
      const sum = Object.values(out.subCredences[sid]).reduce((a, v) => a + v, 0);
      expect(sum).toBeCloseTo(1, 9);
      for (const st of Object.keys(b.subCredences[sid])) {
        expect(Math.abs(out.subCredences[sid][st] - b.subCredences[sid][st])).toBeLessThanOrEqual(0.0011);
      }
    }
    for (const dim of ['survival', 'agency', 'suffering', 'flourishing'] as const) {
      expect(Math.abs(out.weights[dim] - b.weights[dim])).toBeLessThanOrEqual(0.0011);
    }
    expect(out.overrides).toEqual(['controlDeployed']);
  });

  it('override flags round-trip for any set of factors', () => {
    for (const overrides of [[], ['tractability', 'alignmentInTime'], ['takeoverSeverity', 'orthogonality']]) {
      const out = decodeBeliefs(encodeBeliefs({ ...sample(), overrides }))!;
      expect([...out.overrides].sort()).toEqual([...overrides].sort());
    }
  });

  it('sharedWorld holds flagged overrides and recomputes the rest', () => {
    const b = sample();
    b.credences.controlDeployed = { yes: 0.12, no: 0.88 };
    b.credences.alignmentInTime = { yes: 0.01, no: 0.99 };
    const w = sharedWorld(decodeBeliefs(encodeBeliefs(b))!);
    expect(w.credences.controlDeployed.yes).toBeCloseTo(0.12, 3);
    expect(w.credences.alignmentInTime.yes).toBeCloseTo(baselineWorld(dataset).credences.alignmentInTime.yes, 6);
  });

  it('emits URL-safe output (no padding, no + or /)', () => {
    const encoded = encodeBeliefs(sample());
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(encoded.length).toBeLessThan(120); // stays comfortably shareable
  });

  it('rejects garbage, truncation, and schema-mismatched payloads', () => {
    const encoded = encodeBeliefs(sample());
    expect(decodeBeliefs('not!valid@base64')).toBeNull();
    expect(decodeBeliefs(encoded.slice(0, 10))).toBeNull(); // wrong length
    expect(decodeBeliefs('')).toBeNull();
    // Different version byte
    const bytes = encoded.replace(/^./, 'Z');
    expect(decodeBeliefs(bytes)).toBeNull();
  });
});
