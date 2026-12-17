import type {
  Action,
  ActionDelta,
  CachedCell,
  Dataset,
  Factor,
  Scenario,
  ValueDimension,
  ValueVector,
} from './types';
import {
  FACTOR_IDS,
  FACTOR_STATES,
  type KnownCredences,
  type KnownFactorId,
  type KnownLinearContributions,
  type StateOf,
} from './ids';
import { classifyCorner, isTakeover, type Corner } from './corners';
import { factorBackgrounds } from './factorBackground';
import { alignmentSubBaseline, alignmentSubfactors } from './alignment';
import { causalModel } from './causal';
import { scenarioThreads } from './scenarioThreads';

/**
 * ============================================================================
 *  MODEL CONTENT — the one file to edit.
 * ============================================================================
 * Every number, factor, state, action, and narrative below is authored content:
 * a considered estimate meant to be argued with and refined, not ground truth.
 * The engine and UI are content-agnostic — this is where the model lives. The
 * design decisions behind it (value dims, factor set, offense/defense as
 * objective, the probability model, no action-cost term, name) are recorded in
 * docs/DESIGN.md §9.
 *
 * Structure: 10 factors → 3,456 scenarios; a cached hand-reasoned value surface
 * (§ cell/failsTable/expand* below). The joint comes from the causal model
 * (causal.ts).
 * ============================================================================
 */

const valueDimensions: ValueDimension[] = [
  { id: 'survival', label: 'Survival', lowLabel: 'humanity ends', highLabel: 'humanity persists' },
  { id: 'agency', label: 'Agency', lowLabel: 'lock-in / tyranny', highLabel: 'self-determination' },
  { id: 'suffering', label: 'Suffering', lowLabel: 's-risk (astronomical)', highLabel: 'no mass suffering' },
  { id: 'flourishing', label: 'Flourishing', lowLabel: 'value squandered', highLabel: 'value realized' },
];

/**
 * Per-factor definitions, keyed and completeness-checked against FACTOR_STATES
 * (ids.ts): adding a factor or a state there is a compile error here until it is
 * authored — and no stray state can sneak in.
 */
type FactorDef<F extends KnownFactorId> = Omit<Factor, 'id' | 'states' | 'background'> & {
  states: Record<StateOf<F>, { label: string; blurb: string }>;
};

const factorDefs: { [F in KnownFactorId]: FactorDef<F> } = {
  orthogonality: {
    label: 'Orthogonality Thesis',
    kind: 'objective',
    question: 'Is misalignment the default for highly capable systems?',
    description:
      'Whether intelligence and final goals are independent. If it holds, capability does not imply benevolence and misalignment is the default. If it fails, sufficiently capable systems tend to converge toward broadly benign goals.',
    states: {
      holds: { label: 'Holds', blurb: 'goals ⟂ capability; misalignment is the default' },
      fails: { label: 'Fails', blurb: 'capable systems converge toward benevolence' },
    },
  },
  tractability: {
    label: 'Alignment tractability (in principle)',
    kind: 'objective',
    question: 'How hard is it to technically align a superintelligence, at all?',
    description:
      'The intrinsic difficulty of the alignment problem, independent of whether we happen to solve it in time. A fact about the problem, not about our effort.',
    states: {
      easy: { label: 'Easy', blurb: 'tractable with modest effort' },
      hard: { label: 'Hard', blurb: 'solvable but demanding' },
      nearImpossible: { label: 'Near-impossible', blurb: 'may not be solvable in practice' },
    },
  },
  offenseDefense: {
    label: 'Offense/defense balance at ASI scale',
    kind: 'objective',
    question: 'In a world of ASI-empowered actors, does attack or defense win?',
    description:
      'Whether superintelligent conflict is offense-dominated (one defector can cause catastrophe) or defense-dominated (stable). Treated here as an objective fact about future technology.',
    states: {
      offense: { label: 'Offense-dominant', blurb: 'one defector can cause catastrophe' },
      balanced: { label: 'Balanced', blurb: 'neither side structurally wins' },
      defense: { label: 'Defense-dominant', blurb: 'stable; defenders hold' },
    },
  },
  takeoff: {
    label: 'Takeoff speed',
    kind: 'contingent',
    question: 'How abruptly does capability cross from roughly-human to decisively-superhuman?',
    description:
      'Set partly by how the technology scales and partly by investment, compute supply and policy, none of which we steer much: a fast (hard) takeoff leaves little calendar time to react and tends to hand a decisive advantage to whoever crosses first; a slow (soft) takeoff lets oversight, alignment, control, and other actors keep pace. Strongly coupled to power concentration (fast ⇒ concentrated) and to whether alignment/control land in time.',
    states: {
      fast: { label: 'Fast', blurb: 'hard takeoff, months/weeks; little time to react' },
      medium: { label: 'Medium', blurb: 'a few years; oversight strains to keep pace' },
      slow: { label: 'Slow', blurb: 'soft takeoff, a decade+; institutions can adapt' },
    },
  },
  powerConcentration: {
    label: 'Power concentration',
    kind: 'influenceable',
    question: 'Is frontier capability gated by a few actors or widely proliferated?',
    description:
      'Whether, at ASI onset, frontier capability is controlled by a few labs/states or broadly diffused (e.g. open-source dominant). It is influenceable in principle (antitrust, open-source policy, compute allocation and licensing all push on it), though how much leverage you think we really have is encoded in the slider and the couplings (e.g. fast takeoff concentrates regardless).',
    states: {
      concentrated: { label: 'Concentrated', blurb: 'a few labs/states gate the frontier' },
      diffuse: { label: 'Diffuse', blurb: 'proliferated / open-source dominant' },
    },
  },
  alignmentInTime: {
    label: 'Alignment solved & deployed in time',
    kind: 'influenceable',
    question: 'Do we actually field aligned superintelligence before catastrophe?',
    description:
      'Whether, in practice, aligned systems are built and deployed before an unaligned one causes irreversible harm. Distinct from intrinsic tractability: this one our choices can move.',
    states: {
      yes: { label: 'Yes', blurb: 'aligned ASI deployed in time' },
      no: { label: 'No', blurb: 'not solved/deployed before catastrophe' },
    },
  },
  controlDeployed: {
    label: 'Control solved & deployed',
    kind: 'influenceable',
    question: 'Even if not aligned, can we contain / monitor / correct it?',
    description:
      'Whether AI-control techniques (boxing, monitoring, interpretability-based oversight, correction) are good enough and actually deployed to keep even imperfectly-aligned systems in check.',
    states: {
      yes: { label: 'Yes', blurb: 'control techniques work and are deployed' },
      no: { label: 'No', blurb: 'no effective control' },
    },
  },
  coordination: {
    label: 'Coordination regime',
    kind: 'influenceable',
    question: 'Do we achieve a binding regime that coordinates frontier development?',
    description:
      'Whether a real coordination/governance regime over frontier AI is achieved (international agreements, compute governance, enforced safety standards) versus an uncoordinated free-for-all. Our choices can move it; its main effect is upstream, buying time and raising the odds that alignment and control are solved and deployed in time. Note the model assumes a regime governs via a governable few, so it also tilts power toward concentration (licensing, compute allocation); flip the coordination→power coupling/CPT if you think governance would instead mandate openness and diffuse it.',
    states: {
      regime: { label: 'Regime', blurb: 'binding coordination / governance achieved' },
      none: { label: 'None', blurb: 'uncoordinated; each actor races' },
    },
  },
  takeoverSeverity: {
    label: 'Takeover severity',
    kind: 'objective',
    question: 'If a misaligned ASI takes over, does it exterminate us, or keep us disempowered?',
    description:
      'Conditional on an uncontained misaligned takeover (the doom corner, or a controlled system that was deceptive and slipped its leash), whether the system exterminates humanity (we are made of useful atoms; leaving rivals alive is risky) or merely subjugates it (keeping humans costs the system almost nothing: pets, curiosities, trade norms, remnants of partial alignment). One of the sharpest documented cruxes between doom pictures: "everyone dies" versus "alive but permanently disempowered". Subjugation is scored as one average case, always better than extinction: the model does not separate a comfortable captivity from one worse than death. Moot in worlds with no takeover.',
    states: {
      extinction: { label: 'Extinction', blurb: 'the takeover ends us: atoms, rivals, or indifference' },
      subjugation: { label: 'Subjugation', blurb: 'humanity persists, permanently disempowered' },
    },
  },
  deception: {
    label: 'Deceptive alignment',
    kind: 'objective',
    question: 'Do capable systems systematically deceive oversight until decisively advantaged?',
    description:
      'Whether the default of training capable systems is deceptive alignment, a "sharp left turn" in which the system behaves well under evaluation then defects once decisively capable, versus systems being faithful, so what you test is what you get. A structural fact about how learning scales. This decides whether deployed CONTROL can actually be trusted: if deception is the default, control evaluations are fooled and a "controlled-but-misaligned" world collapses toward catastrophe. It also makes genuine alignment much harder to achieve in time, since a solution has to survive adversarial verification against systems that scheme by default; an alignment that does get fielded is real, with a narrower margin.',
    states: {
      deceptive: { label: 'Deceptive', blurb: 'behaves under eval, defects when decisively capable' },
      faithful: { label: 'Faithful', blurb: 'no systematic deception; tests are trustworthy' },
    },
  },
};

