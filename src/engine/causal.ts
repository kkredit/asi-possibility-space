import type { CausalRule, Credences, Dataset, FactorId, Scenario, StateId, SubCredences } from '@model/types';
import { scenarioIndex, scenarioLayout } from '@engine/layout';

/**
 * A joint distribution over the scenario space: P(scenario), summing to 1. A joint
 * that can also give itself as a flat array (aligned with the scenario layout)
 * carries `dense`; callers must not write to the array it returns.
 */
export type Joint = ((s: Scenario) => number) & { dense?: () => Float64Array };

/**
 * Overrides of a child's level, as per-state weights on its rule.
 *  - An odds child's tilt is a base-rate shift (one odds multiplier): its level
 *    moves and it still responds to its causes.
 *  - A table child's tilt is evidence about its level: the sub-beliefs that would
 *    explain that level become more likely, and everything else that reads those
 *    sub-beliefs moves with them.
 */
export type Tilts = Partial<Record<FactorId, Record<StateId, number>>>;

/**
 * A resolved belief state under the causal model (`dataset.causal`). A factor with
 * a rule is a CHILD, computed from its causes (other factors and the sub-beliefs);
 * a factor without one is a ROOT, read from its credence.
 */
export interface World {
  /** Every factor's marginal: roots as believed, children as the model computes them. */
  credences: Credences;
  subCredences: SubCredences;
  tilts: Tilts;
  joint: Joint;
}

type Assignment = Record<string, StateId>;
type OddsRule = Extract<CausalRule, { kind: 'gatedOdds' }>;

const rulesOf = (dataset: Dataset): CausalRule[] => dataset.causal.rules;

function touchesSubs(rule: CausalRule): boolean {
  return rule.kind === 'cpt' || rule.terms.length > 0;
}

/** The factors a rule reads (its sub-belief parents are not factors). */
function factorParents(rule: CausalRule): FactorId[] {
  if (rule.kind === 'cpt') return [];
  return [...rule.terms.filter((t) => t.gateIsFactor).map((t) => t.gate), ...(rule.modifiers ?? []).map((m) => m.factor)];
}

/** Each factor's direct causes among the factors (roots map to an empty list). */
export function causalParents(dataset: Dataset): Record<FactorId, FactorId[]> {
  const out: Record<FactorId, FactorId[]> = {};
  for (const f of dataset.factors) out[f.id] = [];
  for (const r of rulesOf(dataset)) out[r.factor] = [...new Set(factorParents(r))];
  return out;
}

/** The factors the model computes; every other factor is a root. */
export function childFactorIds(dataset: Dataset): Set<FactorId> {
  return new Set(rulesOf(dataset).map((r) => r.factor));
}

function untilted(rule: CausalRule, asg: Assignment, skip?: Set<FactorId>): Record<StateId, number> {
  if (rule.kind === 'cpt') return rule.cpt[rule.parents.map((p) => asg[`sub:${p}`]).join('|')];
  let odds = rule.baseOdds;
  for (const t of rule.terms) {
    const gate = t.gateIsFactor ? asg[t.gate] : asg[`sub:${t.gate}`];
    odds *= t.multipliers[`${asg[`sub:${t.area}`]}|${gate}`];
  }
  for (const m of rule.modifiers ?? []) if (!skip?.has(m.factor)) odds *= m.multipliers[asg[m.factor]];
  const yes = odds / (1 + odds);
  return { [rule.yesState]: yes, [rule.noState]: 1 - yes };
}

function applyTilt(dist: Record<StateId, number>, tilt: Record<StateId, number> | undefined): Record<StateId, number> {
  if (!tilt) return dist;
  const out: Record<StateId, number> = {};
  let z = 0;
  for (const s of Object.keys(dist)) z += out[s] = dist[s] * (tilt[s] ?? 1);
  if (z > 0) for (const s of Object.keys(out)) out[s] /= z;
  return out;
}

/**
 * The sub-touching rules share sub-beliefs, so they are summed out together as one
 * block. Compiled once per sub-belief set into flat leaves: one per (gate inputs,
 * sub-combo, table-child states). Factors that only scale an odds rule stay out of
 * the leaves and are applied per combination when the table is built, as are tilts,
 * so neither needs re-enumeration.
 */
