import type {
  Credences,
  Dataset,
  Evaluator,
  Scenario,
  ValueVector,
} from '@model/types';
import { independenceJoint } from '@engine/intervene';
import { enumerateScenarios, type Pins } from '@engine/scenarios';
import { cachedEvaluator, isReasoned } from '@engine/evaluators';
import { scalarize, VALUE_DIMENSION_IDS, zeroVector } from '@engine/value';

export interface EvaluatedScenario {
  scenario: Scenario;
  probability: number;
  value: ValueVector;
  scalar: number;
  narrative: string;
  reasoned: boolean;
}

export interface Analysis {
  scenarios: EvaluatedScenario[];
  /** Probability-weighted mean value vector. */
  evVector: ValueVector;
  /** Scalar expected value in [-1, 1]. */
  ev: number;
  /** Total probability mass covered (≈1; <1 only if credences don't sum to 1). */
  totalProbability: number;
}

const ZERO: ValueVector = zeroVector();

export function analyze(
  dataset: Dataset,
  credences: Credences,
  weights: ValueVector,
  evaluator: Evaluator,
  pins: Pins = {},
  /** The joint P(scenario) to read, e.g. the Bayes-net joint. Sums to 1 over the
   *  full space. Defaults to the independence × couplings joint of `credences`. */
  jointProbability?: (s: Scenario) => number,
): Analysis {
  const joint = jointProbability ?? independenceJoint(dataset, credences);
  const scenarios = enumerateScenarios(dataset.factors, pins).map((scenario) => {
    const outcome = evaluator.evaluate(scenario, dataset) ?? { narrative: '', value: ZERO };
    return {
      scenario,
      probability: joint(scenario),
      value: outcome.value,
      scalar: scalarize(outcome.value, weights),
      narrative: outcome.narrative,
      reasoned: isReasoned(scenario, dataset),
    };
  });

  // Condition on the pins: renormalize so the pinned distribution sums to 1. Pins mean
  // "given this factor is in this state", so EV, p(doom) and the distribution read as
  // conditional means — not mass-weighted contributions. With no pins the mass is
  // already 1 and this is a no-op.
  const pinnedMass = scenarios.reduce((a, s) => a + s.probability, 0);
  const condNorm = pinnedMass > 0 ? 1 / pinnedMass : 0;
  for (const s of scenarios) s.probability *= condNorm;

  const evVector: ValueVector = { ...ZERO };
  let ev = 0;
  let totalProbability = 0;
  for (const s of scenarios) {
    totalProbability += s.probability;
    ev += s.probability * s.scalar;
    for (const id of VALUE_DIMENSION_IDS) evVector[id] += s.probability * s.value[id];
  }

  return { scenarios, evVector, ev, totalProbability };
}

/** Probability mass on extinction-level outcomes (survival < −0.5) — the modeled p(doom). The bands are defined on the hand-reasoned surface; pass scenarios evaluated with it. */
export function doomMass(scenarios: EvaluatedScenario[]): number {
  return scenarios.reduce((m, s) => m + (s.value.survival < -0.5 ? s.probability : 0), 0);
}

/**
 * Probability mass on ALIVE-BUT-DISEMPOWERED outcomes — humanity persists
 * (survival ≥ −0.5) but the future is out of our hands (agency < −0.6):
 * subjugated takeovers, hard lock-in, permanent curtailment. Carlsmith's
 * "unrecoverable disempowerment", minus the extinct worlds doomMass already
 * counts. The bands partition: doom / disempowered / the rest.
 */
export function disempowermentMass(scenarios: EvaluatedScenario[]): number {
  return scenarios.reduce(
    (m, s) => m + (s.value.survival >= -0.5 && s.value.agency < -0.6 ? s.probability : 0),
    0,
  );
}

/**
 * Probability mass on FLOURISHING outcomes — the good tail, mirror of p(doom):
 * humanity clearly persists (survival ≥ 0.5) and clearly realizes value
 * (flourishing ≥ 0.5). Distinct from EV (a cross-dimension average a muted future
 * can share) — this is the genuinely-thriving end of the spectrum.
 */
export function flourishingMass(scenarios: EvaluatedScenario[]): number {
  return scenarios.reduce(
    (m, s) => m + (s.value.survival >= 0.5 && s.value.flourishing >= 0.5 ? s.probability : 0),
    0,
  );
}

/**
 * How far an evaluator sits from the hand-reasoned (cached) surface, measured as
 * root-mean-square divergence over every cell the cached evaluator actually has an
 * opinion on. Reported both in value-vector space (weight-independent, the quantity
 * the fitted models minimise) and in scalar space under the supplied weights (what
 * the EV the user sees actually depends on). This is the yardstick behind the
 * "model ladder": fit each evaluator, see how much of the surface it can't capture.
 */
export interface EvaluatorFit {
  evaluatorId: string;
  label: string;
  /** RMS over the four value dimensions — independent of weights. */
  vectorRms: number;
  /** RMS of the scalarised value under the current weights. */
  scalarRms: number;
  /** Number of cells compared (cells the cached evaluator has reasoned). */
  cells: number;
}

export function evaluatorFit(
  dataset: Dataset,
  evaluator: Evaluator,
  weights: ValueVector,
): EvaluatorFit {
  let vsse = 0;
  let ssse = 0;
  let cells = 0;
  for (const scenario of enumerateScenarios(dataset.factors)) {
    if (!isReasoned(scenario, dataset)) continue;
    const a = evaluator.evaluate(scenario, dataset)?.value ?? ZERO;
    const b = cachedEvaluator.evaluate(scenario, dataset)?.value ?? ZERO;
    cells++;
    for (const id of VALUE_DIMENSION_IDS) vsse += (a[id] - b[id]) ** 2;
    ssse += (scalarize(a, weights) - scalarize(b, weights)) ** 2;
  }
  const n = Math.max(1, cells);
  return {
    evaluatorId: evaluator.id,
    label: evaluator.label,
    vectorRms: Math.sqrt(vsse / (n * VALUE_DIMENSION_IDS.length)),
    scalarRms: Math.sqrt(ssse / n),
    cells,
  };
}

/** Bucket scenarios by scalar value into a histogram for the EV distribution. */
export interface DistributionBin {
  lo: number;
  hi: number;
  probability: number;
  /** The scenarios that land in this bin, sorted by probability (largest first) —
   *  the contributors to this bin's mass. */
  scenarios: EvaluatedScenario[];
}

export function distribution(scenarios: EvaluatedScenario[], binCount = 10): DistributionBin[] {
  const bins: DistributionBin[] = [];
  const width = 2 / binCount;
  for (let i = 0; i < binCount; i++) {
    bins.push({ lo: -1 + i * width, hi: -1 + (i + 1) * width, probability: 0, scenarios: [] });
  }
  for (const s of scenarios) {
    let idx = Math.floor((s.scalar + 1) / width);
    if (idx < 0) idx = 0;
    if (idx >= binCount) idx = binCount - 1;
    bins[idx].probability += s.probability;
    bins[idx].scenarios.push(s);
  }
  for (const b of bins) b.scenarios.sort((a, z) => z.probability - a.probability);
  return bins;
}