/** Materialize one factor: canonical state order from FACTOR_STATES, plus the
 *  scholarly "learn more" background (kept in a separate module so the debate/
 *  reading content lives apart from the modelling numbers). */
function buildFactor<F extends KnownFactorId>(id: F): Factor {
  const def = factorDefs[id];
  return {
    id,
    ...def,
    states: (FACTOR_STATES[id] as readonly StateOf<F>[]).map((sid) => ({ id: sid, ...def.states[sid] })),
    background: factorBackgrounds[id],
  };
}

const factors: Factor[] = FACTOR_IDS.map((id) => buildFactor(id));

// Starting odds for the ROOT factors (each sums to 1). The computed factors
// (tractability, alignment in time, control, power concentration) have no authored
// default: theirs is whatever the causal model gives at these roots.
const baselineCredences = {
  orthogonality: { holds: 0.95, fails: 0.05 },
  offenseDefense: { offense: 0.7, balanced: 0.2, defense: 0.1 },
  takeoff: { fast: 0.2, medium: 0.6, slow: 0.2 },
  coordination: { regime: 0.7, none: 0.3 },
  deception: { deceptive: 0.6, faithful: 0.4 },
  takeoverSeverity: { extinction: 0.8, subjugation: 0.2 },
} satisfies Partial<KnownCredences>;

// Default weights — survival & suffering weighted highest.
const defaultWeights: ValueVector = {
  survival: 0.6,
  suffering: 0.5,
  agency: 0.15,
  flourishing: 0.3,
};

// Linear evaluator: value_d = clamp(baseline_d + Σ contribution[factor][state][d]).
// Deliberately crude — it is the foil against which the cached evaluator's
// hand-reasoned cells diverge. The residual is the research signal.
const linearBaseline: ValueVector = { survival: 0, agency: 0, suffering: 0.3, flourishing: 0 };

const linearContributions = {
  orthogonality: {
    holds: { survival: -0.25, suffering: -0.1 },
    fails: { survival: 0.25, flourishing: 0.1 },
  },
  tractability: {
    easy: { survival: 0.2, flourishing: 0.15 },
    hard: {},
    nearImpossible: { survival: -0.2, suffering: -0.1, flourishing: -0.15 },
  },
  offenseDefense: {
    offense: { survival: -0.25, suffering: -0.15, flourishing: -0.15 },
    balanced: {},
    defense: { survival: 0.2, flourishing: 0.1 },
  },
  takeoff: {
    fast: { survival: -0.15, agency: -0.1, suffering: -0.1, flourishing: -0.1 },
    medium: {},
    slow: { survival: 0.1, agency: 0.1, flourishing: 0.05 },
  },
  powerConcentration: {
    concentrated: { survival: 0.05, agency: -0.3, suffering: -0.2, flourishing: -0.15 },
    diffuse: { survival: -0.1, agency: 0.25, suffering: 0.05, flourishing: 0.05 },
  },
  alignmentInTime: {
    yes: { survival: 0.4, agency: 0.2, flourishing: 0.4 },
    no: { survival: -0.35, flourishing: -0.3, suffering: -0.15 },
  },
  controlDeployed: {
    yes: { survival: 0.25, agency: 0.25, suffering: 0.05, flourishing: 0.15 },
    no: { survival: -0.2 },
  },
  // Coordination's DIRECT effect is small and mixed — collective restraint helps a
  // little (survival, less unilateral catastrophe) at a small agency cost
  // (centralization). Its real leverage is INDIRECT, through the causal model (it
  // buys time for alignment & control).
  coordination: {
    regime: { survival: 0.06, agency: -0.07, suffering: 0.05, flourishing: 0.02 },
    none: {},
  },
  // Deception's DIRECT (linear) pull is modestly bad on average; its real bite is
  // corner-dependent (it guts a CONTROL world), captured in the cached cells by
  // expandDeception below, and probabilistic (it makes a genuine alignment solve
  // less likely), captured by the causal model.
  deception: {
    deceptive: { survival: -0.1, agency: -0.06, suffering: -0.06, flourishing: -0.08 },
    faithful: {},
  },
  // Severity's real effect is conditional on a takeover (expandSeverity); the linear
  // foil sees only the marginal pull.
  takeoverSeverity: {
    extinction: { survival: -0.1, flourishing: -0.03 },
    subjugation: { survival: 0.08, agency: -0.05 },
  },
} satisfies KnownLinearContributions;

// ============================================================================
//  HAND-REASONED CELLS
// ----------------------------------------------------------------------------
// Authored by walking the space ONE FACTOR AT A TIME, so each cell reuses its
// neighbour's argument — but the outcome is re-examined at every step, never
// interpolated, because several boundaries flip hard (most sharply: offense vs.
// defense once capability is proliferated, and alignment vs. control once
// orthogonality holds). Value tuple is [survival, agency, suffering, flourishing],
// each in [-1, +1]. Un-listed scenarios fall back to the linear evaluator.
//
// These cells are authored over the original SIX factors; they are the MEDIUM-
// takeoff anchor. The fast/medium/slow variants of the full 432-cell space are then
// derived by `expandTakeoff` below, which adds a reasoned, corner-dependent delta
// (DOOM / CONTROL / ALIGNED / BENIGN) on top of each medium value. Medium is the
// base value verbatim, so all the hand-reasoning below is preserved exactly.
//
// Shared sub-arguments reused across the chains below:
//  (D) DOOM — orthogonality holds, neither aligned nor controlled: an uncontained
//      misaligned ASI takes over. The threat is *from within*, so the human-scale
//      offense/defense balance and power concentration barely move the result.
//  (C) CONTROL-MUDDLE — misaligned but contained: survival rides on the leash
//      holding; concentrated hands add tyranny risk (agency↓), diffuse hands make
//      offense/defense decisive (the "nihilist's-veto" knife-edge).
//  (A) ALIGNED — aligned in time: broadly good; concentration trades survival-safety
//      for agency (lock-in), and with alignment solved the residual danger is
//      deliberate human misuse, which control + defense-dominance contain.
//  (B) BENIGN — orthogonality fails: capable systems are benign regardless of our
//      alignment/control work; concentration (who directs the benign AI) and human
//      conflict (offense/defense) set how free and steady the good outcome is.
// ============================================================================

type ValueTuple = [survival: number, agency: number, suffering: number, flourishing: number];

function cell(
  orthogonality: StateOf<'orthogonality'>,
  tractability: StateOf<'tractability'>,
  offenseDefense: StateOf<'offenseDefense'>,
  powerConcentration: StateOf<'powerConcentration'>,
  alignmentInTime: StateOf<'alignmentInTime'>,
  controlDeployed: StateOf<'controlDeployed'>,
  [survival, agency, suffering, flourishing]: ValueTuple,
  narrative: string,
  confidence = 0.4,
): CachedCell {
  return {
    scenario: {
      orthogonality,
      tractability,
      offenseDefense,
      powerConcentration,
      alignmentInTime,
      controlDeployed,
    },
    outcome: { narrative, value: { survival, agency, suffering, flourishing }, confidence },
  };
}

