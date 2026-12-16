# AI Safety Possibility-Space Explorer

An interactive tool for exploring the AI-safety possibility space. Set your credences over a handful
of key questions, watch them combine into a probability distribution over futures, see the expected
value, and find the maximum-EV action to take now.

> **Note.** All AI-safety content (factors, probabilities, outcomes, weights) is authored
> content — considered estimates meant to be argued with and refined, not locked-in claims.
> See [`docs/DESIGN.md`](docs/DESIGN.md) §5 and §9 for the model and the design decisions
> behind it, and edit [`src/model/dataset.ts`](src/model/dataset.ts) to refine it.

## Quick start

```bash
pnpm install
pnpm dev        # http://localhost:5173
pnpm test       # engine unit tests + full-tree render smoke test
pnpm build      # static bundle in dist/ (GitHub Pages ready)
```

## What it does

- **Beliefs panel** — sliders for each factor's states, grouped by the three factor *kinds*
  (objective / contingent / influenceable, a spectrum of how much leverage we have). For
  non-objective factors the slider is a forecast of the state *at ASI onset*; for objective ones it's
  your confidence a timeless property holds. Some factors are **computed from their causes** by a
  causal model (tractability, alignment in time, control, power concentration); drag one to set its
  base rate yourself, and it still responds to its causes. "How these factors connect" draws the
  graph. Pin any factor to collapse it. Adjust the value-dimension weights. Two factors carry an
  **alignment deep dive**: expandable subfactor sliders (interpretability legibility, value
  specification, corrigibility, oversight scalability + four research-area forecasts) that feed
  tractability and alignment-in-time as causes, each with its own "read more" page.
- **Landscape** — the outcome distribution (probability mass over the value axis) and a
  parallel-coordinates view of the whole N-dimensional scenario space.
- **Actions** — actions ranked by EV gain (the max-EV action), each scored as an intervention on
  the causal model, and for any action the conditions under which it is the best lever.
- **Factors** — a sensitivity tornado colored by factor kind: green = where to act, gold = where
  forecasting has the most value of information, grey = where situational awareness matters. Below
  it, *"under what conditions is choice X favorable?"*: pick any factor as a hypothetical lever
  (e.g. open-source → diffuse vs concentrated); get the net verdict, the share of likely futures that
  favor it, a crux tornado of which other factor flips the verdict, a two-way map, and a
  belief-threshold sweep (*"favorable as long as your credence in X exceeds Y%"*).
- **Scenarios** — sortable table of every scenario with its probability, value, and (where authored)
  hand-reasoned narrative.
- **Evaluators** (dev only: `ASI_DEV=true pnpm dev`, which also shows the evaluator picker) — the *model ladder*: each value model's RMS divergence from the hand-reasoned
  surface, plus a scatter against any model you pick. The residuals decompose the surface — and show
  it's **gated, not additive** (see [`docs/MODEL.md`](docs/MODEL.md)).

## Architecture

Three cleanly separated modules with one-directional dependencies
(`shell → viz`, `shell → engine → model`):

```
src/
├── model/    # the data store — pure content (factors, odds, outcomes, actions). No logic.
├── engine/   # pure math — enumeration, the causal model, evaluators, EV, actions, sensitivity. Tested.
├── viz/      # the N-dim visualization library — presentational SVG/MUI components, props in.
└── shell/    # the UI wrapper — MUI theme, layout, controls, Zustand state, engine↔viz wiring.
```

The evaluator is a **pluggable interface** ([`src/engine/evaluators/`](src/engine/evaluators)). Four
selectable models across two families: two least-squares *fitted* models (additive and
additive-plus-pairwise), a *logical-gate* model, and the *cached / hand-reasoned* surface
they're measured against. Comparing them is the point — their divergence is the research signal for
how the factors actually relate. (A crude hand-set *linear* model is kept only as the internal
fallback for un-authored cells; it's not offered in the picker.) See [`docs/MODEL.md`](docs/MODEL.md)
for the findings and [`AGENTS.md`](AGENTS.md) for how to extend the model.

## Tech

Vite + React + TypeScript + MUI v6, Zustand for state, Vitest for tests. The visualizations are
dependency-free SVG. Builds to a static bundle.

## Deployment

[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) builds and deploys to GitHub Pages when
run by hand (`workflow_dispatch`); its push trigger is commented out until the repo is public. In the
repo settings, set **Pages → Source → GitHub Actions**. The Vite
`base` is relative (`./`), so it works under any `https://<user>.github.io/<repo>/` path without
configuration.

## License

Copyright © 2026 Kevin Kredit.

Licensed under the [MIT License](LICENSE). You are free to use, share, modify, and build on this
project — including all authored content (factors, odds, outcomes, narratives) — for any purpose,
including commercially and in closed-source derivatives, provided you retain the copyright notice
and attribution to this repository.
