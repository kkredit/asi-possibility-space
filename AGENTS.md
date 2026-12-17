# AGENTS.md

Contributor guide for **ASI Possibility Space** — an interactive AI-safety
possibility-space explorer. Read this before changing code.

## Orientation

You set **credences** over a handful of AI-safety **factors** (orthogonality,
alignment tractability, takeoff speed, …). The engine enumerates the full
cross-product of factor states and weights it with one **causal model** (some
factors are set by your sliders, the rest follow from their causes) into a
probability **distribution over futures**,
scores each future on four **value dimensions** (survival, agency, suffering,
flourishing), and collapses that to a scalar **expected value (EV)**. From the
same machinery it computes a **sensitivity tornado** ("where to act" vs. "value of
information" vs. "situational awareness", keyed to factor *kind*), ranks
**actions** by their EV gain, and lets you **compare evaluators**: the
hand-reasoned surface against two least-squares *fitted* models and a logical-gate
model.
Their divergence (the "model ladder") is the research signal; see
[`docs/MODEL.md`](docs/MODEL.md).

For the product framing read [`README.md`](README.md); for the design rationale
and open questions read [`docs/DESIGN.md`](docs/DESIGN.md). This file does not
repeat them — it tells you how to change things safely.

## Commands

Package manager is **pnpm** (`pnpm@10.33.0`). Scripts from
[`package.json`](package.json):

```bash
pnpm install        # install deps
pnpm dev            # vite dev server → http://localhost:5173
pnpm test           # vitest run (engine math + presets + full-tree smoke render)
pnpm test:watch     # vitest in watch mode
pnpm typecheck      # tsc -b --noEmit
pnpm build          # tsc -b && vite build → static bundle in dist/
pnpm preview        # serve the built bundle
```

There is **no lint script** and no ESLint config — `pnpm typecheck` is the static
gate. **`pnpm test` must pass before you commit.** CI also runs `pnpm test` and
`pnpm build` (see Gotchas).

## Architecture & the import-boundary rule

One-directional layering: **`model → engine → viz/shell`** (`shell` wires
`engine ↔ viz`). The boundaries are load-bearing — keep them clean:

| Layer | Path | Contains | Rule |
|-------|------|----------|------|
| `model/` | `src/model/` | Pure content: factors, states, credences, weights, outcomes, the causal model's rules, actions, presets, and the `Dataset` types. | **No logic, no React.** Data and type declarations only. |
| `engine/` | `src/engine/` | Pure math: enumeration, the causal model's joint, interventions, evaluators, EV, actions, sensitivity, conditions. | **React-free and fully unit-tested.** Imports only `@model`. |
| `viz/` | `src/viz/` | Presentational React (dependency-free SVG + MUI). | **Props in, no logic, no `@engine` import.** Dumb components. |
| `shell/` | `src/shell/` | App shell: MUI theme, layout, controls, Zustand store; calls the engine and feeds results to viz. | The only layer that orchestrates. |

Path aliases (defined in both [`vite.config.ts`](vite.config.ts) and
[`tsconfig.app.json`](tsconfig.app.json) — keep them in sync): `@model/`,
`@engine/`, `@viz/`, `@shell/`. The engine re-exports everything through
[`src/engine/index.ts`](src/engine/index.ts), so consumers import from
`@engine/index`.

### Slow calculations run in a worker

The Actions and Factors tabs and the preset list need calculations that take tens
to hundreds of milliseconds. They are defined as **jobs** in
[`src/shell/compute/jobs.ts`](src/shell/compute/jobs.ts): plain data in, plain data
out. [`useJob`](src/shell/compute/useJob.ts) runs a job in a web worker
([`worker.ts`](src/shell/compute/worker.ts)) and returns the last result with a
`pending` flag; a newer request for the same hook replaces a queued one, and the
break-even sweeps wait until the sliders have been still for a moment. Where there
is no worker (tests, server render, a worker that fails to load) the same jobs run
inline. The headline analysis stays on the main thread, so it follows a slider
frame by frame.

To add a slow calculation, add a job and call it with `useJob`. Its arguments and
result must survive `structuredClone`, so pass ids and belief data, never functions
or a `World`. `jobs.test.ts` checks this for every job.

## "I want to change the content" → edit `src/model/dataset.ts` ONLY

This is the most important rule. **All** AI-safety content lives in
[`src/model/dataset.ts`](src/model/dataset.ts): the factors, their states,
`baselineCredences`, `defaultWeights`, `linearBaseline` + `linearContributions`,
the hand-reasoned `cachedOutcomes`, and the `actions`. The engine
and UI are **content-agnostic** — they read the `Dataset` shape and render
whatever is there. To refine the model, you almost never touch `engine/` or
`shell/`; you edit `dataset.ts` and its siblings. (Belief *presets* — public figures' stated views
— live in [`src/model/presets.ts`](src/model/presets.ts); the causal model's rules,
`dataset.causal`, in [`src/model/causal.ts`](src/model/causal.ts).)

The shapes you'll edit are all in [`src/model/types.ts`](src/model/types.ts)
(content-agnostic vocabulary), and the **canonical factor/state ids** live in
[`src/model/ids.ts`](src/model/ids.ts) (`FACTOR_STATES`, and `SUBFACTOR_STATES`
for the alignment deep-dive). The content is typed against those ids, so adding a
factor, subfactor, or state in `ids.ts` ripples as **compile errors** through
everything that must keep up (factor defs, linear contributions, the causal
model's notes, backgrounds, every preset) — follow the errors and you can't forget
a touchpoint.

The **alignment sub-layer** (subfactor definitions, the difficulty CPT, the gated
research odds, baseline sub-credences) lives in [`src/model/alignment.ts`](src/model/alignment.ts);
`causal.ts` builds the tractability and alignment-in-time rules from it. Subfactors
are belief-layer citizens and causes in those two rules; the engine sums them out
exactly, so they never multiply the scenario space (docs/MODEL.md §6).

### Add or edit a factor

A `Factor` ([types.ts:46](src/model/types.ts)):

```ts
// ids.ts — the canonical id vocabulary (drives all the content typing):
takeoff: ['fast', 'medium', 'slow'],

// dataset.ts factorDefs — keyed by factor id, states keyed by state id:
takeoff: {
  label: 'Takeoff speed',
  kind: 'contingent',          // see below
  question: '…',
  description: '…',
  states: { fast: { label: 'Fast', blurb: '…' }, … },  // ≤ 3 states (all required)
}
```

- **≤ 3 states is a hard cap.** It keeps the scenario space small enough to
  enumerate *and* hand-author every cell (cacheability). Today's 10 factors give
  `2·3·3·3·2·2·2·2·2·2 = 3,456` scenarios; more states explode that combinatorially.
- The three `kind`s are the spine of the tool. (Full definition in
  [types.ts](src/model/types.ts) `FactorKind`.) A slider means a **timeless
  confidence** for objective factors but a **forecast of the state at ASI onset** for
  the rest — those variables are still in motion until the threshold.
  - **`objective`** — a timeless structural fact (the maths of intelligence, the
    physics of ASI conflict), true the same way in any universe. Unmovable; you only
    discover it, by research. High sensitivity = **value of information** (gold).
    Actions may **not** target objective factors.
  - **`contingent`** — a feature of the ASI-onset world we have *low* leverage over
    (driven mostly by exogenous forces). You mainly forecast and position for it;
    actions nudge it weakly. High sensitivity = **situational awareness** (grey).
  - **`influenceable`** — a feature of the ASI-onset world our choices have *high*
    leverage over. **Where actions chiefly attach** (green = "where to act").
  - ⚠️ Contingent vs. influenceable is a **leverage spectrum**, not "fact vs. choice"
    — both are forecasts of the world at the threshold; they differ only in how much
    our choices move them. Classify a factor `influenceable` when our choices
    dominate its outcome, `contingent` when exogenous forces do.

### baselineCredences

`baselineCredences` ([types.ts:358](src/model/types.ts)) is `Record<FactorId,
Record<StateId, number>>` over the **root** factors only. **Each factor's states
must sum to 1.** A computed factor (one with a causal rule) has no authored
default: its baseline is whatever its rule gives at the baseline roots and
sub-beliefs. `baselineWorld(dataset).credences` returns the full set, and the app
starts there. A test asserts total probability over all scenarios is 1; broken
sums will surface there.

### The cached / hand-reasoned cells

The cached evaluator's content is the cleverest part of `dataset.ts`. Don't author
all 3,456 cells by hand:

1. The **`cell(...)` helper** (in `dataset.ts`) builds one
   `CachedCell` over the **six** non-takeoff factors from a
   `[survival, agency, suffering, flourishing]` tuple plus a narrative.
2. **`failsTable`** (in `dataset.ts`) generates the
   orthogonality-`fails` branch from a compact table (when orthogonality fails the
   AI is benign regardless, so tractability is moot and the same value is emitted
   at all three tractability levels).
3. Together these produce **144 `baseCells`**,
   which are the **MEDIUM-takeoff anchor**.
4. **`expandTakeoff`** turns each
   medium-anchor cell into its `{fast, medium, slow}` variants: `medium` is the
   authored value **verbatim**; `fast`/`slow` are derived by adding a
   **corner-dependent delta** (`classifyCorner` from
   [`src/model/corners.ts`](src/model/corners.ts) → `doom`/`control`/`aligned`/
   `benign`, then `takeoffDelta` + `takeoffClause`). So takeoff's effect is
   reasoned per-corner, not assumed uniform.
5. **`expandCoordination`** then splits each cell into `{none, regime}` (a small
   régime-independent delta; coordination's real effect is on the *odds* of
   alignment/control, via the causal model).
6. **`expandDeception`** splits each into `{faithful, deceptive}` with a
   *corner-dependent* delta: a deceptive CONTROL world takes the value of its
   DOOM sibling (the leash watched a mask), a deceptive ALIGNED world takes only a small
   penalty, and DOOM/BENIGN barely move.
7. **`expandSeverity`** splits each into `{extinction, subjugation}`: in a takeover
   world (DOOM, and deceptive CONTROL) subjugation shifts survival well up and agency
   stays floored; everywhere else both states share the cell verbatim.
8. `cachedOutcomes = preDeception.flatMap(expandDeception).flatMap(expandSeverity)`,
   where `preDeception = baseCells.flatMap(expandTakeoff).flatMap(expandCoordination)`
   → **3,456 cells**, spanning all 10 factors. A test asserts this count and that
   every enumerated scenario is reasoned.

To re-author an outcome, edit the relevant `cell(...)`/`failsTable` entry (changes
its medium anchor and both derived variants), or adjust the `takeoffDelta` /
`takeoffClause` for a corner to change how takeoff speed moves things.

### The causal model

`dataset.causal` (built in [`src/model/causal.ts`](src/model/causal.ts); the
`CausalModel` / `CausalRule` shapes are in `types.ts`) is the one probability model.
It holds **one rule per child factor**; every factor without a rule is a **root**,
read from its slider. Today the children are `tractability`, `alignmentInTime`,
`controlDeployed` and `powerConcentration`. A rule is either:

- **`cpt`** — a table `P(child | sub-state combo)` over sub-beliefs (tractability's
  difficulty CPT), or
- **`gatedOdds`** — a binary child whose odds in each world are
  `baseOdds × ∏ research terms × ∏ modifiers`. A research term's multiplier depends
  on a research area's maturity *and* its gate's state; a modifier's on one factor's
  state (e.g. takeoff and coordination on control and power concentration).

Rules are ordered, and a rule may read the child of an earlier one (tractability
feeds alignment-in-time). The engine, [`src/engine/causal.ts`](src/engine/causal.ts),
builds the joint as roots × rules with the sub-beliefs summed out exactly
(`causalJoint`), and resolves a belief state into a `World` (every marginal plus the
joint): `baselineWorld` for the defaults, `statedWorld` for a preset or shared link,
`worldFor` for a full credence set, `buildWorld` for explicit tilts. `reviseJoint` /
`revisable` give the joint for hypothetical beliefs, which the threshold sweeps and
the research actions use.

A joint is a function of a scenario, and the ones the engine builds also carry
`dense()`: the same probabilities as a flat array in the order of
[`scenarioLayout`](src/engine/layout.ts). Marginals, interventions and the sweeps
read the array, which is what keeps them fast. A hand-written joint without `dense`
still works everywhere.

A **tilt** is an override on a child: when the user drags a computed factor's slider,
`solveTilt` reweights its rule so the marginal lands there. For an odds child it is a
base-rate shift and the factor still responds to its causes; for a table child
(tractability) it is evidence, so the sub-beliefs that explain the level shift with it. `impliedSubCredences` returns those shifted sub-beliefs, and the deep dive shows
them beside the stated ones. Presets and `#beliefs=` links load their stated
computed factors as tilts. To change the model's dependencies, edit the multipliers
and `baseOdds` in `causal.ts` (or the gated odds in `alignment.ts`) and keep
`causalModel.notes` in step; the Beliefs panel's "How these factors connect" dialog
draws the graph from the rules ([`CausalDiagram`](src/viz/CausalDiagram.tsx)).
[`causal.test.ts`](src/engine/causal.test.ts) checks the rule order, that children
respond to their causes, and the tilts. See docs/MODEL.md §4.

### Actions

`actions` (in `dataset.ts`, `Action` shape in `types.ts`) push probability mass
toward a target state. Each action's `magnitude` is the share of the remaining gap it
closes (`p → p + m·(1 − p)`), set per action in `PUSH` with its reasoning: how readily
that lever yields to a comparable unit of effort.

- **`deltas`** push factors. **They may target influenceable and contingent
  factors, never objective ones**, since those are timeless facts, not features of
  the world-to-come. They are applied as **interventions** (`actionJoint` →
  `shiftJoint` in [`intervene.ts`](src/engine/intervene.ts)): the push reaches what
  the factor causes and never its causes.
- **`subDeltas`** push sub-beliefs. The four research bets act only through these;
  the moved sub-beliefs flow through the causal rules with every tilt held fixed.

`rankActions` scores each action against the baseline joint; no cost term.

> ⚠️ **Adding a factor or extra states multiplies the scenario space** and will
> break the `3,456`-cell assumptions: you may need to re-author `baseCells`, extend
> `failsTable`, or rework `expandTakeoff`. The engine handles any space; the
> *authored content* is what has to keep up. Un-authored cells silently fall back
> to the linear evaluator (and are flagged as not-reasoned), so check the
> Evaluators tab after a change.

### Checklist: adding a new factor

Touchpoints, in order — all in `dataset.ts` unless noted. (The `coordination`
factor, commit history, is a complete worked example of every step.)

0. **`ids.ts`** — add the factor and its state ids to `FACTOR_STATES`. From here,
   steps 1, 3, 5, 7 and every preset's credences become **compile errors** until
   done — let `pnpm typecheck` walk you through the rest.
1. **`factorDefs`** — add the factor definition (≤ 3 states; pick the `kind`).
2. **`baselineCredences`** — if the factor is a root, add its prior; states **must
   sum to 1**. A computed factor gets no entry (its rule sets its baseline).
3. **`linearContributions`** — add per-state value contributions (use `{}` per state
   for a value-neutral factor whose effect is purely on probabilities).
4. **Cached cells** — extend the authoring pipeline so cells cover the new factor:
   add an `expand<Factor>(cell) => CachedCell[]` step (like `expandTakeoff` /
   `expandCoordination`) and chain it into `cachedOutcomes`. This multiplies the cell
   count. (Skip only if you accept a flagged linear fallback for the new dimension.)
5. **Causal model** (`causal.ts`) — add the factor's `notes` entry (compile-enforced).
   A root needs nothing more. A child needs a rule (a binary child is usually a
   `gatedOdds` rule with `modifiers`), placed after any rule whose child it reads. If
   the new factor causes existing children, add a modifier to their rules.
6. **`actions`** — point any relevant action at it (objective factors stay off-limits).
7. **`factorBackground.ts`** — add the factor's scholarly deep-dive (the "learn more"
   modal): a couple of `paragraphs` on the debate, the named `positions`, and ≥3
   `references` with at least one **accessible** entry point (`post`/`video`/`podcast`/
   `course`). A test (`factorBackground.test.ts`) enforces shape, https links, and the
   accessible on-ramp; verify new URLs actually resolve.
8. **Presets** (`presets.ts`) — every preset's `credences` must cover the factor, and
   `presets.test.ts` requires a `factors[id].note` for it. Use research-grounded
   credences and keep the notes and citations in sync. A preset's stated computed
   factors load as base-rate overrides (see `.claude/skills/preset-refresh/SKILL.md`).
9. **Tests** — update hardcoded counts (`engine.test` scenario/cell totals + the
   cross-product title + pinned count; `fit.test` `featureCount`/`sampleCount`) and add
   the new factor key to any literal scenario object (else its cached lookup falls back).
10. **Docs** — bump counts in this file, `docs/FACTORS.md` (move from candidate to
    added), `docs/MODEL.md` (ladder param counts + scenario count), README/DESIGN.
    Regenerate the generated docs: `pnpm exec vitest run --config scripts/findings.config.ts`.

Then `pnpm typecheck && pnpm test && pnpm build` must all pass.

## "I want to add an evaluator"

An `Evaluator` ([types.ts:131](src/model/types.ts)):

```ts
interface Evaluator {
  id: string;
  label: string;
  description: string;
  evaluate(scenario: Scenario, dataset: Dataset): Outcome | undefined;
}
```

Returning `undefined` means "no opinion on this cell." Steps:

1. Add a file under [`src/engine/evaluators/`](src/engine/evaluators). Four are
   user-selectable (listed in the `evaluators` array): `fitted.ts` (two least-squares
   fits — main effects and main+pairwise, both solved against the cached cells by
   [`src/engine/fit.ts`](src/engine/fit.ts)), `archetype.ts` (a domain-specific
   logical-gate model — classify into benign/aligned/control/doom, predict the
   group mean), and `cached.ts` (the hand-reasoned surface). A fifth, `linear.ts`
   (a crude hand-set additive model), is intentionally **not** in the registry — it
   exists only as the internal fallback for un-authored cells (cached/archetype defer
   to it; with all 3,456 cells authored it never actually fires).
2. Register it in [`src/engine/evaluators/index.ts`](src/engine/evaluators/index.ts):
   add it to the `evaluators` array (ordered most- to least-faithful);
   `getEvaluator(id)` resolves by id and falls back to `linearEvaluator`.
3. That's it for the UI — the Controls panel's evaluator dropdown auto-renders
   whatever is in the `evaluators` array, and the Evaluators tab measures each
   model's RMS divergence from cached (`evaluatorFit` in `analyze.ts`) for the
   model ladder.

Note the **cached evaluator falls back to linear** for un-authored cells (so its
surface is always defined), and `isReasoned(scenario, dataset)` reports whether a
cell was authored vs. fell back. The fitted models train only on reasoned cells.

## Testing conventions

- **Vitest**; tests live **next to the code** as `*.test.ts` / `*.test.tsx`
  (`include: ['src/**/*.test.{ts,tsx}']`).
- Coverage today:
  - [`src/engine/engine.test.ts`](src/engine/engine.test.ts) — enumeration,
    the joint (normalization, and that a fast takeoff concentrates power and a
    harder problem is solved in time less often), scalarization, the evaluators,
    actions, sensitivity, distribution, the alignment sub-layer, plus dataset
    integrity (no duplicate keys, valid ids, values in `[-1,1]`, all 3,456 cells
    authored).
  - [`src/engine/causal.test.ts`](src/engine/causal.test.ts) — the causal model:
    roots vs. children, children responding to their causes, base-rate overrides,
    and `worldFor` / `statedWorld` / `reviseJoint`.
  - [`src/engine/intervene.test.ts`](src/engine/intervene.test.ts) — `doJoint` /
    `shiftJoint` and actions as interventions (they never move an objective factor).
  - [`src/engine/conditions.test.ts`](src/engine/conditions.test.ts) — the
    conditional contrast, belief threshold, contrast grid and action conditions.
  - [`src/engine/fit.test.ts`](src/engine/fit.test.ts) — the linear solver, and
    that each rung of the model ladder fits the cached surface better than the
    last (hand-linear > fitted > fitted+pairwise in residual).
  - [`src/model/presets.test.ts`](src/model/presets.test.ts) — preset validity,
    each preset loading at its stated computed factors, and the doom-calibration
    bands.
  - [`src/model/factorBackground.test.ts`](src/model/factorBackground.test.ts) —
    background shape and links.
  - [`src/shell/store.test.ts`](src/shell/store.test.ts) and
    [`src/shell/urlBeliefs.test.ts`](src/shell/urlBeliefs.test.ts) — the belief
    store (sliders, overrides, presets, URL loading) and share-link encoding;
    [`src/shell/ogPreview.test.ts`](src/shell/ogPreview.test.ts) — preview cards.
  - [`src/shell/compute/jobs.test.ts`](src/shell/compute/jobs.test.ts) — the
    worker jobs: results that can cross to the worker, and agreement with the engine.
  - [`src/shell/smoke.test.tsx`](src/shell/smoke.test.tsx) — renders the **whole
    component tree** once via `renderToString` to catch engine↔viz wiring crashes
    a type-check can't see.
- **New engine math MUST get a test.** The engine is the trustworthy core; keep it
  that way. Content edits to `dataset.ts` should keep the integrity tests green
  (sums to 1, cells in range, 3,456 authored).

## Gotchas

- **Whose beliefs are on screen.** The store is in one of two modes
  (`beliefMode`): `custom`, the user's own beliefs, or `preset`, a lab's or
  figure's view. Loading a preset saves the user's own set (`own`) and
  `backToOwn` restores it; editing a preset makes the result the user's own and
  records where it started (`startedFrom`). The scrolling preset ticker is
  ambient and never changes the beliefs shown.

- **GitHub Pages auto-deploy is currently paused.** In
  [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) the `push`
  trigger is commented out; the workflow only runs on `workflow_dispatch`. It
  still runs `pnpm test` + `pnpm build` when dispatched. Re-enable by uncommenting
  the `push:` block (after the repo is public and Pages is enabled).
- **Vite `base: './'` (relative).** The static bundle works under any
  `https://<user>.github.io/<repo>/` path without hard-coding the repo name. Don't
  introduce client-side routing or absolute asset URLs — the app uses tab
  navigation, not a router.
- **URL state lives in the hash**: `#preset=<id>` (a known preset), `#tab=<slug>`
  (active tab), `#page=about|resources|disclaimers` (the top-level pages — still no client-side
  router; pages follow the same hash pattern), and `#beliefs=<base64url>` — a full
  CUSTOM belief set (credences, sub-credences, weights, and which computed factors
  carry a hand-set override) compactly encoded in
  [`src/shell/urlBeliefs.ts`](src/shell/urlBeliefs.ts) (schema version 2) and minted
  by the Beliefs panel's "Copy link" button. On load, overridden computed factors
  are held at their encoded level and the rest are recomputed (`sharedWorld`). All SSR-safe; `beliefs=` takes precedence over
  `preset=` on load, schema-mismatched payloads are ignored, and manual edits
  clear whichever share param no longer matches.
- **Scenario threads.** Named published futures (e.g. AI 2040's plans) mapped onto
  the scenario space, in [`src/model/scenarioThreads.ts`](src/model/scenarioThreads.ts)
  and highlighted on the Scenarios tab. The publishing entity is an `org`-category
  preset. See [`docs/SCENARIO-THREADS.md`](docs/SCENARIO-THREADS.md).
- **Social link previews.** `index.html` has OG/Twitter meta + a general
  `public/og-banner.png` (regenerate: `pnpm exec vitest run --config scripts/og.config.ts`).
  Per-beliefs preview cards are built and tested in
  [`src/shell/ogPreview.ts`](src/shell/ogPreview.ts) but DORMANT — they need a
  function-capable host (unfurlers can't see the `#beliefs=` hash on static Pages).
  See [`docs/SOCIAL-PREVIEW.md`](docs/SOCIAL-PREVIEW.md).
- Keep the `@…/*` path aliases identical in `vite.config.ts` and
  `tsconfig.app.json` — they're declared in two places.

## Don't

- Don't put logic or React in `model/`, or import `@engine` from `viz/`.
- Don't hand-author all 3,456 cached cells — use `cell` / `failsTable` /
  `expandTakeoff`.
- Don't target objective factors with actions.
- Don't commit with failing tests.