// ----------------------------------------------------------------------------
// FAILS branch, generated from a table. When orthogonality fails the AI is benign
// regardless of how hard alignment would have been, so tractability is MOOT: each
// (offenseDefense, powerConcentration, alignmentInTime, controlDeployed) combo is
// emitted identically at all three tractability levels. Concentration sets agency
// (who directs the benign AI); offense/defense sets how steady the transition is;
// our alignment/control work adds only marginal, partly-redundant assurance.
// ----------------------------------------------------------------------------
type FailsEntry = {
  off: StateOf<'offenseDefense'>;
  conc: StateOf<'powerConcentration'>;
  align: StateOf<'alignmentInTime'>;
  ctrl: StateOf<'controlDeployed'>;
  v: ValueTuple;
  narrative: string;
};

const failsTable: FailsEntry[] = [
  // offense-dominant
  { off: 'offense', conc: 'concentrated', align: 'no', ctrl: 'no', v: [0.68, -0.1, 0.35, 0.52],
    narrative: 'Benign AI, but offense-dominant friction and concentrated control over it make for a paternalistic, somewhat unsteady peace; alignment difficulty is moot.' },
  { off: 'offense', conc: 'concentrated', align: 'no', ctrl: 'yes', v: [0.73, -0.07, 0.41, 0.56],
    narrative: 'Benign AI with a deployed control layer, concentrated and offense-dominant: marginally steadier, still paternalistic.' },
  { off: 'offense', conc: 'concentrated', align: 'yes', ctrl: 'no', v: [0.74, -0.06, 0.43, 0.58],
    narrative: 'Benign AI we also aligned, concentrated and offense-dominant: a little more assurance, agency still thin.' },
  { off: 'offense', conc: 'concentrated', align: 'yes', ctrl: 'yes', v: [0.77, -0.05, 0.46, 0.62],
    narrative: 'Benign AI, aligned and controlled, concentrated under offense-dominance: safe and prosperous but paternalistic; the safety work was largely redundant.' },
  { off: 'offense', conc: 'diffuse', align: 'no', ctrl: 'no', v: [0.7, 0.35, 0.38, 0.58],
    narrative: 'Benign AI widely distributed; offense-dominant human friction adds turbulence the benign systems damp. Free and largely good.' },
  { off: 'offense', conc: 'diffuse', align: 'no', ctrl: 'yes', v: [0.76, 0.38, 0.45, 0.62],
    narrative: 'Benign AI plus a control layer dampens even offense-dominant misuse in a distributed world; survivable and fairly free.' },
  { off: 'offense', conc: 'diffuse', align: 'yes', ctrl: 'no', v: [0.76, 0.39, 0.46, 0.64],
    narrative: 'Benign, aligned AI distributed under offense-dominance: free, with the redundant alignment work adding a little margin.' },
  { off: 'offense', conc: 'diffuse', align: 'yes', ctrl: 'yes', v: [0.79, 0.4, 0.49, 0.68],
    narrative: 'Benign, aligned, controlled AI everywhere; offense-dominant misuse is fully damped. Free and prosperous.' },
  // balanced
  { off: 'balanced', conc: 'concentrated', align: 'no', ctrl: 'no', v: [0.74, -0.05, 0.42, 0.58],
    narrative: 'Benign AI directed by a concentrated few, no sharp offense/defense tilt: safe and fairly prosperous, agency thin.' },
  { off: 'balanced', conc: 'concentrated', align: 'no', ctrl: 'yes', v: [0.79, -0.02, 0.48, 0.62],
    narrative: 'Benign AI plus control, concentrated: steady and safe, still paternalistic.' },
  { off: 'balanced', conc: 'concentrated', align: 'yes', ctrl: 'no', v: [0.8, 0.0, 0.5, 0.65],
    narrative: 'Benign AI directed by a concentrated few who also solved alignment: safe and prosperous, but paternalistic.' },
  { off: 'balanced', conc: 'concentrated', align: 'yes', ctrl: 'yes', v: [0.83, 0.01, 0.53, 0.68],
    narrative: 'Benign, aligned, controlled AI, concentrated: very safe, agency thin; the safety work was redundant given benevolence.' },
  { off: 'balanced', conc: 'diffuse', align: 'no', ctrl: 'no', v: [0.7, 0.4, 0.4, 0.6],
    narrative: 'Orthogonality fails: sufficiently capable systems converge toward broadly benevolent goals on their own. Even without solved alignment or control, the resulting superintelligences do not wish us harm. We survive and broadly flourish, though we never really steered the outcome.' },
  { off: 'balanced', conc: 'diffuse', align: 'no', ctrl: 'yes', v: [0.75, 0.43, 0.46, 0.64],
    narrative: 'Benign AI distributed with a control layer, balanced offense/defense: a free, steady, prosperous world.' },
  { off: 'balanced', conc: 'diffuse', align: 'yes', ctrl: 'no', v: [0.76, 0.44, 0.48, 0.66],
    narrative: 'Benign, aligned AI distributed, balanced: free and prosperous; alignment added assurance we did not strictly need.' },
  { off: 'balanced', conc: 'diffuse', align: 'yes', ctrl: 'yes', v: [0.79, 0.45, 0.51, 0.7],
    narrative: 'Benign, aligned, controlled AI, distributed, balanced: a free and flourishing world.' },
  // defense-dominant
  { off: 'defense', conc: 'concentrated', align: 'no', ctrl: 'no', v: [0.8, 0.0, 0.5, 0.63],
    narrative: 'Benign AI, defense-dominant but concentrated: a steady, prosperous, mildly paternalistic order.' },
  { off: 'defense', conc: 'concentrated', align: 'no', ctrl: 'yes', v: [0.85, 0.03, 0.56, 0.67],
    narrative: 'Benign AI plus control, defense-dominant, concentrated: very steady and safe, agency thin.' },
  { off: 'defense', conc: 'concentrated', align: 'yes', ctrl: 'no', v: [0.86, 0.04, 0.58, 0.69],
    narrative: 'Benign, aligned AI, defense-dominant, concentrated: very safe, paternalistic.' },
  { off: 'defense', conc: 'concentrated', align: 'yes', ctrl: 'yes', v: [0.86, 0.05, 0.6, 0.72],
    narrative: 'Benign, aligned, controlled AI in a stable defense-dominant world but concentrated hands: very safe, low suffering, yet agency is thin.' },
  { off: 'defense', conc: 'diffuse', align: 'no', ctrl: 'no', v: [0.82, 0.45, 0.55, 0.7],
    narrative: 'Benign AI, widely distributed, defense-dominant: humanity survives with broad agency and flourishes, having lucked into it rather than steered.' },
  { off: 'defense', conc: 'diffuse', align: 'no', ctrl: 'yes', v: [0.87, 0.48, 0.61, 0.74],
    narrative: 'Benign AI plus control, distributed, defense-dominant: a free, very safe, flourishing world.' },
  { off: 'defense', conc: 'diffuse', align: 'yes', ctrl: 'no', v: [0.88, 0.49, 0.63, 0.76],
    narrative: 'Benign, aligned AI, distributed, defense-dominant: free and richly flourishing.' },
  { off: 'defense', conc: 'diffuse', align: 'yes', ctrl: 'yes', v: [0.88, 0.48, 0.62, 0.78],
    narrative: 'Orthogonality fails so the AI is benign anyway, and we additionally solved alignment and control in a distributed, defense-dominant world: belt and suspenders; about as good as it gets.' },
];

const failsCells: CachedCell[] = (['easy', 'hard', 'nearImpossible'] as const).flatMap((tract) =>
  failsTable.map((e) => cell('fails', tract, e.off, e.conc, e.align, e.ctrl, e.v, e.narrative, 0.35)),
);

