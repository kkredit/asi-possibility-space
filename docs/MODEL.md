# The mathematical model

This note describes what the tool is actually computing, and what we've learned
about the *shape* of the AI-safety possibility space by fitting several models to
the hand-reasoned outcomes. It is the conceptual companion to
[`DESIGN.md`](DESIGN.md) (which fixes the *content*) and to the engine code in
[`src/engine/`](../src/engine).

> **Status:** the findings below are computed from the dataset in
> [`src/model/dataset.ts`](../src/model/dataset.ts). The *method* is the durable
> contribution; the specific residual numbers move whenever the hand-reasoned cells are
> re-authored. Re-run `pnpm test` — the model-ladder assertions in
> [`fit.test.ts`](../src/engine/fit.test.ts) pin the ordering.

---

## 1. There are two models, not one

A "future" is a scenario `s` — one state assigned to every factor. Everything the
tool surfaces is built from two independent functions over scenarios:

| | Question | Maps | Built from |
|---|---|---|---|
| **Probability model** | How likely is this world? | `s → P(s)` | the **causal model** (§4–5) |
| **Value model** | How good is this world? | `s → V(s)` (a value vector) | the **evaluators** (§2–3) |

The headline `EV = Σ_s P(s)·scalarize(V(s), weights)` multiplies them. They are
genuinely separate concerns and improve on separate axes — conflating them is the
most common way to muddle the analysis. **The causal model is the probability
model; the evaluators are the value model.** They are not alternatives to each
other.

---

## 2. The value model is a *family* of evaluators

An evaluator maps a scenario to an outcome `{ narrative, value }`. We ship five,
spanning two model families, and the whole point is to **compare** them — their
divergence from the hand-reasoned surface is the research signal.

**Additive family** — `V(s) = baseline + Σ contributions`:
- **`linear`** — hand-set coefficients. Deliberately crude, and so poor it's no longer
  offered in the picker — it survives only as the internal fallback for un-authored
  cells. Still shown below as the analytical "before fitting" baseline.
- **`fitted`** — the *same additive form*, but coefficients solved by least squares
  against the hand-reasoned cells (ridge-regularised, [`fit.ts`](../src/engine/fit.ts)).
- **`fitted + pairwise`** — adds an indicator for every pair of factor-states, so it
  can represent any two-way interaction.

**Gating family** — `V(s) = f(logical classification of s)`:
- **`archetype` ("Logical gates")** — classify `s` into one of eleven régimes by
  hard logical gates (the four archetypes × deceptive/faithful, with takeover régimes
  further split by severity), predict that régime's mean value. Eleven buckets,
  forty-four data-derived numbers, zero hand-tuning.

**Reference:**
- **`cached`** — the hand-reasoned surface itself, authored one scenario at a time.
  Every other model is measured against it.

---

## 3. The model ladder — what we learned

Fit each model to the same hand-reasoned cells and measure the **RMS divergence**
from cached over all 3,456 scenarios, in value-vector space (each dimension is in
`[-1, 1]`, so the RMS is in value-units and weight-independent):

| Model | Free params | RMS to cached | What its residual *is* |
|---|---:|---:|---|
| `linear` (hand-set)¹ | 24 | **0.569** | bad coefficients **+** non-linearity (conflated) |
| `fitted` (additive) | 24 | **0.340** | **irreducible non-linearity** — what no sum-of-factors can express |
| `fitted + pairwise` | 261 | **0.151** | **the best fit** — two-way interaction captured, leaving the higher-order régime gating |
| `archetype` (11 régimes) | 44 | **0.172** | close behind at a fraction of the parameters — only within-régime modulation left |
| `cached` | — | 0 | (the reference) |

¹ `linear` is the analytical baseline only; it's not selectable in the UI ladder (it
was too crude to be worth picking) — the picker shows `fitted`, `archetype`, and
`fitted + pairwise` against `cached`.

Three things fall out of this ladder:

1. **About 40% of the hand-set model's error was just bad coefficients.**
   `linear → fitted` drops the RMS from 0.569 to 0.340 with no change in form. So
   when you look at the cached-vs-linear scatter, much of the spread is *not*
   evidence of non-linearity — it's the hand-picked numbers being suboptimal. The
   fitted model is the honest foil.