interface Block {
  /** Factors indexing the table: gate inputs, table children, then scale-only inputs. */
  keyFactors: FactorId[];
  nInputs: number;
  /** Scale-only inputs: their combinations, key stride, and per odds rule the multiplier of each. */
  modCount: number;
  modStride: number;
  modMult: Float64Array[];
  keyStates: StateId[][];
  strides: number[];
  keyCount: number;
  tableRules: CausalRule[];
  oddsRules: OddsRule[];
  /** Per table rule: its distinct conditional rows, flattened row × state. */
  rowProbs: Float64Array[];
  leafKey: Int32Array;
  /** Probability of the leaf's sub-combo. */
  leafBase: Float64Array;
  /** Per table rule: the leaf's row and state. */
  leafRow: Int32Array[];
  leafState: Int32Array[];
  /** Per odds rule: the leaf's untilted odds. */
  leafOdds: Float64Array[];
}

const blocks = new WeakMap<Dataset, WeakMap<SubCredences, Block>>();

function compileBlock(dataset: Dataset, subCredences: SubCredences): Block {
  const cached = blocks.get(dataset)?.get(subCredences);
  if (cached) return cached;
  const subRules = rulesOf(dataset).filter(touchesSubs);
  const tableRules = subRules.filter((r) => r.kind === 'cpt');
  const oddsRules = subRules.filter((r): r is OddsRule => r.kind === 'gatedOdds');
  const subIds = new Set<string>();
  const inputs = new Set<FactorId>();
  for (const r of subRules) {
    if (r.kind === 'cpt') r.parents.forEach((p) => subIds.add(p));
    else {
      for (const t of r.terms) {
        subIds.add(t.area);
        if (!t.gateIsFactor) subIds.add(t.gate);
      }
      factorParents(r).forEach((p) => inputs.add(p));
    }
  }
  for (const r of oddsRules) if (inputs.has(r.factor)) throw new Error(`odds child ${r.factor} cannot feed another sub-touching rule`);
  tableRules.forEach((r) => inputs.delete(r.factor));
  const gates = new Set(oddsRules.flatMap((r) => r.terms.filter((t) => t.gateIsFactor).map((t) => t.gate)));
  const gateInputs = [...inputs].filter((f) => gates.has(f));
  const modOnly = [...inputs].filter((f) => !gates.has(f));
  const skip = new Set(modOnly);
  const keyFactors = [...gateInputs, ...tableRules.map((r) => r.factor), ...modOnly];
  const keyStates = keyFactors.map((fid) => dataset.factors.find((f) => f.id === fid)!.states.map((st) => st.id));
  const strides: number[] = [];
  let keyCount = 1;
  for (const states of keyStates) {
    strides.push(keyCount);
    keyCount *= states.length;
  }
  const subs = (dataset.subfactors ?? []).filter((sf) => subIds.has(sf.id));
  const nInputs = gateInputs.length;
  const modStart = nInputs + tableRules.length;
  const modStride = modStart < strides.length ? strides[modStart] : keyCount;
  const modCount = keyCount / modStride;
  const modMult = oddsRules.map((r) => {
    const out = new Float64Array(modCount).fill(1);
    for (let c = 0; c < modCount; c++) {
      for (let i = modStart; i < keyFactors.length; i++) {
        const state = keyStates[i][Math.floor((c * modStride) / strides[i]) % keyStates[i].length];
        for (const m of r.modifiers ?? []) if (m.factor === keyFactors[i]) out[c] *= m.multipliers[state];
      }
    }
    return out;
  });

  const rowIndex = tableRules.map(() => new Map<Record<StateId, number>, number>());
  const rowLists: number[][] = tableRules.map(() => []);
  const keys: number[] = [];
  const base: number[] = [];
  const rows: number[][] = tableRules.map(() => []);
  const states: number[][] = tableRules.map(() => []);
  const odds: number[][] = oddsRules.map(() => []);
  const asg: Assignment = {};
  const pickedRow: number[] = [];
  const pickedState: number[] = [];
  const overTables = (i: number, w: number, key: number) => {
    if (i === tableRules.length) {
      keys.push(key);
      base.push(w);
      tableRules.forEach((_, r) => {
        rows[r].push(pickedRow[r]);
        states[r].push(pickedState[r]);
      });
      oddsRules.forEach((r, k) => {
        const yes = untilted(r, asg, skip)[r.yesState];
        odds[k].push(yes / (1 - yes));
      });
      return;
    }
    const rule = tableRules[i];
    const dist = untilted(rule, asg);
    let row = rowIndex[i].get(dist);
    if (row === undefined) {
      row = rowIndex[i].size;
      rowIndex[i].set(dist, row);
      rowLists[i].push(...keyStates[nInputs + i].map((st) => dist[st] ?? 0));
    }
    pickedRow[i] = row;
    keyStates[nInputs + i].forEach((state, si) => {
      asg[rule.factor] = state;
      pickedState[i] = si;
      overTables(i + 1, w, key + si * strides[nInputs + i]);
    });
  };
  const overSubs = (i: number, w: number, key: number) => {
    if (w === 0) return;
    if (i === subs.length) return overTables(0, w, key);
    for (const st of subs[i].states) {
      asg[`sub:${subs[i].id}`] = st.id;
      overSubs(i + 1, w * (subCredences[subs[i].id]?.[st.id] ?? 0), key);
    }
  };
  const overInputs = (i: number, key: number) => {
    if (i === nInputs) return overSubs(0, 1, key);
    keyStates[i].forEach((state, si) => {
      asg[keyFactors[i]] = state;
      overInputs(i + 1, key + si * strides[i]);
    });
  };
  if (subRules.length > 0) overInputs(0, 0);

  const block: Block = {
    keyFactors,
    nInputs,
    modCount,
    modStride,
    modMult,
    keyStates,
    strides,
    keyCount,
    tableRules,
    oddsRules,
    rowProbs: rowLists.map((l) => Float64Array.from(l)),
    leafKey: Int32Array.from(keys),
    leafBase: Float64Array.from(base),
    leafRow: rows.map((l) => Int32Array.from(l)),
    leafState: states.map((l) => Int32Array.from(l)),
    leafOdds: odds.map((o) => Float64Array.from(o)),
  };
  if (!blocks.has(dataset)) blocks.set(dataset, new WeakMap());
  blocks.get(dataset)!.set(subCredences, block);
  return block;
}