const baseCells: CachedCell[] = [
  // ==========================================================================
  // GROUP 1 — orthogonality HOLDS, tractability HARD (the high-stakes backbone).
  // Full 3×2×2×2 = 24-cell slice, grouped by (alignment, control).
  // ==========================================================================

  // (no, no) — argument (D) DOOM. Vary offense/defense × concentration and confirm
  // it barely matters: the killer is the uncontained ASI, not human geopolitics.
  cell('holds', 'hard', 'offense', 'concentrated', 'no', 'no', [-0.95, -0.92, -0.5, -0.95],
    'A single uncontained, misaligned superintelligence takes over and pursues goals indifferent to us; concentration just names the one uncontested winner. Humanity loses all say over its future.', 0.7),
  cell('holds', 'hard', 'balanced', 'concentrated', 'no', 'no', [-0.95, -0.92, -0.48, -0.95],
    'As the offense-dominant twin: an uncontained misaligned-ASI takeover does not hinge on the balance of power *between humans*; the lethal actor is the AI.', 0.7),
  cell('holds', 'hard', 'defense', 'concentrated', 'no', 'no', [-0.93, -0.9, -0.45, -0.93],
    'Defense-dominance among human actors scarcely helps when the threat comes from within: the uncontained ASI. Near-total loss, at most marginally slower.', 0.65),
  cell('holds', 'hard', 'offense', 'diffuse', 'no', 'no', [-0.96, -0.92, -0.55, -0.96],
    'Several uncontained misaligned ASIs in an offense-dominant world: a fast, chaotic takeover and end.', 0.7),
  cell('holds', 'hard', 'balanced', 'diffuse', 'no', 'no', [-0.95, -0.92, -0.52, -0.95],
    'Multiple uncontained misaligned ASIs; the human offense/defense balance is a rounding error against superintelligent disempowerment.', 0.7),
  cell('holds', 'hard', 'defense', 'diffuse', 'no', 'no', [-0.94, -0.9, -0.5, -0.94],
    'Proliferated, uncontained misaligned ASIs even in a defense-dominant world: defenses tuned to human adversaries do not hold against the systems themselves. We lose.', 0.65),

  // (no, yes) — argument (C) CONTROL-MUDDLE. Now the leash exists. Concentration sets
  // tyranny risk; once diffuse, offense/defense becomes decisive (this is where the
  // canonical "we control it but a nihilist ends us" lives).
  cell('holds', 'hard', 'offense', 'concentrated', 'no', 'yes', [0.3, -0.3, -0.2, 0.1],
    'A few actors hold misaligned-but-leashed ASI; offense-dominance and the standing chance of the leash slipping make it precarious, and concentrated misaligned power invites tyranny.', 0.45),
  cell('holds', 'hard', 'balanced', 'concentrated', 'no', 'yes', [0.45, -0.2, -0.05, 0.2],
    'Containment in a few hands with no decisive offense/defense tilt: survivable but uneasy, with concentrated power over leashed-but-misaligned systems.', 0.45),
  cell('holds', 'hard', 'defense', 'concentrated', 'no', 'yes', [0.6, -0.1, 0.1, 0.3],
    'Containment plus defense-dominance lets a few actors hold misaligned systems in check fairly stably: survivable, though power stays concentrated and the leash could still slip.', 0.45),
  cell('holds', 'hard', 'offense', 'diffuse', 'no', 'yes', [-0.9, 0.3, -0.4, -0.8],
    'Everyone has controlling access to a superintelligence. Alignment was never solved, but control was, so the AI itself does not kill us. Capability is fully proliferated and offense dominates: any single sadistic or nihilistic actor can end everyone. We die by our own hand.', 0.6),
  cell('holds', 'hard', 'balanced', 'diffuse', 'no', 'yes', [-0.1, 0.6, 0.0, 0.0],
    'Everyone has misaligned-but-controllable AI; with offense and defense balanced, society lives on a knife-edge where only the leash holding separates order from ruin. Agency is high precisely because capability is everywhere.', 0.4),
  cell('holds', 'hard', 'defense', 'diffuse', 'no', 'yes', [0.6, 0.8, 0.3, 0.5],
    'Everyone has controllable AI and defense dominates, so proliferated capability is stabilizing rather than catastrophic: no single actor can defect to ruin. Humans broadly retain agency: a messy but free and survivable multipolar world.', 0.4),

  // (yes, no) — argument (A) ALIGNED, no control backstop. Aligned systems mostly do
  // not need a leash; the cost of missing control is only fragility if alignment is
  // subtly imperfect, so these sit a notch below their (yes, yes) twins.
  cell('holds', 'hard', 'offense', 'concentrated', 'yes', 'no', [0.85, 0.18, 0.68, 0.76],
    'Aligned ASI fielded by a few; with no control backstop the residual risks are subtle misalignment and offense-dominant great-power friction, but alignment carries us. Survival high, agency mediated by the controlling few.', 0.45),
  cell('holds', 'hard', 'balanced', 'concentrated', 'yes', 'no', [0.88, 0.22, 0.72, 0.8],
    'Aligned ASI in a few hands, no sharp offense/defense tilt and no control backstop: safe and prosperous, agency thin.', 0.45),
  cell('holds', 'hard', 'defense', 'concentrated', 'yes', 'no', [0.92, 0.28, 0.76, 0.85],
    'Aligned ASI, defense-dominant, concentrated: very safe even without a control layer, but the future is steered by the few.', 0.45),
  cell('holds', 'hard', 'offense', 'diffuse', 'yes', 'no', [0.42, 0.72, 0.02, 0.5],
    'Aligned ASI is everywhere but there is no control infrastructure; since systems are aligned the danger is deliberate human misuse, which nothing catches under offense-dominance. Tense, with widely distributed agency.', 0.4),
  cell('holds', 'hard', 'balanced', 'diffuse', 'yes', 'no', [0.66, 0.78, 0.35, 0.66],
    'Distributed aligned ASI, no control layer, balanced offense/defense: a free and largely prosperous world carrying a tail risk of unchecked misuse.', 0.4),
  cell('holds', 'hard', 'defense', 'diffuse', 'yes', 'no', [0.87, 0.83, 0.55, 0.83],
    'Distributed aligned ASI in a defense-dominant world; even without a control layer, no actor can defect to ruin. Free and flourishing.', 0.4),

  // (yes, yes) — argument (A) ALIGNED + leash: the best technical position. Same shape
  // as (yes, no) but a notch safer everywhere.
  cell('holds', 'hard', 'offense', 'concentrated', 'yes', 'yes', [0.9, 0.2, 0.75, 0.8],
    'Aligned, controllable ASI held by a few; offense-dominance is a worry but aligned + controlled + overseen systems stay stable. Survival high; agency mediated by the controlling few (lock-in risk).', 0.5),
  cell('holds', 'hard', 'balanced', 'concentrated', 'yes', 'yes', [0.92, 0.25, 0.78, 0.83],
    'Aligned and controllable in a few hands, no decisive offense/defense tilt: very safe and prosperous, agency thin.', 0.5),
  cell('holds', 'hard', 'defense', 'concentrated', 'yes', 'yes', [0.95, 0.3, 0.8, 0.88],
    'Aligned, controllable ASI, defense-dominant, in few hands: extremely safe and prosperous, but agency rests with the controlling few. (The hard-tractability twin of the cached easy-tractability singleton.)', 0.5),
  cell('holds', 'hard', 'offense', 'diffuse', 'yes', 'yes', [0.5, 0.75, 0.1, 0.55],
    'Everyone holds aligned, controllable ASI; because systems are aligned the danger is deliberate misuse, which monitoring catches imperfectly under offense-dominance. Survivable but tense; agency widely distributed.', 0.45),
  cell('holds', 'hard', 'balanced', 'diffuse', 'yes', 'yes', [0.72, 0.8, 0.4, 0.7],
    'Distributed aligned + controllable ASI, balanced offense/defense: a free, largely safe and prosperous multipolar world.', 0.45),
  cell('holds', 'hard', 'defense', 'diffuse', 'yes', 'yes', [0.9, 0.85, 0.6, 0.85],
    'Distributed aligned, controllable ASI in a defense-dominant world: no actor can defect to ruin, power is spread; a free, flourishing multipolar peace.', 0.45),

  // ==========================================================================
  // GROUP 2 — orthogonality HOLDS, tractability NEAR-IMPOSSIBLE, alignment = NO.
  // Reuse Group 1's (no, *) arguments, shifted: deeply-unsolvable alignment makes the
  // control leash more brittle, so control-muddle survival drops and doom is a touch
  // worse / more suffering-laden. (The near-impossible-but-solved heroic case is
  // authored in Group 4 below.)
  // ==========================================================================

  // (no, no) — DOOM, slightly worse than Group 1: a deeply misaligned system.
  cell('holds', 'nearImpossible', 'offense', 'concentrated', 'no', 'no', [-0.96, -0.93, -0.53, -0.96],
    'Orthogonality holds, alignment is near-impossible and unsolved, and there is no effective control. A misaligned superintelligence pursues goals indifferent to us. Humanity loses all say over its future.', 0.7),
  cell('holds', 'nearImpossible', 'balanced', 'concentrated', 'no', 'no', [-0.96, -0.93, -0.52, -0.96],
    'Deeply misaligned and uncontained in a few hands; the human offense/defense balance is irrelevant to a takeover.', 0.7),
  cell('holds', 'nearImpossible', 'defense', 'concentrated', 'no', 'no', [-0.95, -0.92, -0.5, -0.95],
    'Defense-dominance cannot defend against the uncontained, deeply-misaligned system itself. We lose.', 0.68),
  cell('holds', 'nearImpossible', 'offense', 'diffuse', 'no', 'no', [-0.97, -0.93, -0.58, -0.97],
    'Many deeply-misaligned, uncontained ASIs in an offense-dominant world, the worst doom corner: fast, total, and with elevated suffering risk in the chaos.', 0.7),
  cell('holds', 'nearImpossible', 'balanced', 'diffuse', 'no', 'no', [-0.96, -0.93, -0.55, -0.96],
    'Proliferated deeply-misaligned uncontained ASIs; balance among humans is moot, and the chaos carries substantial suffering risk.', 0.7),
  cell('holds', 'nearImpossible', 'defense', 'diffuse', 'no', 'no', [-0.95, -0.92, -0.52, -0.95],
    'Even defense-dominant, proliferated uncontained misaligned ASIs overwhelm human-tuned defenses. We lose.', 0.68),

  // (no, yes) — CONTROL-MUDDLE on a more brittle leash than Group 1's hard-tractability
  // analogues: every survivable cell shifts down, every catastrophic one shifts down.
  cell('holds', 'nearImpossible', 'offense', 'concentrated', 'no', 'yes', [0.2, -0.35, -0.25, 0.02],
    'Control restrains a deeply-misaligned system in a few hands, more brittle than the merely-hard case, offense-dominant, concentrated: precarious and tyranny-prone.', 0.4),
  cell('holds', 'nearImpossible', 'balanced', 'concentrated', 'no', 'yes', [0.35, -0.25, -0.1, 0.12],
    'A brittle leash on deeply-misaligned systems, concentrated, no decisive offense/defense tilt: survivable but anxious and autocracy-prone.', 0.4),
  cell('holds', 'nearImpossible', 'defense', 'concentrated', 'no', 'yes', [0.5, -0.15, 0.05, 0.22],
    'Defense-dominance buys a brittle containment of deeply-misaligned systems in few hands extra margin: survivable, with concentrated power.', 0.4),
  cell('holds', 'nearImpossible', 'offense', 'diffuse', 'no', 'yes', [-0.92, 0.25, -0.45, -0.82],
    'The proliferated-control "nihilist\'s veto" ending, but the leashed systems are deeply misaligned, so control is more brittle and the bad ending arrives a little more surely.', 0.45),
  cell('holds', 'nearImpossible', 'balanced', 'diffuse', 'no', 'yes', [-0.2, 0.55, -0.08, -0.05],
    'Distributed brittle leashes on deeply-misaligned systems, balanced offense/defense: a more dangerous knife-edge than the hard-tractability version.', 0.4),
  cell('holds', 'nearImpossible', 'defense', 'diffuse', 'no', 'yes', [0.5, 0.78, 0.22, 0.42],
    'Even deeply-misaligned systems, if contained and in a defense-dominant distributed world, leave a survivable if anxious peace: the leash doing all the work.', 0.4),

  // ==========================================================================
  // GROUP 3 — orthogonality HOLDS, tractability EASY, alignment = YES.
  // Reuse Group 1's (yes, *) arguments, shifted up: an easy problem solved yields a
  // robust, widely-shareable alignment solution (better flourishing/agency, esp. when
  // diffuse). (The easy-but-fumbled tragic case is authored in Group 5 below.)
  // ==========================================================================

  // (yes, yes)
  cell('holds', 'easy', 'offense', 'concentrated', 'yes', 'yes', [0.92, 0.22, 0.78, 0.83],
    'Robust, easily-won alignment plus control in a few hands; offense-dominance is contained by overseen, aligned systems. Very safe; agency still concentrated.', 0.5),
  cell('holds', 'easy', 'balanced', 'concentrated', 'yes', 'yes', [0.94, 0.27, 0.8, 0.86],
    'Robust alignment + control, concentrated, no sharp offense/defense tilt: about as safe as a concentrated world gets, agency aside.', 0.5),
  cell('holds', 'easy', 'defense', 'concentrated', 'yes', 'yes', [0.95, 0.3, 0.8, 0.9],
    'Alignment is solved and deployed before catastrophe; a small set of actors field aligned, controllable superintelligence and defense dominates, so the order is stable. Vast value is realized, though power is concentrated, so human agency is mediated by the controlling few.', 0.5),
  cell('holds', 'easy', 'offense', 'diffuse', 'yes', 'yes', [0.55, 0.77, 0.15, 0.6],
    'Robust alignment is widely shared, but offense-dominance plus proliferation still leaves deliberate-misuse risk that monitoring only partly catches. Free and mostly safe.', 0.45),
  cell('holds', 'easy', 'balanced', 'diffuse', 'yes', 'yes', [0.76, 0.82, 0.45, 0.74],
    'Robust, widely-shared alignment + control, balanced offense/defense, distributed: a free and prosperous multipolar world.', 0.45),
  cell('holds', 'easy', 'defense', 'diffuse', 'yes', 'yes', [0.92, 0.87, 0.65, 0.88],
    'Robust, widely-shared alignment plus control, distributed, defense-dominant: a free and richly flourishing world; about as good as a hard-takeoff-risk timeline gets.', 0.5),

  // (yes, no) — same shape, a notch below for the missing control backstop.
  cell('holds', 'easy', 'offense', 'concentrated', 'yes', 'no', [0.88, 0.2, 0.72, 0.8],
    'Robustly aligned ASI in a few hands without a control layer; alignment carries us through offense-dominant friction. Safe; agency concentrated.', 0.45),
  cell('holds', 'easy', 'balanced', 'concentrated', 'yes', 'no', [0.9, 0.24, 0.76, 0.83],
    'Robust alignment, concentrated, no control backstop, no decisive offense/defense tilt: safe and prosperous, agency thin.', 0.45),
  cell('holds', 'easy', 'defense', 'concentrated', 'yes', 'no', [0.93, 0.3, 0.78, 0.87],
    'Robust alignment, defense-dominant, concentrated, no leash needed: very safe, future steered by the few.', 0.45),
  cell('holds', 'easy', 'offense', 'diffuse', 'yes', 'no', [0.47, 0.74, 0.06, 0.55],
    'Robust alignment everywhere but no control layer and offense-dominant: free, with a real tail of unchecked deliberate misuse.', 0.4),
  cell('holds', 'easy', 'balanced', 'diffuse', 'yes', 'no', [0.7, 0.8, 0.4, 0.7],
    'Robust, widely-shared alignment, distributed, balanced offense/defense, no leash: a free and prosperous world with a modest misuse tail.', 0.45),
  cell('holds', 'easy', 'defense', 'diffuse', 'yes', 'no', [0.89, 0.85, 0.6, 0.85],
    'Robust, distributed alignment in a defense-dominant world; no control layer needed: free and flourishing.', 0.45),

  // ==========================================================================
  // GROUP 4 — orthogonality HOLDS, tractability NEAR-IMPOSSIBLE, alignment = YES.
  // The heroic-but-fragile case: a near-impossible problem somehow solved and
  // deployed in time yields a narrow, brittle solution. Reuse Group 1's (yes, *)
  // arguments shifted DOWN ~[0.07, 0.03, 0.08, 0.10] for that fragility.
  // ==========================================================================

  // (yes, no)
  cell('holds', 'nearImpossible', 'offense', 'concentrated', 'yes', 'no', [0.78, 0.15, 0.6, 0.66],
    'A near-impossible problem is somehow aligned and deployed by a few, but the solution is fragile and narrow; offense-dominant friction and no control backstop keep it tense. Safe-ish, agency concentrated.'),
  cell('holds', 'nearImpossible', 'balanced', 'concentrated', 'yes', 'no', [0.81, 0.19, 0.64, 0.7],
    'A fragile, hard-won alignment in a few hands, no decisive offense/defense tilt, no control backstop: safe but brittle, agency thin.'),
  cell('holds', 'nearImpossible', 'defense', 'concentrated', 'yes', 'no', [0.85, 0.25, 0.68, 0.75],
    'Fragile but real alignment, defense-dominant, concentrated: very safe despite the brittleness; the future is steered by the few.'),
  cell('holds', 'nearImpossible', 'offense', 'diffuse', 'yes', 'no', [0.35, 0.69, -0.06, 0.4],
    'A fragile alignment solution distributed widely with no control layer under offense-dominance: free but precarious, brittleness plus misuse risk pulling it toward danger.'),
  cell('holds', 'nearImpossible', 'balanced', 'diffuse', 'yes', 'no', [0.59, 0.75, 0.27, 0.56],
    'Fragile distributed alignment, balanced offense/defense, no leash: free and mostly good but carrying real tail risk from the narrow solution.'),
  cell('holds', 'nearImpossible', 'defense', 'diffuse', 'yes', 'no', [0.8, 0.8, 0.47, 0.73],
    'Fragile but distributed alignment in a defense-dominant world: free and largely flourishing, the brittleness mattering less when no one can defect to ruin.'),

  // (yes, yes) — the control layer compensates for the fragile solution.
  cell('holds', 'nearImpossible', 'offense', 'concentrated', 'yes', 'yes', [0.83, 0.17, 0.67, 0.7],
    'Fragile hard-won alignment plus a control layer in a few hands; control compensates for the brittleness under offense-dominance. Safe, agency concentrated.'),
  cell('holds', 'nearImpossible', 'balanced', 'concentrated', 'yes', 'yes', [0.85, 0.22, 0.7, 0.73],
    'Fragile alignment plus control, concentrated, no sharp tilt: safe, the leash covering the narrow solution; agency thin.'),
  cell('holds', 'nearImpossible', 'defense', 'concentrated', 'yes', 'yes', [0.88, 0.27, 0.72, 0.78],
    'Fragile alignment plus control, defense-dominant, concentrated: very safe and steady; agency rests with the few.'),
  cell('holds', 'nearImpossible', 'offense', 'diffuse', 'yes', 'yes', [0.43, 0.72, 0.02, 0.45],
    'Fragile distributed alignment with a control layer under offense-dominance: control offsets brittleness and misuse risk; free and survivable but tense.'),
  cell('holds', 'nearImpossible', 'balanced', 'diffuse', 'yes', 'yes', [0.65, 0.77, 0.32, 0.6],
    'Fragile distributed alignment plus control, balanced: a free, largely safe multipolar world, the leash covering the narrow solution.'),
  cell('holds', 'nearImpossible', 'defense', 'diffuse', 'yes', 'yes', [0.83, 0.82, 0.52, 0.75],
    'Fragile distributed alignment plus control, defense-dominant: free and flourishing; brittleness scarcely matters when no actor can defect to ruin.'),

  // ==========================================================================
  // GROUP 5 — orthogonality HOLDS, tractability EASY, alignment = NO.
  // The tragic own-goal: an easy problem left undeployed (race / coordination
  // failure). Easy-to-align systems are more LEGIBLE, so vs. Group 1's hard (no, *)
  // analogues, doom is marginally less total (+~[0.05, 0.03, 0.05, 0.05]) and the
  // control leash is more robust (+~[0.10, 0.03, 0.10, 0.10]).
  // ==========================================================================

  // (no, no) — DOOM, marginally softened: the misalignment is milder / more correctable.
  cell('holds', 'easy', 'offense', 'concentrated', 'no', 'no', [-0.9, -0.89, -0.45, -0.9],
    'Alignment was easy but fumbled (a race / coordination own-goal) and left uncontained; one milder-but-misaligned ASI still takes over, marginally less total than the hard case, still a complete loss of control.', 0.6),
  cell('holds', 'easy', 'balanced', 'concentrated', 'no', 'no', [-0.9, -0.89, -0.43, -0.9],
    'Easy-but-undeployed alignment, uncontained, concentrated: a correctable misalignment we failed to correct; near-total loss, a touch less severe than the hard case.', 0.6),
  cell('holds', 'easy', 'defense', 'concentrated', 'no', 'no', [-0.88, -0.87, -0.4, -0.88],
    'Easy alignment fumbled and uncontained, defense-dominant: human defenses do not stop the milder misaligned ASI acting from within. Catastrophic, marginally softened.', 0.58),
  cell('holds', 'easy', 'offense', 'diffuse', 'no', 'no', [-0.91, -0.89, -0.5, -0.91],
    'Easy alignment fumbled across many proliferated, uncontained systems under offense-dominance: chaotic and near-total, though milder misalignment slightly limits the worst.', 0.6),
  cell('holds', 'easy', 'balanced', 'diffuse', 'no', 'no', [-0.9, -0.89, -0.47, -0.9],
    'Easy-but-undeployed alignment, proliferated and uncontained: near-total loss; the human balance is moot and milder misalignment only marginally helps.', 0.6),
  cell('holds', 'easy', 'defense', 'diffuse', 'no', 'no', [-0.89, -0.87, -0.45, -0.89],
    'Easy alignment fumbled, proliferated, uncontained, defense-dominant: the milder misaligned systems still overwhelm human defenses. Catastrophic, slightly softened.', 0.58),

  // (no, yes) — CONTROL-MUDDLE, but legible systems make the leash more robust.
  cell('holds', 'easy', 'offense', 'concentrated', 'no', 'yes', [0.4, -0.27, -0.1, 0.2],
    'Easy-to-align (hence legible) systems left unaligned but leashed in a few hands; legibility makes control robust, yet offense-dominance and concentrated power keep it tense and tyranny-prone.'),
  cell('holds', 'easy', 'balanced', 'concentrated', 'no', 'yes', [0.55, -0.17, 0.05, 0.3],
    'Legible, leashed systems in a few hands, no sharp tilt: a fairly robust containment, but concentrated power over them invites autocracy.'),
  cell('holds', 'easy', 'defense', 'concentrated', 'no', 'yes', [0.7, -0.07, 0.2, 0.4],
    'Legible, leashed systems, defense-dominant, concentrated: robust containment and stable, though power stays concentrated.'),
  cell('holds', 'easy', 'offense', 'diffuse', 'no', 'yes', [-0.8, 0.33, -0.3, -0.7],
    'Everyone holds leashed systems that are easy-to-align (so the leash is robust), but offense-dominant proliferation still hands a determined defector the veto; better than the hard-tractability nihilist ending, yet still grim.', 0.5),
  cell('holds', 'easy', 'balanced', 'diffuse', 'no', 'yes', [0.0, 0.63, 0.1, 0.1],
    'Legible, leashed systems everywhere, balanced offense/defense: a far steadier knife-edge than the hard case; control is robust because the systems are legible. Free.'),
  cell('holds', 'easy', 'defense', 'diffuse', 'no', 'yes', [0.7, 0.83, 0.4, 0.6],
    'Legible, leashed systems, distributed, defense-dominant: robust containment plus a stabilizing balance, a free, survivable, prosperous world.'),

  // FAILS branch: all 72 cells (24 combos × 3 tractabilities) generated from failsTable above.
  ...failsCells,
];