2. **The space is substantially non-linear, and much of that is pairwise.** The
   best possible additive model still sits 0.340 from cached; adding two-way terms
   roughly halves that (to 0.151). Survival, agency and the rest really do depend
   on *combinations* of factors, not a sum of independent pulls.

3. **The space is substantially *gated*, and gating is nearly as good as pairwise at a fraction of the cost.**
   The `archetype` model (0.172, just 44 data-derived numbers) beats the best
   additive model (0.340) and trails only the 261-parameter pairwise model (0.151). It works by
   classifying each scenario into one of **eleven logical régimes** — the four
   archetypes (benign / aligned / control / doom) split by whether **deception**
   holds, with the takeover régimes further split by **takeover severity**
   (extermination vs subjugation) — and predicting that régime's mean. *Which régime you're in* dominates *how
   much each factor adds*. The sharpest structure is a **régime collapse**: a deceptive
   CONTROL world takes the DOOM sibling's value (the leash was on a masked system). That
   is a higher-order (3-way+) gate an additive-plus-pairwise model can only smear across
   coefficients, but an 11-régime classifier captures compactly — though the pairwise
   fit, with far more parameters, still fits slightly better. (A smaller, deliberate two-way term also lives here: **power concentration ×
   coordination** — a governance regime makes concentrated power accountable, so its
   agency effect flips sign on the power state.)

### The gates

The `archetype` evaluator reads four factors and ignores the rest — three set the
archetype, and deception splits each archetype in two:

```
BENIGN   orthogonality fails                        → capable systems are benign anyway
ALIGNED  holds ∧ alignment-in-time = yes            → we fielded aligned ASI
CONTROL  holds ∧ ¬aligned ∧ control deployed        → misaligned but leashed
DOOM     holds ∧ ¬aligned ∧ ¬control                → uncontained misaligned ASI
         × { deceptive | faithful }                 → does the leash / verification hold?
         × { extinction | subjugation }             → in takeover régimes: does the winner
                                                      exterminate us, or keep us — alive but bad?
```

This mirrors the structure the hand-reasoning already used (the
`DOOM`/`CONTROL`/`ALIGNED`/`BENIGN` sub-arguments documented in `dataset.ts`). The
fact that *recovering it statistically* comes within reach of the 261-parameter pairwise fit is
the model confirming the narrative's own logic.

### What this means for the tool

- The `fitted` evaluator is the right **null model**: divergence from *it* (not from
  hand-`linear`) is real non-linearity worth investigating.
- The `archetype` residual (0.172) localises *within-régime* variation — once you
  know the gate (including deception and takeover severity), what's left is the secondary modulation
  (offense/defense balance, power concentration, takeoff, coordination) the means
  average over. Those are the cells most worth re-reasoning carefully.
- The next evaluator worth building is a **gated-additive hybrid**: classify by the
  eleven régimes, then fit a small additive model *within* each. Since the archetype
  already nearly matches pairwise, this would chip at the within-régime residual — accurate
  *and* interpretable.

---

## 4. The probability model: one causal model

Every factor is either a **root**, read from its slider, or a **child**, computed by
one rule from its causes. The rules live in `dataset.causal`
([`src/model/causal.ts`](../src/model/causal.ts)); the engine is
[`causal.ts`](../src/engine/causal.ts). The alignment deep dive's eight sub-beliefs
(§6) are causes too, and are summed out exactly. Writing `u` for a combination of
sub-belief states:

```
P(s) = ∏_{roots r} credence[r, s_r] · Σ_u P(u) · ∏_{children k} P(s_k | causes of k in s, u)
```

The implemented graph:

```
  roots (your sliders):  takeoff   coordination   deception   orthogonality  offenseDefense  takeoverSeverity
  sub-beliefs:           4 objective (the problem)   4 research areas (the effort)

  objective sub-beliefs ──difficulty CPT──► tractability ──────────┐
  research areas × their gates ───────────────────────────────────┼──► alignmentInTime
  takeoff, coordination, deception, orthogonality ────────────────┘
  takeoff, coordination, tractability ──► controlDeployed
  takeoff, coordination ──► powerConcentration
```

- **Alignment in time** is a race against the calendar (a fast takeoff cuts the
  odds, a slow one raises them), gated by difficulty (tractability) and by which
  research bets mature against which open gates (§6). A coordination regime buys
  time. A deceptive default has to be beaten, so it cuts the odds of a *genuine*
  solve; `alignmentInTime = yes` means the fielded ASI is genuinely aligned. If
  orthogonality fails, capability tends to bring good values with it, so the odds
  rise (×3).
