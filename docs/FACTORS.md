# Factor candidates — what to add next, and what not to

A standing analysis of the factor set: what's in the model now, what could be added,
and how likely each candidate is to *earn its place*. **Nothing here is implemented
yet** — adding a factor is a deliberate, costly change (see §3). This doc exists so
that decision is made on purpose, not by reflex.

Companion to [`DESIGN.md`](DESIGN.md) §5 (which proposed the starting set and a
bench) and [`MODEL.md`](MODEL.md) (which shows the space is *gated* — relevant
below, because a new factor is only useful if it opens a new gate or meaningfully
modulates one).

---

## 1. The current set (10 factors → 3,456 scenarios)

| # | Factor | Kind | States | Role |
|---|--------|------|:---:|------|
| 1 | Orthogonality | objective | 2 | top gate: benign-attractor vs misalignment-default |
| 2 | Alignment tractability | objective | 3 | difficulty in principle |
| 3 | Offense/defense balance | objective | 3 | does one defector end everyone |
| 4 | Takeoff speed | contingent | 3 | calendar time to react; a cause of 5–7 |
| 5 | Power concentration | influenceable | 2 | few actors vs proliferated |
| 6 | Alignment solved in time | influenceable | 2 | gate: did we field aligned ASI |
| 7 | Control deployed | influenceable | 2 | gate: is a misaligned system leashed |
| 8 | Coordination regime | influenceable | 2 | upstream cause: buys time for 6 & 7 (added — §2/§4) |
| 9 | Deceptive alignment | objective | 2 | gates whether CONTROL (7) can be trusted (added — §2/§4) |
| 10 | Takeover severity | objective | 2 | in takeover worlds: extermination vs subjugation — the "alive but bad" band (added) |

Each factor also carries a scholarly **background** — the debate, the named
positions, and curated reading (accessible entry points first, then primary
sources) — in [`src/model/factorBackground.ts`](../src/model/factorBackground.ts),
surfaced via the "learn more" (📖) modal next to each slider. When you add or revise
a factor, keep its background in sync (the checklist in `AGENTS.md` points at it).