// ============================================================================
//  TAKEOFF EXPANSION — derive the fast/medium/slow variants of every base cell.
// ----------------------------------------------------------------------------
// The 144 baseCells above are the MEDIUM-takeoff anchor. Takeoff's effect is not
// uniform — it depends on which corner of the space we're in, so we classify each
// base scenario and apply a reasoned delta for fast vs. slow. Rationale per corner:
//
//  DOOM   (holds, not aligned, not controlled): an uncontained misaligned ASI wins
//         either way, so takeoff barely moves the near-floor endpoint. Fast → swift,
//         total, slightly less drawn-out suffering; slow → a sliver more warning but
//         more prolonged harm.
//  CONTROL (holds, not aligned, but leashed): takeoff matters MOST here. The leash's
//         robustness tracks how much time control had to mature, and fast takeoff
//         concentrates power abruptly. Fast → brittle leash, power grab; slow →
//         sturdier, more distributed containment.
//  ALIGNED (holds, aligned in time): conditional on success, fast takeoff forces a
//         narrow, concentrated rollout (agency↓); slow lets the solution be verified,
//         broadened and shared (agency↑, flourishing↑).
//  BENIGN  (orthogonality fails): the AI is benign regardless; takeoff sets only how
//         steady the handover is. Fast → abrupt, disorienting (agency↓); slow →
//         gradual and legible.
// ============================================================================
// Corner + classifyCorner live in corners.ts (shared with the archetype evaluator
// and the doc scripts). Base cells always carry the three gate factors, so the
// classification is total here.
const cornerOf = (s: Scenario): Corner => classifyCorner(s)!;