/** The joint over scenarios: roots × rules, with the sub-beliefs summed out exactly. */
export function causalJoint(dataset: Dataset, credences: Credences, subCredences: SubCredences, tilts: Tilts = {}): Joint {
  const rules = rulesOf(dataset);
  const children = new Set(rules.map((r) => r.factor));
  const roots = dataset.factors.filter((f) => !children.has(f.id));
  const plainRules = rules.filter((r) => !touchesSubs(r));
  const block = compileBlock(dataset, subCredences);
  const nTables = block.tableRules.length;
  const nOdds = block.oddsRules.length;
  const outcomes = 1 << nOdds;

  // A table child's tilt is evidence about its level: rows are reweighted without
  // renormalizing, so the sub-beliefs that explain the level gain weight with it.
  let evidence = false;
  const rowProbs = block.tableRules.map((rule, r) => {
    const tilt = tilts[rule.factor];
    if (!tilt) return block.rowProbs[r];
    evidence = true;
    const states = block.keyStates[block.nInputs + r];
    const out = Float64Array.from(block.rowProbs[r]);
    for (let i = 0; i < out.length; i++) out[i] *= tilt[states[i % states.length]] ?? 1;
    return out;
  });
  const tableStates = block.tableRules.map((_, r) => block.keyStates[block.nInputs + r].length);
  const oddsScale = block.oddsRules.map((r) => {
    const tilt = tilts[r.factor];
    return tilt ? (tilt[r.yesState] ?? 1) / (tilt[r.noState] ?? 1) : 1;
  });

  const leafWeight = (leaf: number) => {
    let w = block.leafBase[leaf];
    for (let r = 0; r < nTables; r++) w *= rowProbs[r][block.leafRow[r][leaf] * tableStates[r] + block.leafState[r][leaf]];
    return w;
  };
  // Every gate-input combination carries the same evidence mass.
  let norm = 1;
  if (evidence) {
    let total = 0;
    for (let leaf = 0; leaf < block.leafKey.length; leaf++) total += leafWeight(leaf);
    let inputCombos = 1;
    for (let i = 0; i < block.nInputs; i++) inputCombos *= block.keyStates[i].length;
    norm = total > 0 ? inputCombos / total : 1;
  }
  const table = new Float64Array(block.keyCount * outcomes);
  const { leafKey, modCount, modStride } = block;
  if (nOdds === 1) {
    // The common shape, kept tight: this loop is the model's hot path.
    const mult = block.modMult[0];
    const leafOdds = block.leafOdds[0];
    const scale = oddsScale[0];
    for (let leaf = 0; leaf < leafKey.length; leaf++) {
      const w = leafWeight(leaf) * norm;
      if (w === 0) continue;
      const o = scale * leafOdds[leaf];
      const key = leafKey[leaf];
      for (let c = 0; c < modCount; c++) {
        const x = o * mult[c];
        const yes = Number.isFinite(x) ? (w * x) / (1 + x) : w;
        const at = (key + c * modStride) * 2;
        table[at] += yes;
        table[at + 1] += w - yes;
      }
    }
  } else {
    for (let leaf = 0; leaf < leafKey.length; leaf++) {
      const w = leafWeight(leaf) * norm;
      if (w === 0) continue;
      for (let c = 0; c < modCount; c++) {
        const at = (leafKey[leaf] + c * modStride) * outcomes;
        for (let mask = 0; mask < outcomes; mask++) {
          let p = w;
          for (let r = 0; r < nOdds; r++) {
            const o = oddsScale[r] * block.modMult[r][c] * block.leafOdds[r][leaf];
            const yes = Number.isFinite(o) ? o / (1 + o) : 1;
            p *= mask & (1 << r) ? 1 - yes : yes;
          }
          table[at + mask] += p;
        }
      }
    }
  }
  const L = scenarioLayout(dataset);
  const n = L.scenarios.length;
  let filled: Float64Array | undefined;
  const dense = () => {
    if (filled) return filled;
    const p = new Float64Array(n).fill(1);
    for (const f of roots) {
      const idx = L.stateIdx[f.id];
      const probs = L.stateIds[f.id].map((st) => credences[f.id][st] ?? 0);
      for (let i = 0; i < n; i++) p[i] *= probs[idx[i]];
    }
    // Rules that read only factors: one tilted distribution per parent combination.
    for (const rule of plainRules) {
      const parents = factorParents(rule);
      const states = L.stateIds[rule.factor];
      const sizes = parents.map((f) => L.stateIds[f].length);
      const combos = sizes.reduce((a, b) => a * b, 1);
      const rows = new Float64Array(combos * states.length);
      const asg: Assignment = {};
      for (let c = 0; c < combos; c++) {
        let rest = c;
        parents.forEach((f, k) => {
          asg[f] = L.stateIds[f][rest % sizes[k]];
          rest = Math.floor(rest / sizes[k]);
        });
        const row = applyTilt(untilted(rule, asg), tilts[rule.factor]);
        states.forEach((st, k) => (rows[c * states.length + k] = row[st] ?? 0));
      }
      const own = L.stateIdx[rule.factor];
      const code = new Int32Array(n);
      let scale = 1;
      parents.forEach((f, k) => {
        const idx = L.stateIdx[f];
        for (let i = 0; i < n; i++) code[i] += idx[i] * scale;
        scale *= sizes[k];
      });
      for (let i = 0; i < n; i++) p[i] *= rows[code[i] * states.length + own[i]];
    }
    if (block.leafKey.length > 0) {
      const at = blockIndex(dataset, block, outcomes);
      for (let i = 0; i < n; i++) p[i] *= table[at[i]];
    }
    return (filled = p);
  };
  const joint: Joint = (s) => dense()[scenarioIndex(L, s)];
  joint.dense = dense;
  return joint;
}

