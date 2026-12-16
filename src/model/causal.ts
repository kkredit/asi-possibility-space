import type { CausalModel, CausalRule } from './types';
import type { KnownFactorId } from './ids';
import { researchTerms, tractabilityMultipliers, tractabilityRule } from './alignment';

// The single causal model: one rule per child factor, every cause in one place.
// Factors without a rule are roots, read from their sliders. The multipliers are
// fixed content; what a user can shift is each child's base rate (a tilt).

const rules: CausalRule[] = [
  tractabilityRule,
  {
    kind: 'gatedOdds',
    factor: 'alignmentInTime',
    yesState: 'yes',
    noState: 'no',
    // Fitted to the presets' stated views with every multiplier held fixed.
    baseOdds: 5.98,
    terms: researchTerms,
    modifiers: [
      { factor: 'tractability', multipliers: tractabilityMultipliers },
      // A race against the calendar; a regime buys time; a scheming default has to be beaten.
      { factor: 'takeoff', multipliers: { fast: 0.46, medium: 1, slow: 2.27 } },
      { factor: 'coordination', multipliers: { regime: 2.2, none: 0.65 } },
      { factor: 'deception', multipliers: { deceptive: 0.3, faithful: 1.35 } },
      // If capability tends to bring good values with it, alignment comes easier.
      { factor: 'orthogonality', multipliers: { holds: 1, fails: 3 } },
    ],
  },
  {
    kind: 'gatedOdds',
    factor: 'controlDeployed',
    yesState: 'yes',
    noState: 'no',
    baseOdds: 1.6,
    terms: [],
    modifiers: [
      { factor: 'takeoff', multipliers: { fast: 0.43, medium: 1, slow: 1.86 } },
      { factor: 'coordination', multipliers: { regime: 2.2, none: 0.65 } },
      // Control shares alignment's technical difficulty, less steeply. Deception is not
      // a cause: it voids control's effectiveness, which the value surface prices in.
      { factor: 'tractability', multipliers: { easy: 2.4, hard: 1, nearImpossible: 0.1 } },
    ],
  },
  {
    kind: 'gatedOdds',
    factor: 'powerConcentration',
    yesState: 'concentrated',
    noState: 'diffuse',
    baseOdds: 0.74,
    terms: [],
    modifiers: [
      { factor: 'takeoff', multipliers: { fast: 7.36, medium: 1, slow: 0.44 } },
      { factor: 'coordination', multipliers: { regime: 1.4, none: 0.85 } },
    ],
  },
];

const notes: Record<KnownFactorId, string> = {
  orthogonality: 'Root: a structural fact; prior from your slider. If it fails, alignment in time is more likely.',
  offenseDefense: 'Root: a structural fact; prior from your slider.',
  takeoff: 'Root: treated as exogenous; prior from your slider.',
  coordination: 'Root: our collective choice; prior from your slider. Buys time for alignment and control.',
  deception: 'Root: a structural fact about how training scales; prior from your slider. Decides whether deployed control can be trusted.',
  takeoverSeverity: 'Root: a structural fact about what a victorious misaligned ASI does with a defeated humanity; prior from your slider. Only bites in takeover worlds.',
  tractability: 'Computed from the four objective deep-dive beliefs: each adds difficulty, and the total sets how hard the problem is in principle.',
  alignmentInTime: 'Computed: a race against the calendar (takeoff), gated by difficulty (tractability) and by which research bets mature against which open gates. A coordination regime buys time; a deceptive default has to be beaten, so it cuts the odds of a genuine solve; a failed orthogonality thesis raises them.',
  controlDeployed: 'Computed: standing up control and monitoring takes calendar time (takeoff); a coordination regime mandates and accelerates it. A harder alignment problem makes control harder too.',
  powerConcentration: 'Computed: a fast takeoff hands a decisive first-mover advantage; a coordination regime also concentrates the governable frontier.',
};

export const causalModel: CausalModel = {
  description:
    'Objective facts, takeoff, coordination and deceptive alignment are roots, set by your sliders. Tractability follows from the deep-dive beliefs; alignment in time follows from takeoff, tractability, coordination, deception, orthogonality and the research bets; control follows from takeoff, coordination and tractability; power concentration follows from takeoff and coordination. Setting tractability yourself also shifts the deep-dive beliefs that would explain it. Arrows point from a cause to what it shapes. Setting a computed factor yourself shifts its base rate and keeps how it responds to its causes.',
  rules,
  notes,
};
