import type {
  Credences,
  Dataset,
  Derivation,
  StateId,
  SubCredences,
  Subfactor,
} from '@model/types';

/**
 * The belief-layer sub-model: subfactors don't enter the scenario space; instead
 * each `Derivation` computes a parent factor's credences from the sub-beliefs.
 * Everything downstream (analyze, couplings, Bayes-net raking) is unchanged —
 * derived parents are just marginals like any other.
 */

/** Enumerate all state-combos of the given subfactors (same shape as scenarios). */
function subCombos(subs: Subfactor[]): Record<string, StateId>[] {
  let combos: Record<string, StateId>[] = [{}];
  for (const s of subs) {
    const next: Record<string, StateId>[] = [];
    for (const partial of combos) {
      for (const st of s.states) next.push({ ...partial, [s.id]: st.id });
    }
    combos = next;
  }
  return combos;
}

/** P(combo) under independent sub-credences. */
function comboProb(combo: Record<string, StateId>, sub: SubCredences): number {
  let p = 1;
  for (const id of Object.keys(combo)) p *= sub[id]?.[combo[id]] ?? 0;
  return p;
}

/** Apply one derivation to produce the parent factor's credence distribution. */
export function deriveFactor(
  derivation: Derivation,
  dataset: Dataset,
  subCredences: SubCredences,
  credences: Credences,
): Record<StateId, number> {
  if (derivation.kind === 'cpt') {
    const subs = derivation.parents.map((id) => dataset.subfactors!.find((s) => s.id === id)!);
    const out: Record<StateId, number> = {};
    for (const combo of subCombos(subs)) {
      const p = comboProb(combo, subCredences);
      if (p === 0) continue;
      const key = derivation.parents.map((id) => combo[id]).join('|');
      const row = derivation.cpt[key];
      if (!row) continue;
      for (const st of Object.keys(row)) out[st] = (out[st] ?? 0) + p * row[st];
    }
    // Rows are distributions and combo mass sums to 1, so this is ≈1 already.
    const total = Object.values(out).reduce((a, b) => a + b, 0);
    if (total > 0) for (const st of Object.keys(out)) out[st] /= total;
    return out;
  }

  // gatedOdds: P(yes) = E[ σ(baseOdds × ∏ multipliers) ], the expectation taken over
  // the JOINT of every belief the multipliers read. Averaging the multipliers first
  // and converting once would overstate P(yes): odds → probability is concave, so a
  // 20% chance of a near-zero multiplier costs far more than its share of the mean.
  //
  // The beliefs: each term's area and gate, plus each modifier factor. A modifier
  // factor that is itself CPT-derived (tractability) is read from its CPT row for
  // the current sub-combo, so it stays correlated with the gates that share its
  // parents; any other factor is read from the credences, independently.
  const cptFor = new Map(
    (dataset.derivations ?? []).flatMap((d) => (d.kind === 'cpt' ? [[d.factor, d] as const] : [])),
  );
  const derivedMods = (derivation.modifiers ?? []).filter((m) => cptFor.has(m.factor));
  const plainMods = (derivation.modifiers ?? []).filter((m) => !cptFor.has(m.factor));

  /** Independent variables to enumerate: `sub:<id>` or `factor:<id>` → distribution. */
  const vars = new Map<string, Record<StateId, number>>();
  const addSub = (id: string) => vars.set(`sub:${id}`, subCredences[id] ?? {});
  const addFactor = (id: string) => vars.set(`factor:${id}`, credences[id] ?? {});
  for (const term of derivation.terms) {
    addSub(term.area);
    if (term.gateIsFactor) addFactor(term.gate);
    else addSub(term.gate);
  }
  for (const m of plainMods) addFactor(m.factor);
  for (const m of derivedMods) for (const parent of cptFor.get(m.factor)!.parents) addSub(parent);

  const names = [...vars.keys()];
  const assigned: Record<string, StateId> = {};
  let yesMass = 0;
  let mass = 0;

  const leaf = (weight: number) => {
    let odds = derivation.baseOdds;
    for (const term of derivation.terms) {
      const gate = assigned[`${term.gateIsFactor ? 'factor' : 'sub'}:${term.gate}`];
      odds *= term.multipliers[`${assigned[`sub:${term.area}`]}|${gate}`] ?? 1;
    }
    for (const m of plainMods) odds *= m.multipliers[assigned[`factor:${m.factor}`]] ?? 1;
    // Expectation over each derived modifier's states given this sub-combo. Modifiers
    // multiply the odds, so with several the expectation runs over their product.
    const expand = (i: number, o: number, w: number) => {
      if (i === derivedMods.length) {
        yesMass += w * (o / (1 + o));
        mass += w;
        return;
      }
      const mod = derivedMods[i];
      const cpt = cptFor.get(mod.factor)!;
      const row = cpt.cpt[cpt.parents.map((p) => assigned[`sub:${p}`]).join('|')] ?? {};
      for (const st of Object.keys(row)) {
        if (row[st] > 0) expand(i + 1, o * (mod.multipliers[st] ?? 1), w * row[st]);
      }
    };
    expand(0, odds, weight);
  };

  const walk = (i: number, weight: number) => {
    if (i === names.length) return leaf(weight);
    const dist = vars.get(names[i])!;
    for (const st of Object.keys(dist)) {
      if (dist[st] <= 0) continue;
      assigned[names[i]] = st;
      walk(i + 1, weight * dist[st]);
    }
  };
  walk(0, 1);

  const yes = mass > 0 ? yesMass / mass : derivation.baseOdds / (1 + derivation.baseOdds);
  return { [derivation.yesState]: yes, [derivation.noState]: 1 - yes };
}

/**
 * The credences with every derived parent overwritten from the sub-beliefs.
 * Identity when the dataset ships no sub-layer.
 */
export function deriveCredences(
  dataset: Dataset,
  credences: Credences,
  subCredences: SubCredences,
): Credences {
  if (!dataset.derivations?.length || !dataset.subfactors?.length) return credences;
  const next: Credences = { ...credences };
  for (const d of dataset.derivations) {
    next[d.factor] = deriveFactor(d, dataset, subCredences, next);
  }
  return next;
}

/** The factor ids owned by the sub-layer (their credences are derived). */
export function derivedFactorIds(dataset: Dataset): Set<string> {
  return new Set((dataset.derivations ?? []).map((d) => d.factor));
}