**Kind mix:** 5 objective, 4 influenceable, 1 contingent. (Power concentration is
influenceable *in principle*: antitrust, open-source policy and compute licensing all
push on it, and how much leverage one really has is left to the slider and the causal
model rather than baked into the taxonomy. Takeoff speed is the contingent one: how
the technology scales sets part of it, and investment, compute supply and policy set
the rest.) Adding deception (#9)
made the control gate honest — it's what lets a control-pessimist's stated p(doom)
be reproduced by the model (see [`MODEL.md`](MODEL.md) and the preset calibration).
The three factors setting the logical archetype (1, 6, 7) are well-chosen; deception
now splits each archetype in two (eleven régimes in the `archetype` evaluator, with takeover severity). *All else equal, a new influenceable or contingent factor is worth
more than a new objective one* — but deception earned its objective slot by changing
the *meaning* of an existing gate rather than adding an independent pull.

**Power concentration (5) is sign-split.** Concentration buys survival and suffering
safety and costs agency, and it is moot in the doom corner (a misaligned takeover moots
who held power). Under the default weights a concentrated frontier scores better, so
*Broaden frontier access* is the one action that lowers EV; measured on **agency** alone
the sign flips and the same action ranks first (see [`FINDINGS.md`](FINDINGS.md) §7). The
value surface also carries a **power-concentration × coordination** interaction: a
governance regime checks concentrated power (agency recovers) but centralizes an
already-diffuse world (agency dips) — governance changes what concentration *means*.
The "measure by" selector on the *Factors* tornado surfaces this per dimension.

---

## 1.5 The alignment sub-layer (added): decomposition without space cost

The standing request to "model alignment in more detail" is now resolved by a
**two-layer belief model** rather than new first-class factors: eight subfactors
(4 objective — interpretability legibility, value specification, corrigibility
basin, oversight scalability; 4 influenceable research areas — interp, scalable
oversight, agent foundations, evals) live in the belief layer as **causes** of
`tractability` and `alignment-in-time` in the causal model (docs/MODEL.md §6,
[`src/model/alignment.ts`](../src/model/alignment.ts)). They carry sliders,
backgrounds, preset credences, actions and tornado rows — everything a factor has —
at **zero scenario-space cost**. This is now the default pattern for refining an
existing factor; reserve first-class factors for genuinely new gates.

## 2. Candidate factors, ranked by expected usefulness

Usefulness = (opens or modulates a gate) × (fills an under-represented kind) ×
(independent of existing factors) ÷ (scenario-space cost). Verdicts are judgment calls
and arguable.

| Candidate | Kind | States | Verdict | One-line reason |
|-----------|------|:---:|:---:|-----------------|
| **Coordination regime achieved** | influenceable | 2 | ✅ **Added** | Now factor #8 — fills the influenceable gap; `computeGovernance` targets it; a cause of 6 & 7 in the causal model |
| **Deceptive alignment / sharp left turn** | objective | 2 | ✅ **Added** | Factor #9 — gates whether deployed control can be trusted; corner-dependent value (CONTROL takes its DOOM sibling's value, ALIGNED takes a small penalty). Closed the control-pessimist p(doom) gap |
| **Competitive race pressure** | contingent | 2–3 | **Med-High** | Fills the contingent gap; drives whether 6 & 7 land in time |
| **Warning shot occurs** | contingent | 2 | **Medium** | A real driver of response, but acts *through* 6/7 — maybe a sub-belief feeding their rules, not a factor |
| **Timeline to ASI** | objective | 3 | **Low-Med** | Largely collinear with takeoff speed |
| **Multipolar vs singleton** | contingent | 2 | **Low** | Substantially redundant with power concentration |
| **Whose values / alignment target** | influenceable | 2–3 | **Low-Med** | Better captured by the *agency* value dimension than a new axis |
| **Compute / hardware overhang** | objective | 2 | **Low** | Subsumed by takeoff speed; adds objective weight we don't need |

### The three worth seriously considering

**Deceptive alignment / sharp left turn** *(objective, 2: `deceptive` / `faithful`)* — ✅ **shipped as factor #9.**
The model used to treat "control deployed = yes" as straightforwardly reducing risk.
But the central reason control might *fail* is a system that behaves under evaluation
and defects once decisively capable. It's now explicit, with a **corner-dependent**
value delta (`expandDeception`): a `deceptive` CONTROL world takes the value of its DOOM
sibling (the leash watched a mask), a `deceptive` ALIGNED world takes only a small penalty,
and DOOM/BENIGN barely move. Deception's bearing on whether alignment is genuinely solved is
probabilistic (a modifier in alignment-in-time's causal rule), not a value delta.
This was the missing parameter behind the stated-vs-model p(doom) gap — a
control-pessimist with high deception credence (e.g. Kokotajlo) now sees their doom
mass rise toward their stated number. Cost: ×2 → 1,728 scenarios.

**Coordination regime achieved** *(influenceable, 2: `regime` / `none`)* — ✅ **shipped as factor #8.**
`computeGovernance` now targets it directly; its small direct value delta is mixed
(collective restraint vs. centralization), and its real leverage is upstream — it
raises the odds of alignment-in-time and control-deployed as a cause of both in the
causal model (viewable under "How these factors connect"). Space
doubled 432 → 864; the cached cells were extended with a régime-independent delta
(`expandCoordination`) rather than re-authored.

**Competitive race pressure** *(contingent, 2–3: `cooperative` / `racing` / `all-out`)*.
There are no contingent factors today (power concentration moved to influenceable), so
this would be the first — race intensity is a distinct situational fact (you can have a
concentrated *and* cooperative frontier, or
a concentrated cutthroat one). It's a primary driver of whether alignment/control are
fielded in time, and it pairs naturally with the coordination factor as its mirror.
Risk: partial overlap with takeoff (fast takeoff intensifies racing); manage it by making
takeoff one of its causes in the causal model rather than by dropping it.

### The ones to *not* add (and why that's the useful conclusion)

- **Timeline to ASI** and **compute overhang** are mostly **takeoff speed in
  disguise** — they'd add collinear objective dimensions that inflate the space
  without opening a new gate. The fitted-pairwise residual ([`MODEL.md`](MODEL.md))
  would absorb them as near-duplicate main effects.
- **Multipolar vs singleton** is **power concentration** under another name.
- **Whose values** is real but is a refinement of the **agency** value dimension, not
  a probability factor — model it there.
- **Warning shot** is a *cause* of the influenceable factors moving, not a value
  determinant in itself. It's a better fit as a **cause in the causal model** (a
  sub-belief feeding their rules, or an action's enabling condition) than as a factor
  that multiplies the whole space.

The general lesson: several "obvious" factors are either redundant with an existing
one, or belong in the **value dimensions**, the **causal model's rules**, or the **actions**
rather than as a new axis. The scenario space is the most expensive place to put a
new idea.

---

## 3. The cost discipline

Every factor multiplies the scenario space by its state count, and every authored
cell must keep up (see [`AGENTS.md`](../AGENTS.md) and the `expandTakeoff` machinery
in `dataset.ts`):

| Action | Scenarios | Hand-authored cells to keep coverage |
|--------|----------:|-------------------------------------:|
| today (10 factors) | 3,456 | 3,456 |
| + one binary factor | 3,456 | 3,456 |
| + one 3-state factor | 5,184 | 5,184 |

The engine handles any size; the **authored content** is the bottleneck. Three
disciplines keep this sane:

1. **Prefer binary.** A 3-state factor costs 50% more than a binary one for often
   marginal resolution. The hard ≤3 cap is a ceiling, not a target.
2. **Lean on the anchor-plus-delta pattern.** New factors should, where possible, be
   added the way takeoff was: author the surface over the *core* factors, then derive
   the new factor's variants with a reasoned, gate-dependent delta — not a fresh
   hand-authored cell per scenario (this is how coordination was added).
3. **Pin by default.** A newly added factor can ship pinned to its modal state, so
   the default view stays smaller and the new dimension is opt-in for exploration.

---

## 4. Recommendation

1. **Coordination regime** (influenceable, binary) — ✅ **done** (factor #8). Gave the
   governance action a target and rebalanced the kinds.
2. **Deceptive alignment** (objective, binary) — ✅ **done** (factor #9). Made the
   control gate honest and closed the control-pessimist p(doom) gap.

I would still **defer** competitive race pressure to a later step and model
warning-shots / timeline as **causes in the causal model**, not factors. Space is now 3,456; further
factors should clear a high bar (a new gate or gate-modulator, not another pull).

The cheaper win from here is to **re-reason the high-residual cells**
the `archetype` model flags ([`MODEL.md`](MODEL.md) §3) — improving the existing 3,456
sharpens every model on the ladder at zero space cost.