const blockIndexes = new WeakMap<Dataset, Int32Array>();

/** Each scenario's position in the block's table. The key factors and odds rules
 *  are fixed by the dataset's rules, so one index serves every block. */
function blockIndex(dataset: Dataset, block: Block, outcomes: number): Int32Array {
  let at = blockIndexes.get(dataset);
  if (at) return at;
  const L = scenarioLayout(dataset);
  const n = L.scenarios.length;
  at = new Int32Array(n);
  block.keyFactors.forEach((f, k) => {
    const idx = L.stateIdx[f];
    for (let i = 0; i < n; i++) at![i] += idx[i] * block.strides[k] * outcomes;
  });
  block.oddsRules.forEach((r, k) => {
    const idx = L.stateIdx[r.factor];
    const yes = L.stateIds[r.factor].indexOf(r.yesState);
    for (let i = 0; i < n; i++) if (idx[i] !== yes) at![i] += 1 << k;
  });
  blockIndexes.set(dataset, at);
  return at;
}

/** Marginal credences implied by a joint. */
export function jointMarginals(dataset: Dataset, joint: Joint): Credences {
  const L = scenarioLayout(dataset);
  const n = L.scenarios.length;
  let p = joint.dense?.();
  if (!p) {
    p = new Float64Array(n);
    for (let i = 0; i < n; i++) p[i] = joint(L.scenarios[i]);
  }
  const out: Credences = {};
  for (const f of dataset.factors) {
    const idx = L.stateIdx[f.id];
    const sums = new Float64Array(f.states.length);
    for (let i = 0; i < n; i++) sums[idx[i]] += p[i];
    out[f.id] = Object.fromEntries(f.states.map((st, k) => [st.id, sums[k]]));
  }
  return out;
}