// Delta applied to the medium [survival, agency, suffering, flourishing] tuple.
const takeoffDelta: Record<Corner, { fast: ValueTuple; slow: ValueTuple }> = {
  doom:    { fast: [-0.02, 0.0, 0.04, -0.01], slow: [0.03, 0.01, -0.05, 0.02] },
  control: { fast: [-0.18, -0.12, -0.12, -0.12], slow: [0.12, 0.08, 0.1, 0.1] },
  aligned: { fast: [-0.05, -0.12, -0.05, -0.08], slow: [0.04, 0.1, 0.04, 0.08] },
  benign:  { fast: [-0.03, -0.1, -0.05, -0.06], slow: [0.03, 0.08, 0.04, 0.05] },
};

const takeoffClause: Record<Corner, { fast: string; slow: string }> = {
  doom: {
    fast: 'Fast takeoff makes the misaligned takeover swift and total; nothing has time to bite.',
    slow: 'Slow takeoff drags the collapse out: more warning, but more prolonged harm.',
  },
  control: {
    fast: 'Fast takeoff means the leash was improvised under extreme time pressure as capability concentrated abruptly, making it far more brittle.',
    slow: 'Slow takeoff let control techniques mature and spread before the jump, yielding a sturdier, more distributed leash.',
  },
  aligned: {
    fast: 'Fast takeoff forced the aligned solution to be fielded under pressure by whoever crossed first, narrower and more concentrated.',
    slow: 'Slow takeoff let alignment be verified, broadened and widely shared before the jump.',
  },
  benign: {
    fast: 'Even a benign handover is abrupt under fast takeoff; institutions have no time to adapt.',
    slow: 'Slow takeoff makes the benign handover gradual and legible enough for institutions to absorb.',
  },
};