- **Control deployed** takes calendar time to stand up (takeoff) and a regime
  mandates and accelerates it. It shares alignment's technical difficulty, less
  steeply (tractability): the presets' stated control tracks their stated alignment
  closely, and adding this cause halves the rule's error against them (mean 0.15 →
  0.08). It is deliberately not caused by deception: control
  is designed for untrusted systems, so deception does not make *deploying* it less
  likely. It voids its *effectiveness*, which the value surface prices in (a
  deceptive control world takes its doom sibling's value).
- **Power concentration** follows a fast takeoff (a decisive first-mover advantage)
  and, more weakly, a coordination regime (it concentrates the governable frontier).
- **Offense/defense and takeover severity** have no children. They act only
  through the value surface.

Each `gatedOdds` rule is `odds(yes) = baseOdds × ∏ research terms × ∏ modifiers`,
evaluated per world; tractability's rule is a table. The multipliers are fixed
content; alignment's `baseOdds` was fitted to the presets' stated views with every
multiplier held fixed. At the default beliefs the model computes tractability
≈ {easy .26, hard .54, near-impossible .20}, alignment in time ≈ .67, control
≈ .63 and concentrated power ≈ .51; the headline EV is **+0.240** and p(doom)
**23.8%**. [`causal.test.ts`](../src/engine/causal.test.ts) checks that the rules
form a DAG in order, that the joint is a distribution whose roots carry their
credences, and that children respond to their causes.

The graph is viewable in the UI: "How these factors connect ↗" in the Beliefs panel
opens a layered diagram ([`CausalDiagram`](../src/viz/CausalDiagram.tsx)), roots on
top, arrows from cause to effect, each node's rationale on hover.

---

## 5. Sliders, overrides, pins, actions and the tornado

**Sliders.** A root's slider is its prior. A computed factor's slider shows the
marginal its rule gives. Dragging it sets a **tilt** (`solveTilt`) that lands the
marginal where you put it. For the binary children the tilt is a base-rate override,
one odds multiplier: the factor keeps responding to its causes, so a later change to
takeoff still moves an overridden alignment-in-time. For tractability the tilt is
evidence about the level: the deep-dive beliefs that would explain it become more
likely, so the research gates that read those beliefs move with it.
"Use computed" drops the override. Presets and `#beliefs=` links load their stated
computed factors as overrides (`statedWorld`, `sharedWorld`); unstated ones are
left to the model.

**Hypotheticals.** The threshold sweeps and the research actions need the joint for
beliefs other than the current ones. `reviseJoint` builds it from the current world:
changed roots and sub-beliefs flow through the rules with the tilts held fixed, and
a computed factor whose own credence changed is re-tilted to that level. This is
what dragging the slider would do.

**Pins condition.** `analyze` renormalizes the pinned distribution to sum to 1, so a
pinned EV or p(doom) reads as "given the pins" (a conditional mean), not a
mass-weighted slice. Pinning is learning: every correlated factor updates, causes
and effects alike.

**Actions intervene.** Pushing a coordination regime into place does not make
takeoff slower; it moves only what coordination causes. A factor push is a *partial
intervention* ([`intervene.ts`](../src/engine/intervene.ts)): the mixture
`(1 − λ)·P + λ·Σ_x e(x)·P_do(x)` with the smallest `λ` that produces the shift, where
`P_do(x)` keeps the factor's non-descendants as they were and lets its descendants
respond. For the usual push (one state up, the others scaled down) this is "with
chance `λ = m / (1 − p)` the push succeeds and forces the target state". Each action
has its own push strength, the share of the remaining gap one comparable unit of
effort closes (`PUSH` in `dataset.ts`, 0.10 to 0.30, with the reasoning beside each).
The research
bets push sub-beliefs instead, which flow through the rules. No action targets an
objective factor, and no action target has an objective descendant, so actions
never move the facts.

**The tornado** answers a different question per kind. An *objective* factor is
learned: the tornado conditions on each state, and its **stake** is the expected size
of the EV revision on finding out, `Σ p(state)·|EV(state) − EV now|` (value of
information). A wide range you are already 95% sure about is worth little. An
*influenceable* or *contingent* factor is moved: the tornado intervenes
(`doJoint`), and its stake is the gain still available, `EV(best) − EV now`, on the
same footing as the action ranking. Rows are ranked by stake. Sub-beliefs are roots,
so learning one and moving one are the same computation.

**Outcome bands** (p(doom), disempowerment, flourishing) are thresholds on the
hand-reasoned surface, so they always read the cached evaluator, whichever evaluator
drives the EV.

---

## 6. The alignment sub-layer: a two-layer belief model

"How hard is alignment?" and "do we solve it in time?" are too coarse to argue with
productively, but promoting their internal structure to first-class factors would
multiply the scenario space (to about 1.7 million cells) past what the hand-reasoned
surface and the conditions views can carry. The resolution is a **two-layer belief model**
([`src/model/alignment.ts`](../src/model/alignment.ts)): eight **subfactors** live in
the belief layer, with sliders, backgrounds, preset credences, actions and tornado
rows, and act as causes in the tractability and alignment-in-time rules instead of
entering the space.

```
OBJECTIVE (the problem)                    INFLUENCEABLE (the effort)
  interpLegibility   ──────gates──────►  interpResearch
  oversightScaling   ──────gates──────►  oversightResearch
  corrigibility  ─┬─────────gates─────►  theoryResearch
  valueSpec      ─┘
  deception (main factor) ────gates───►  evalsResearch

     │ difficulty CPT                        │ gated odds ×  ◄─── tractability
     ▼                                       ▼                    (difficulty modifier)
  tractability                           alignmentInTime = yes
```

The two rules:

- **`tractability`** — a difficulty CPT: each objective sub-state contributes
  authored difficulty points; the total maps to a `{easy, hard, nearImpossible}`
  distribution per combo (36 rows, generated, completeness-checked).
- **`alignmentInTime`** — gated odds: `odds(yes) = baseOdds × ∏ multiplier(area
  maturity, gate state) × modifier(tractability) × modifiers(takeoff, coordination,
  deception)`, per world. The multipliers are the design's backbone: **a research
  bet pays off only in worlds where its objective gate is open** (mature
  interpretability against opaque cognition is ≈ neutral; nascent theory in an
  anti-natural-corrigibility world is catastrophic). The tractability modifier
  (near-impossible cuts the odds a hundredfold) carries a doomer's sub-beliefs
  through the problem into the race.

Consequences:

- The research actions are **four gated bets** (interp / oversight / theory / evals),
  so the Actions tab answers *which research direction is the best marginal buy
  given what you believe about the problem*. At baseline interpretability leads the
  four, with compute governance close behind it overall, and every bet improves EV
  in every objective world ([`RESEARCH-PRIORITIES.md`](RESEARCH-PRIORITIES.md)).
- Presets carry sourced sub-credences whose *confidence* is calibrated against each
  preset's stated top-level numbers (accuracy-damped sharpening: well-sourced
  positions barely move, vaguely-sourced ones are pinned by what the entity states).
  A preset loads its stated tractability and alignment-in-time as overrides, so the
  headline always shows the stated view. Without the overrides the model's own read
  of the deep dive tracks the stated numbers closely, extremes included:
  Yampolskiy's deep dive computes near-impossible ≈ 0.98 and alignment-in-time
  ≈ 0.01 against his stated 0.99 / 0.01. The largest tractability gaps (Kokotajlo,
  Sutskever) share one shape: stated hard-but-doable numbers vs pessimistic specific
  positions on oversight/corrigibility. `presets.test.ts` pins the tolerances.

---

## 7. Where the value of this framing lands

The two-model split tells you which lever to pull when the EV "feels wrong":

- **The ranking of futures is wrong** → it's the **value model**. Switch to `fitted`
  to rule out bad coefficients; if the `archetype` and `cached` models disagree with
  it sharply on a high-probability cell, re-reason that cell.
- **The *weight* on futures is wrong** → it's the **probability model**. Check the
  causal model's rules and the computed marginals (and any overrides you set); a
  surprising EV often traces to an unconstrained corner getting too much mass.

Keeping these separate is what lets the sensitivity tornado mean something: it
varies `P` (conditioning on objective factors, intervening on the rest) while
holding `V` fixed, so a big swing is always attributable to one side of the model.
