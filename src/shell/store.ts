import { create } from 'zustand';
import type { Credences, FactorId, StateId, SubCredences, SubfactorId, ValueDimensionId, ValueVector } from '@model/types';
import { dataset } from '@model/dataset';
import { presets } from '@model/presets';
import type { Pins } from '@engine/scenarios';
import { withMarginal } from '@engine/actions';
import { baselineWorld, buildWorld, childFactorIds, solveTilt, statedWorld, type Tilts, type World } from '@engine/causal';
import { decodeBeliefs, sharedWorld } from '@shell/urlBeliefs';

/**
 * The three states every belief-input surface (URL, preset dropdown, sliders, the
 * "Beliefs" panel) agrees on and reflects consistently, though each shows it
 * differently:
 *   - 'browsing': nothing has been specified yet — the preset carousel is auto-
 *     cycling and live-driving credences/weights so the headline and sliders track
 *     whichever entity is currently spotlighted, but the URL and dropdown stay
 *     neutral since no real choice has been made.
 *   - 'preset':   a specific entity was deliberately chosen (dropdown, clicking the
 *     carousel's spotlighted card, or a `#preset=<id>` link).
 *   - 'custom':   the credences were hand-edited away from any preset, or arrived
 *     via a `#beliefs=<encoded>` link.
 * Any deliberate action (a pick, a slider edit, Reset) ends 'browsing' for good;
 * Reset returns to 'browsing' rather than a silent, unlabeled baseline.
 */
export type BeliefMode = 'browsing' | 'preset' | 'custom';

export function beliefMode(s: Pick<BeliefState, 'browsing' | 'activePresetId'>): BeliefMode {
  if (s.browsing) return 'browsing';
  return s.activePresetId !== null ? 'preset' : 'custom';
}

export interface BeliefState {
  /** Every factor's marginal: roots as set, computed factors as the model gives
   *  them (with any base-rate override applied). */
  credences: Credences;
  /** Beliefs over the alignment deep-dive subfactors. */
  subCredences: SubCredences;
  /** Base-rate overrides on computed factors, keyed by factor. */
  tilts: Tilts;
  /** The resolved causal-model world for the beliefs above. */
  world: World;
  weights: ValueVector;
  evaluatorId: string;
  pins: Pins;
  /** Which preset the current credences came from, or null once edited. */
  activePresetId: string | null;
  /** True while nothing has been specified yet and the preset carousel owns the
   *  credences (see BeliefMode). Any deliberate action clears it for good. */
  browsing: boolean;

  setCredence: (factor: FactorId, state: StateId, value: number) => void;
  setSubCredence: (subfactor: SubfactorId, state: StateId, value: number) => void;
  /** Drop a computed factor's override, returning it to what the model computes. */
  clearOverride: (factor: FactorId) => void;
  setWeight: (dim: ValueDimensionId, value: number) => void;
  setEvaluator: (id: string) => void;
  setPin: (factor: FactorId, state: StateId | null) => void;
  /** Deliberately choose a preset: ends 'browsing', writes `#preset=<id>`. */
  applyPreset: (id: string) => void;
  /** The carousel's live-drive while 'browsing': applies a preset's credences
   *  without writing the URL or leaving 'browsing' — a look, not a choice. */
  previewPreset: (id: string) => void;
  /** Re-enter 'browsing' from wherever the carousel currently is — used by its
   *  Resume control. Unlike `reset`, this leaves credences/weights untouched
   *  (the next carousel tick overwrites them within moments regardless). */
  resumeBrowsing: () => void;
  reset: () => void;
}

/** Read a `#beliefs=<base64url>` custom belief set from the URL (SSR-safe). */
function readUrlBeliefs() {
  if (typeof window === 'undefined') return null;
  const encoded = window.location.hash.match(/beliefs=([A-Za-z0-9_-]+)/)?.[1];
  return encoded ? decodeBeliefs(encoded) : null;
}

/** Clear the shared-beliefs hash param once the beliefs no longer match it. */
function clearUrlBeliefs(): void {
  if (typeof window !== 'undefined' && window.location.hash.includes('beliefs=')) {
    setHashParam('beliefs', null);
  }
}

/** Read a `#preset=<id>` from the URL (SSR-safe); only returns known preset ids. */
function readUrlPresetId(): string | null {
  if (typeof window === 'undefined') return null;
  const id = window.location.hash.match(/preset=([A-Za-z0-9_-]+)/)?.[1];
  return id && presets.some((p) => p.id === id) ? id : null;
}

/**
 * Set (or clear) one `#`-hash param, preserving the others — the hash is shared
 * with e.g. the active `tab`, so we must not clobber the whole thing. SSR-safe.
 */