const differs = (a: Record<StateId, number> | undefined, b: Record<StateId, number>, tol = 1e-9) =>
  !!a && Object.keys(b).some((s) => Math.abs((a[s] ?? 0) - b[s]) > tol);

/**
 * The tilt on one child that makes its marginal equal `target`, holding the roots,
 * the sub-beliefs and the other tilts fixed.
 */
export function solveTilt(
  dataset: Dataset,
  credences: Credences,
  subCredences: SubCredences,
  tilts: Tilts,
  factorId: FactorId,
  target: Record<StateId, number>,
): Record<StateId, number> {
  const states = Object.keys(target);
  const floor = 1e-9;
  const goal = Object.fromEntries(states.map((s) => [s, Math.min(1 - floor, Math.max(floor, target[s]))]));
  const marginal = (w: Record<StateId, number>) =>
    jointMarginals(dataset, causalJoint(dataset, credences, subCredences, { ...tilts, [factorId]: w }))[factorId];
  const start: Record<StateId, number> = { ...Object.fromEntries(states.map((s) => [s, 1])), ...tilts[factorId] };

  if (states.length === 2) {
    // One unknown: the log-odds shift. Secant on the log-odds residual.
    const [yes, no] = states;
    const logit = (p: number) => Math.log(Math.max(p, 1e-300) / Math.max(1 - p, 1e-300));
    const want = logit(goal[yes]);
    const at = (x: number) => ({ [yes]: Math.exp(x), [no]: 1 });
    const residual = (x: number) => logit(marginal(at(x))[yes]) - want;
    let x0 = Math.log(start[yes] / start[no]);
    let f0 = residual(x0);
    let x1 = x0 - f0;
    for (let i = 0; i < 40 && Math.abs(f0) > 1e-9; i++) {
      const f1 = residual(x1);
      const step = f1 === f0 ? -f1 : (-f1 * (x1 - x0)) / (f1 - f0);
      x0 = x1;
      f0 = f1;
      x1 = Math.max(-60, Math.min(60, x1 + step));
    }
    return at(Math.abs(f0) > 1e-9 ? x1 : x0);
  }

  const w = start;
  for (let i = 0; i < 300; i++) {
    const m = marginal(w);
    if (!differs(m, goal, 1e-8)) break;
    let top = 0;
    for (const s of states) top = Math.max(top, (w[s] *= goal[s] / Math.max(m[s], 1e-300)));
    for (const s of states) w[s] = Math.max(w[s] / top, 1e-300);
  }
  return w;
}

/**
 * The sub-beliefs a world implies once its table children's tilts are read as
 * evidence. Sub-beliefs no tilted table rule reads are returned as stated.
 */
export function impliedSubCredences(dataset: Dataset, world: World): SubCredences {
  const out: SubCredences = { ...world.subCredences };
  for (const rule of rulesOf(dataset)) {
    const tilt = world.tilts[rule.factor];
    if (rule.kind !== 'cpt' || !tilt) continue;
    const post: Record<string, Record<StateId, number>> = Object.fromEntries(rule.parents.map((p) => [p, {}]));
    let total = 0;
    for (const key of Object.keys(rule.cpt)) {
      const states = key.split('|');
      let w = 0;
      for (const [st, p] of Object.entries(rule.cpt[key])) w += p * (tilt[st] ?? 1);
      rule.parents.forEach((p, i) => (w *= out[p]?.[states[i]] ?? 0));
      total += w;
      rule.parents.forEach((p, i) => (post[p][states[i]] = (post[p][states[i]] ?? 0) + w));
    }
    if (total <= 0) continue;
    for (const p of rule.parents) {
      out[p] = Object.fromEntries(Object.keys(world.subCredences[p]).map((st) => [st, (post[p][st] ?? 0) / total]));
    }
  }
  return out;
}

/** Resolve a belief state: the joint and every factor's marginal. */
export function buildWorld(dataset: Dataset, credences: Credences, subCredences: SubCredences, tilts: Tilts = {}): World {
  const joint = causalJoint(dataset, credences, subCredences, tilts);
  const marginals = jointMarginals(dataset, joint);
  const children = childFactorIds(dataset);
  const out: Credences = {};
  for (const f of dataset.factors) out[f.id] = children.has(f.id) ? marginals[f.id] : credences[f.id];
  return { credences: out, subCredences, tilts, joint };
}