const clamp1 = (x: number): number => Math.max(-1, Math.min(1, x));

function shiftTuple(base: ValueTuple, delta: ValueTuple): ValueTuple {
  return [clamp1(base[0] + delta[0]), clamp1(base[1] + delta[1]), clamp1(base[2] + delta[2]), clamp1(base[3] + delta[3])];
}

/** Expand one medium-anchor cell into its fast/medium/slow variants. */
function expandTakeoff(base: CachedCell): CachedCell[] {
  const corner = cornerOf(base.scenario);
  const { survival, agency, suffering, flourishing } = base.outcome.value;
  const medium: ValueTuple = [survival, agency, suffering, flourishing];
  const baseConf = base.outcome.confidence ?? 0.4;
  const derivedConf = Math.max(0.25, baseConf - 0.05); // derived variants are a touch less certain
  const make = (takeoff: string, [s, a, su, f]: ValueTuple, narrative: string, confidence: number): CachedCell => ({
    scenario: { ...base.scenario, takeoff },
    outcome: { narrative, value: { survival: s, agency: a, suffering: su, flourishing: f }, confidence },
  });
  return [
    make('fast', shiftTuple(medium, takeoffDelta[corner].fast), `${base.outcome.narrative} ${takeoffClause[corner].fast}`, derivedConf),
    make('medium', medium, base.outcome.narrative, baseConf),
    make('slow', shiftTuple(medium, takeoffDelta[corner].slow), `${base.outcome.narrative} ${takeoffClause[corner].slow}`, derivedConf),
  ];
}

// Coordination's direct value delta. Its BIG effect is on the ODDS of alignment/control
// (the causal model), not on the value of an already-specified world, so the direct
// benefit — collective restraint buying a little survival / suffering-safety — is modest
// and régime-independent.
//
// The AGENCY term, though, is a genuine INTERACTION with power concentration: it's the
// concentration × coordination effect a marginal tornado hides. Who-holds-power is only
// live outside the doom corner (a misaligned takeover moots who held power beforehand):
//   • concentrated + regime → the concentrated power is CHECKED / accountable → agency RECOVERS
//   • concentrated + none   → unchecked concentration (the anchor) — no recovery
//   • diffuse      + regime → a regime centralizes an otherwise distributed world → agency DIPS
// So a governance regime is agency-POSITIVE exactly where power is concentrated (it converts
// lock-in into accountable stewardship) and mildly agency-negative where power is already
// diffuse. This is what makes power concentration *matter conditionally* on governance.
const coordinationBenefit: ValueTuple = [0.06, 0, 0.05, 0.02]; // survival / suffering / flourishing only

function coordinationAgencyShift(corner: Corner, power: string): number {
  if (corner === 'doom') return 0; // who held power is moot once a misaligned ASI takes over
  return power === 'concentrated' ? 0.16 : -0.06;
}

/** Expand one cell into its coordination = {none, regime} variants. */
function expandCoordination(base: CachedCell): CachedCell[] {
  const corner = cornerOf(base.scenario);
  const power = base.scenario.powerConcentration;
  const { survival, agency, suffering, flourishing } = base.outcome.value;
  const tuple: ValueTuple = [survival, agency, suffering, flourishing];
  const conf = base.outcome.confidence ?? 0.4;
  const regimeDelta: ValueTuple = [
    coordinationBenefit[0],
    coordinationAgencyShift(corner, power),
    coordinationBenefit[2],
    coordinationBenefit[3],
  ];
  const regimeClause =
    corner === 'doom'
      ? 'A standing coordination regime came too late to change a misaligned takeover.'
      : power === 'concentrated'
        ? 'A standing coordination regime makes the concentrated power accountable: collective restraint that checks the lock-in.'
        : 'A standing coordination regime adds collective restraint, at a measure of centralization over an otherwise distributed world.';
  const make = (coordination: string, [s, a, su, f]: ValueTuple, narrative: string): CachedCell => ({
    scenario: { ...base.scenario, coordination },
    outcome: { narrative, value: { survival: s, agency: a, suffering: su, flourishing: f }, confidence: conf },
  });
  return [
    make('none', tuple, base.outcome.narrative),
    make('regime', shiftTuple(tuple, regimeDelta), `${base.outcome.narrative} ${regimeClause}`),
  ];
}

// Deception's effect is the whole point of the factor and is CORNER-DEPENDENT. In a
// CONTROL world the defection DOMINATES: the leash was watching a mask, so once the
// system defects every prior consideration (the leash, concentration, coordination) is
// void — we're in an uncontained misaligned-ASI takeover, i.e. the DOOM outcome. So the
// deceptive variant of a control cell takes the value of its DOOM SIBLING (the same
// scenario with alignment-in-time = no, control = no, at the same takeoff and
// coordination), plus the same small shift a deceptive doom cell gets.
// alignment-in-time = yes means the fielded ASI is GENUINELY aligned, so deception does
// not collapse an ALIGNED world; its bearing there is mostly on the odds of getting one
// (the causal model), plus a small value cost for a solution won against scheming
// systems. It barely moves an already-DOOMED world and is moot under a BENIGN attractor.
const deceptionDelta: Record<'doom' | 'aligned' | 'benign', ValueTuple> = {
  doom: [-0.03, 0.0, -0.03, -0.02],
  aligned: [-0.06, -0.02, -0.04, -0.05],
  benign: [0.0, 0.0, 0.02, 0.0],
};
const deceptionClause: Record<Corner, string> = {
  doom: 'Deceptive alignment barely changes an already-lost world.',
  control: 'And because the system was deceptively aligned, the control regime was watching a mask; the leash slips exactly when it matters, and the contained system escapes.',
  aligned: 'Alignment was won against systems that scheme by default, so the solution passed adversarial verification but carries a narrower margin.',
  benign: 'Deception is moot: orthogonality fails, so the capable systems are benign rather than scheming.',
};

const tupleOf = (c: CachedCell): ValueTuple => {
  const { survival, agency, suffering, flourishing } = c.outcome.value;
  return [survival, agency, suffering, flourishing];
};
const scenarioKey = (s: Scenario): string =>
  Object.entries(s)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('|');

/** Expand one cell into its deception = {faithful, deceptive} variants. `doomValue`
 *  looks up the value of a scenario's doom sibling at the same expansion stage. */