export function setHashParam(key: string, value: string | null): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  const params = new URLSearchParams(url.hash.replace(/^#/, ''));
  if (value) params.set(key, value);
  else params.delete(key);
  url.hash = params.toString();
  window.history.replaceState(null, '', url.toString());
}

/** Reflect the active preset in the URL so a chosen figure is shareable (SSR-safe). */
function writeUrlPresetId(id: string | null): void {
  setHashParam('preset', id);
}

const CHILDREN = childFactorIds(dataset);

type Resolved = Pick<BeliefState, 'credences' | 'subCredences' | 'tilts' | 'world'>;

const fromWorld = (world: World): Resolved => ({
  credences: world.credences,
  subCredences: world.subCredences,
  tilts: world.tilts,
  world,
});

const resolve = (credences: Credences, subCredences: SubCredences, tilts: Tilts): Resolved =>
  fromWorld(buildWorld(dataset, credences, subCredences, tilts));

/** A preset's beliefs: its stated computed factors become base-rate overrides. */
function presetState(id: string) {
  const preset = presets.find((p) => p.id === id)!;
  return {
    ...fromWorld(statedWorld(dataset, preset.credences, preset.subCredences)),
    weights: preset.weights ? { ...preset.weights } : { ...dataset.defaultWeights },
  };
}

function baselineState() {
  return {
    ...fromWorld(baselineWorld(dataset)),
    weights: { ...dataset.defaultWeights },
    evaluatorId: 'cached',
    pins: {} as Pins,
    activePresetId: null as string | null,
    browsing: true,
  };
}

/** Initial state honors a shared `#beliefs=` (custom set) or `#preset=<id>` URL. */
function initialState() {
  const state = baselineState();
  const shared = readUrlBeliefs();
  if (shared) {
    return { ...state, ...fromWorld(sharedWorld(shared)), weights: shared.weights, activePresetId: null, browsing: false };
  }
  const urlId = readUrlPresetId();
  if (!urlId) return state;
  return { ...state, ...presetState(urlId), activePresetId: urlId, browsing: false };
}

export const useBeliefs = create<BeliefState>((set) => ({
  ...initialState(),

  // Manual credence/weight edits mean the beliefs no longer match a preset, and end
  // 'browsing' for good — a hand-edit is a deliberate action, not ambient scrolling.
  setCredence: (factor, state, value) =>
    set((s) => {
      if (s.activePresetId) writeUrlPresetId(null);
      clearUrlBeliefs();
      const target = withMarginal(s.credences[factor], state, value);
      // A root takes the value as its prior and the computed factors follow. A
      // computed factor keeps its rule and has its base rate shifted to that level.
      const resolved = CHILDREN.has(factor)
        ? resolve(s.credences, s.subCredences, {
            ...s.tilts,
            [factor]: solveTilt(dataset, s.credences, s.subCredences, s.tilts, factor, target),
          })
        : resolve({ ...s.credences, [factor]: target }, s.subCredences, s.tilts);
      return { activePresetId: null, browsing: false, ...resolved };
    }),

  setWeight: (dim, value) =>
    set((s) => {
      if (s.activePresetId) writeUrlPresetId(null);
      clearUrlBeliefs();
      return { activePresetId: null, browsing: false, weights: { ...s.weights, [dim]: Math.max(0, value) } };
    }),

  setSubCredence: (subfactor, state, value) =>
    set((s) => {
      if (s.activePresetId) writeUrlPresetId(null);
      clearUrlBeliefs();
      const subCredences = { ...s.subCredences, [subfactor]: withMarginal(s.subCredences[subfactor], state, value) };
      return { activePresetId: null, browsing: false, ...resolve(s.credences, subCredences, s.tilts) };
    }),

  clearOverride: (factor) =>
    set((s) => {
      if (!s.tilts[factor]) return {};
      if (s.activePresetId) writeUrlPresetId(null);
      clearUrlBeliefs();
      const tilts = { ...s.tilts };
      delete tilts[factor];
      return { activePresetId: null, browsing: false, ...resolve(s.credences, s.subCredences, tilts) };
    }),

  setEvaluator: (id) => set({ evaluatorId: id }),

  setPin: (factor, state) =>
    set((s) => {
      const pins = { ...s.pins };
      if (state === null) delete pins[factor];
      else pins[factor] = state;
      return { pins };
    }),

  applyPreset: (id) => {
    if (!presets.some((p) => p.id === id)) return;
    clearUrlBeliefs();
    writeUrlPresetId(id);
    set({ activePresetId: id, browsing: false, ...presetState(id) });
  },

  previewPreset: (id) => {
    if (!presets.some((p) => p.id === id)) return;
    set({ activePresetId: id, ...presetState(id) });
  },

  resumeBrowsing: () => {
    writeUrlPresetId(null);
    clearUrlBeliefs();
    set({ browsing: true });
  },

  reset: () => {
    writeUrlPresetId(null);
    clearUrlBeliefs();
    set(baselineState());
  },
}));