/** Tilt, in causal order, every child whose wanted marginal differs from what the model gives. */
function tiltToward(
  dataset: Dataset,
  credences: Credences,
  subCredences: SubCredences,
  tilts: Tilts,
  wanted: (factorId: FactorId, computed: Record<StateId, number>) => Record<StateId, number> | undefined,
): Tilts {
  let out = tilts;
  for (const rule of rulesOf(dataset)) {
    const computed = jointMarginals(dataset, causalJoint(dataset, credences, subCredences, out))[rule.factor];
    const target = wanted(rule.factor, computed);
    if (target && differs(target, computed)) {
      out = { ...out, [rule.factor]: solveTilt(dataset, credences, subCredences, out, rule.factor, target) };
    }
  }
  return out;
}

const worlds = new WeakMap<Dataset, WeakMap<Credences, WeakMap<SubCredences, World>>>();
const NO_SUBS: SubCredences = {};

/**
 * The world whose marginals are exactly `credences`: roots read directly, and each
 * child tilted to its stated level wherever that differs from what the model
 * computes. Memoized per credences object.
 */
export function worldFor(dataset: Dataset, credences: Credences, subCredences?: SubCredences): World {
  const subs = subCredences ?? dataset.subBaseline ?? NO_SUBS;
  let perDataset = worlds.get(dataset);
  if (!perDataset) worlds.set(dataset, (perDataset = new WeakMap()));
  let perCredences = perDataset.get(credences);
  if (!perCredences) perDataset.set(credences, (perCredences = new WeakMap()));
  let world = perCredences.get(subs);
  if (!world) {
    const tilts = tiltToward(dataset, credences, subs, {}, (fid) => credences[fid]);
    world = buildWorld(dataset, credences, subs, tilts);
    perCredences.set(subs, world);
  }
  return world;
}

const statedWorlds = new WeakMap<Dataset, WeakMap<object, World>>();

/**
 * The world for a partial statement of beliefs (a preset, a shared link): unstated
 * roots and sub-beliefs fall back to the baseline, stated children become base-rate
 * overrides, and unstated children are left to the model. Memoized per `stated`.
 */
export function statedWorld(dataset: Dataset, stated: Partial<Credences>, subCredences?: Partial<SubCredences>): World {
  let per = statedWorlds.get(dataset);
  if (!per) statedWorlds.set(dataset, (per = new WeakMap()));
  let world = per.get(stated);
  if (!world) {
    const children = childFactorIds(dataset);
    const credences: Credences = {};
    for (const f of dataset.factors) {
      const dist = stated[f.id] ?? (children.has(f.id) ? undefined : dataset.baselineCredences[f.id]);
      if (dist) credences[f.id] = dist;
    }
    world = worldFor(dataset, credences, { ...dataset.subBaseline, ...subCredences } as SubCredences);
    per.set(stated, world);
  }
  return world;
}

/** The default belief state: baseline roots and sub-beliefs, every child computed. */
export function baselineWorld(dataset: Dataset): World {
  return statedWorld(dataset, dataset.baselineCredences);
}

/**
 * The joint after revising beliefs in `world`. Changed roots and sub-beliefs flow
 * through the rules with the world's tilts held fixed, so children move with their
 * causes. A child whose own credence was changed is re-tilted to that level.
 */
export function reviseJoint(dataset: Dataset, world: World, credences: Credences, subCredences?: SubCredences): Joint {
  const subs = subCredences ?? world.subCredences;
  if (credences === world.credences && subs === world.subCredences) return world.joint;
  const retargeted = rulesOf(dataset).some((r) => differs(credences[r.factor], world.credences[r.factor]));
  const tilts = retargeted
    ? tiltToward(dataset, credences, subs, world.tilts, (fid) =>
        differs(credences[fid], world.credences[fid]) ? credences[fid] : undefined,
      )
    : world.tilts;
  return causalJoint(dataset, credences, subs, tilts);
}

/** A joint factory for hypothetical beliefs (see {@link reviseJoint}); the second
 *  argument swaps the sub-beliefs. */
export type MakeJoint = (credences: Credences, subCredences?: SubCredences) => Joint;

/** The default factory: revisions of the world whose marginals are `credences`. */
export function revisable(dataset: Dataset, credences: Credences, subCredences?: SubCredences): MakeJoint {
  const world = worldFor(dataset, credences, subCredences);
  return (c, s) => reviseJoint(dataset, world, c, s);
}