function expandDeception(base: CachedCell, doomValue: (s: Scenario) => ValueTuple): CachedCell[] {
  const corner = cornerOf(base.scenario);
  const tuple = tupleOf(base);
  const conf = base.outcome.confidence ?? 0.4;
  const make = (deception: string, [s, a, su, f]: ValueTuple, narrative: string): CachedCell => ({
    scenario: { ...base.scenario, deception },
    outcome: { narrative, value: { survival: s, agency: a, suffering: su, flourishing: f }, confidence: conf },
  });
  const deceptive =
    corner === 'control'
      ? shiftTuple(doomValue(base.scenario), deceptionDelta.doom)
      : shiftTuple(tuple, deceptionDelta[corner]);
  return [
    make('faithful', tuple, base.outcome.narrative),
    make('deceptive', deceptive, `${base.outcome.narrative} ${deceptionClause[corner]}`),
  ];
}

// Takeover severity applies wherever a misaligned takeover actually HAPPENS
// (isTakeover): the DOOM corner always, and the deceptive variants of CONTROL
// (valued as their doom sibling — same takeover, same question). It is moot in
// benign, aligned and faithful control worlds (no takeover), where both states share
// the cell unchanged. Subjugation lifts survival well above the
// extinction band (humanity persists, at the system's sufferance) while agency stays
// floored — this is the "alive but bad" band many stated views put real mass on.
const severityDelta: ValueTuple = [0.65, -0.02, 0.08, 0.08];
const severityClause: Record<StateOf<'takeoverSeverity'>, string> = {
  extinction: ' The takeover ends in extermination: the system has no further use for us.',
  subjugation:
    ' The takeover ends in subjugation rather than extermination: humanity persists, permanently disempowered, at the system’s sufferance.',
};

const EXTINCTION_SUFFERING_FLOOR = -0.25;

function expandSeverity(base: CachedCell): CachedCell[] {
  const takeover = isTakeover(base.scenario);
  const { survival, agency, suffering, flourishing } = base.outcome.value;
  const tuple: ValueTuple = [survival, agency, suffering, flourishing];
  const conf = base.outcome.confidence ?? 0.4;
  const make = (takeoverSeverity: string, [s, a, su, f]: ValueTuple, narrative: string, confidence: number): CachedCell => ({
    scenario: { ...base.scenario, takeoverSeverity },
    outcome: { narrative, value: { survival: s, agency: a, suffering: su, flourishing: f }, confidence },
  });
  if (!takeover) {
    // No takeover to grade: both states share the cell verbatim.
    return [
      make('extinction', tuple, base.outcome.narrative, conf),
      make('subjugation', tuple, base.outcome.narrative, conf),
    ];
  }
  // With nobody left, survival carries the loss; suffering keeps only the takeover
  // itself and the tail risk of suffering minds created afterwards.
  const extinct: ValueTuple = [survival, agency, Math.max(suffering, EXTINCTION_SUFFERING_FLOOR), flourishing];
  return [
    make('extinction', extinct, `${base.outcome.narrative}${severityClause.extinction}`, conf),
    make('subjugation', shiftTuple(tuple, severityDelta), `${base.outcome.narrative}${severityClause.subjugation}`, Math.max(0.25, conf - 0.05)),
  ];
}

// The full 3,456-cell space:
// base × {fast,medium,slow} × {none,regime} × {faithful,deceptive} × {extinction,subjugation}.
const preDeception: CachedCell[] = baseCells.flatMap(expandTakeoff).flatMap(expandCoordination);
const preDeceptionByKey = new Map(preDeception.map((c) => [scenarioKey(c.scenario), c]));
const doomSiblingValue = (s: Scenario): ValueTuple => {
  const sibling = preDeceptionByKey.get(scenarioKey({ ...s, alignmentInTime: 'no', controlDeployed: 'no' }));
  if (!sibling) throw new Error(`no doom sibling for ${scenarioKey(s)}`);
  return tupleOf(sibling);
};
const cachedOutcomes: CachedCell[] = preDeception
  .flatMap((c) => expandDeception(c, doomSiblingValue))
  .flatMap(expandSeverity);

// Actions push influenceable factors toward a target state. Objective factors are
// off-limits by construction. Deltas are content-typed: a towardState that doesn't
// belong to its factor is a compile error.
//
// An action's `magnitude` is the share of the remaining gap one comparable unit of
// effort closes on its target (p → p + m·(1 − p)). The sizes are judgement calls about
// how readily each lever yields to effort; there is no cost term.
const PUSH = {
  // Known techniques; an adoption problem that money and mandates can buy.
  standardizeControl: 0.3,
  // Empirical work with fast feedback and room to absorb people.
  fundOversight: 0.2,
  fundEvals: 0.2,
  // The best-funded area, so the marginal unit buys less.
  fundInterp: 0.15,
  // A policy lever with strong commercial opposition.
  openFrontier: 0.15,
  // Few people can do it, and money converts to progress slowly.
  fundTheory: 0.1,
  // Needs many states to agree; one actor's share is small.
  computeGovernance: 0.1,
};
type KnownActionDelta = {
  [F in KnownFactorId]: Omit<ActionDelta, 'factor' | 'towardState'> & { factor: F; towardState: StateOf<F> };
}[KnownFactorId];
type KnownAction = Omit<Action, 'deltas'> & { deltas: KnownActionDelta[] };

const actions: KnownAction[] = [
  // ── the four alignment research bets ──
  // Each moves its research area's maturity; the payoff reaches alignment-in-time
  // through that factor's rule, GATED by the matching objective belief — so the
  // ranking answers "which research direction is the best marginal buy given what
  // you believe about the problem".
  {
    id: 'fundInterp',
    label: 'Fund interpretability research',
    description:
      'Push mechanistic interpretability toward maturity: feature dictionaries, audits, internals-based deception detection. Pays off in worlds where cognition is legible.',
    deltas: [],
    subDeltas: [{ subfactor: 'interpResearch', towardState: 'mature', magnitude: PUSH.fundInterp }],
  },
  {
    id: 'fundOversight',
    label: 'Fund scalable oversight',
    description:
      'Push debate, weak-to-strong and process supervision toward production use. Pays off in worlds where weaker judges can hold stronger systems.',
    deltas: [],
    subDeltas: [{ subfactor: 'oversightResearch', towardState: 'mature', magnitude: PUSH.fundOversight }],
  },
  {
    id: 'fundTheory',
    label: 'Fund agent foundations & guarantees',
    description:
      'Push formal alignment theory: corrigibility, ELK, provable safety. Matters most exactly in the worlds where empirical iteration fails.',
    deltas: [],
    subDeltas: [{ subfactor: 'theoryResearch', towardState: 'mature', magnitude: PUSH.fundTheory }],
  },
  {
    id: 'fundEvals',
    label: 'Fund evals & model organisms',
    description:
      'Push the science of catching misalignment: dangerous-capability evals, model organisms, deception detection. The tripwire everything else consumes; pays off most where deception is the default.',
    deltas: [],
    subDeltas: [{ subfactor: 'evalsResearch', towardState: 'mature', magnitude: PUSH.fundEvals }],
  },
  {
    id: 'standardizeControl',
    label: 'Standardize AI control',
    description:
      'Develop and mandate control/monitoring techniques across frontier deployments. Defensive acceleration (d/acc) lands here too: offense/defense balance is an objective fact no action moves, so building defensive technology shows up as realized control.',
    deltas: [{ factor: 'controlDeployed', towardState: 'yes', magnitude: PUSH.standardizeControl }],
  },
  {
    id: 'computeGovernance',
    label: 'Compute-governance / coordination regime',
    description:
      'International coordination on frontier compute. Pushes toward a coordination regime, which buys time for alignment and control and tilts toward a more concentrated, governable frontier (all three follow from the regime through the causal model).',
    deltas: [{ factor: 'coordination', towardState: 'regime', magnitude: PUSH.computeGovernance }],
  },
  {
    id: 'openFrontier',
    label: 'Broaden frontier access (open-source / antitrust)',
    description:
      'Open weights, antitrust, and broad compute access push capability toward a diffuse, many-hands frontier, trading the governability of a concentrated frontier for distributed agency and resistance to lock-in. The opposite lever, concentrating the governable frontier, rides along with a coordination regime (see compute-governance).',
    deltas: [{ factor: 'powerConcentration', towardState: 'diffuse', magnitude: PUSH.openFrontier }],
  },
];

export const dataset: Dataset = {
  name: 'AI Safety Possibility-Space Explorer',
  factors,
  subfactors: alignmentSubfactors,
  causal: causalModel,
  subBaseline: alignmentSubBaseline,
  valueDimensions,
  actions,
  baselineCredences,
  defaultWeights,
  linearBaseline,
  linearContributions,
  cachedOutcomes,
  scenarioThreads,
};
