import { useEffect, useState } from 'react';
import {
  Box,
  Dialog,
  DialogContent,
  DialogTitle,
  Button,
  FormControl,
  Link,
  ListSubheader,
  MenuItem,
  Select,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  keyframes,
} from '@mui/material';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import type { Evaluator, Preset } from '@model/types';
import { presets } from '@model/presets';
import { dataset } from '@model/dataset';
import type { KnownFactorId } from '@model/ids';
import { analyze, cachedEvaluator, doomMass, getEvaluator, statedWorld } from '@engine/index';
import { beliefMode, useBeliefs } from '@shell/store';
import { InfoTip } from '@viz/InfoTip';
import { fmtSigned } from '@viz/text';
import { c, fonts, valueColor } from '@shell/theme';
import { Panel } from '@shell/Panel';

/** Analyze a preset under the active evaluator, exactly as the store loads it, so
 *  the menu's EV and implied p(doom) match the headline once that preset is applied. */
function analyzePreset(p: Preset, evaluator: Evaluator) {
  const world = statedWorld(dataset, p.credences, p.subCredences);
  return analyze(dataset, world.credences, p.weights ?? dataset.defaultWeights, evaluator, {}, world.joint);
}

const sectionLabel = {
  fontFamily: fonts.display,
  fontSize: '0.7rem',
  fontWeight: 600,
  letterSpacing: '0.08em',
  textTransform: 'uppercase' as const,
  color: c.mute,
};

/** Color the accuracy meter: low = amber (more inferred), high = teal (well-pinned). */
function accuracyColor(a: number): string {
  return a >= 0.66 ? c.teal : a >= 0.45 ? c.amber : c.red;
}

/** Individuals show "Name (Affiliation)"; orgs show just the org name. */
function displayName(p: Preset): string {
  return p.affiliation ? `${p.name} (${p.affiliation})` : p.name;
}

// Display order within each group: roughly by esteem / notoriety in the AI-risk
// conversation (Turing/Nobel laureates and the most-cited voices first; controversial
// figures included on the same footing). Ids not listed fall to the end. Labs & orgs
// are always shown above people (the two groups render under separate subheaders).
const ESTEEM_ORDER = [
  // labs & orgs
  'openai', 'deepmind', 'anthropic', 'microsoft', 'meta', 'xai', 'aifp',
  // people
  'hinton', 'bengio', 'russell', 'tegmark', 'lecun', 'sutskever', 'yudkowsky',
  'christiano', 'andreessen', 'buterin', 'acx', 'ord', 'kokotajlo', 'hendrycks',
  'yampolskiy', 'lifland', 'greenblatt',
];

// The featured set leads the dropdown and is all the carousel cycles through: the
// frontier labs plus people whose views carry weight on credibility (a track record
// on AI progress or safety) and influence, chosen on those merits rather than to
// balance viewpoints. Everything else stays one click away under "More".
const FEATURED = new Set([
  'openai', 'deepmind', 'anthropic', 'xai', 'meta',
  'hinton', 'bengio', 'russell', 'sutskever', 'yudkowsky', 'christiano', 'kokotajlo',
]);
const esteemRank = (id: string) => {
  const i = ESTEEM_ORDER.indexOf(id);
  return i === -1 ? Number.MAX_SAFE_INTEGER : i;
};
const byEsteem = (a: Preset, b: Preset) => esteemRank(a.id) - esteemRank(b.id);

const isLabOrOrg = (p: Preset) => p.category === 'lab' || p.category === 'org';
const featured = presets.filter((p) => FEATURED.has(p.id)).sort(byEsteem);
const moreLabsAndOrgs = presets.filter((p) => !FEATURED.has(p.id) && isLabOrOrg(p)).sort(byEsteem);
const morePeople = presets.filter((p) => !FEATURED.has(p.id) && !isLabOrOrg(p)).sort(byEsteem);

function presetItem(p: Preset, ev: number | undefined) {
  return (
    <MenuItem key={p.id} value={p.id} sx={{ fontSize: '0.82rem' }}>
      <Box component="span" sx={{ flex: 1 }}>{displayName(p)}</Box>
      <Box
        component="span"
        title={ev === undefined ? 'computing…' : `expected value ${fmtSigned(ev)}`}
        sx={{ fontFamily: fonts.mono, fontSize: '0.74rem', color: ev === undefined ? c.faint : valueColor(ev), ml: 1.5 }}
      >
        {ev === undefined ? '…' : fmtSigned(ev)}
      </Box>
    </MenuItem>
  );
}

// Carousel order: the featured set only, alternating a lab/org with the
// next-most-esteemed person so labs and people lead together.
const CAROUSEL_ORDER: Preset[] = (() => {
  const labsAndOrgs = featured.filter(isLabOrOrg);
  const people = featured.filter((p) => !isLabOrOrg(p));
  const out: Preset[] = [];
  const n = Math.min(labsAndOrgs.length, people.length);
  for (let i = 0; i < n; i++) {
    out.push(labsAndOrgs[i]);
    out.push(people[i]);
  }
  out.push(...labsAndOrgs.slice(n));
  out.push(...people.slice(n));
  return out;
})();

const CAROUSEL_ITEM_WIDTH = 184; // px, including gap — drives both layout and scroll math
const CAROUSEL_GAP = 10;
const CAROUSEL_SPEED = 15; // px/sec — deliberately slow, ambient motion

function CarouselCard({ p, doom, active, onClick }: { p: Preset; doom: number | undefined; active: boolean; onClick: () => void }) {
  return (
    <Box
      component="button"
      type="button"
      onClick={onClick}
      title={`Load ${p.name}’s view`}
      sx={{
        flexShrink: 0,
        width: CAROUSEL_ITEM_WIDTH - CAROUSEL_GAP,
        mr: `${CAROUSEL_GAP}px`,
        height: '100%',
        px: 1.1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 1,
        borderRadius: 1.5,
        border: `1px solid ${active ? c.amber : c.line}`,
        bgcolor: active ? c.panel2 : 'transparent',
        color: 'inherit',
        font: 'inherit',
        cursor: 'pointer',
        '&:hover, &:focus-visible': { borderColor: c.accent, outline: 'none' },
      }}
    >
      <Typography noWrap sx={{ fontFamily: fonts.display, fontSize: '0.78rem', fontWeight: 600, color: c.bone }}>
        {p.name}
      </Typography>
      <Typography sx={{ fontFamily: fonts.mono, fontSize: '0.7rem', color: doom === undefined ? c.faint : valueColor(-doom), flexShrink: 0 }}>
        {doom === undefined ? '…' : `${Math.round(doom * 100)}%`}
      </Typography>
    </Box>
  );
}

/**
 * A slowly scrolling strip of the featured presets, each with its implied p(doom).
 * It is ambient: it never changes the beliefs on screen. Clicking a card loads that
 * preset; hovering or focusing the strip holds it still.
 */
function PresetCarousel({
  doom,
  activeId,
  onSelect,
}: {
  doom: Record<string, number>;
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  const cycleWidth = CAROUSEL_ORDER.length * CAROUSEL_ITEM_WIDTH;
  // The sequence is rendered twice so the wrap lands on an identical copy.
  const doubled = [...CAROUSEL_ORDER, ...CAROUSEL_ORDER];
  // A CSS animation runs on the compositor, so it stays smooth while the page computes.
  const scroll = keyframes`to { transform: translate3d(-${cycleWidth}px, 0, 0); }`;

  return (
    <Box
      sx={{
        overflow: 'hidden',
        width: '100%',
        height: '100%',
        '&:hover > div, &:focus-within > div': { animationPlayState: 'paused' },
      }}
    >
      <Box
        sx={{
          display: 'flex',
          width: 'max-content',
          height: '100%',
          willChange: 'transform',
          animation: `${scroll} ${cycleWidth / CAROUSEL_SPEED}s linear infinite`,
          '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
        }}
      >
        {doubled.map((p, i) => (
          <CarouselCard key={`${p.id}-${i}`} p={p} doom={doom[p.id]} active={p.id === activeId} onClick={() => onSelect(p.id)} />
        ))}
      </Box>
    </Box>
  );
}

export function Presets() {
  const activePresetId = useBeliefs((s) => s.activePresetId);
  const startedFrom = useBeliefs((s) => s.startedFrom);
  const applyPreset = useBeliefs((s) => s.applyPreset);
  const backToOwn = useBeliefs((s) => s.backToOwn);
  const evaluatorId = useBeliefs((s) => s.evaluatorId);
  const [showSources, setShowSources] = useState(false);
  const [copied, setCopied] = useState(false);

  const mode = beliefMode({ activePresetId });
  const [menuOpen, setMenuOpen] = useState(false);
  const origin = presets.find((p) => p.id === startedFrom);

  const active = presets.find((p) => p.id === activePresetId);

  // EV + implied p(doom) per preset under the active evaluator. Resolving a preset
  // against the causal model takes a moment, so the table fills in one preset per
  // tick after first paint instead of blocking it.
  const [{ presetEv, presetDoom }, setPresetStats] = useState<{
    presetEv: Record<string, number>;
    presetDoom: Record<string, number>;
  }>({ presetEv: {}, presetDoom: {} });
  useEffect(() => {
    let cancelled = false;
    const evaluator = getEvaluator(evaluatorId);
    const ev: Record<string, number> = {};
    const doom: Record<string, number> = {};
    let i = 0;
    const step = () => {
      if (cancelled) return;
      const p = presets[i++];
      const a = analyzePreset(p, evaluator);
      ev[p.id] = a.ev;
      doom[p.id] = doomMass((evaluator.id === cachedEvaluator.id ? a : analyzePreset(p, cachedEvaluator)).scenarios);
      setPresetStats({ presetEv: { ...ev }, presetDoom: { ...doom } });
      if (i < presets.length) setTimeout(step, 0);
    };
    setPresetStats({ presetEv: {}, presetDoom: {} });
    setTimeout(step, 0);
    return () => {
      cancelled = true;
    };
  }, [evaluatorId]);

  const copyLink = async () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <Panel>
      <Typography sx={{ ...sectionLabel, mb: 1 }}>Whose beliefs are you looking at?</Typography>

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: 'stretch' }}>
        <ToggleButtonGroup
          exclusive
          size="small"
          value={mode}
          onChange={(_, next: 'custom' | 'preset' | null) => {
            if (next === 'custom') backToOwn();
            else if (next === 'preset' || (next === null && mode === 'preset')) setMenuOpen(true);
          }}
          sx={{ flexShrink: 0, width: { xs: '100%', sm: 300 }, '& .MuiToggleButton-root': {
              flex: 1,
              fontFamily: fonts.display,
              fontSize: '0.84rem',
              textTransform: 'none',
              color: c.mute,
              borderColor: c.line,
              '&.Mui-selected': { color: c.bone, bgcolor: c.panel2, boxShadow: `inset 0 0 0 1px ${c.accent}` },
              '&.Mui-selected:hover': { bgcolor: c.panel2 },
            } }}
        >
          <ToggleButton value="custom">Your own</ToggleButton>
          <ToggleButton value="preset">A lab or figure’s</ToggleButton>
        </ToggleButtonGroup>

        <FormControl size="small" sx={{ width: { xs: '100%', sm: 320 }, flexShrink: 0 }}>
          <Select
            open={menuOpen}
            onOpen={() => setMenuOpen(true)}
            onClose={() => setMenuOpen(false)}
            value={active ? active.id : ''}
            displayEmpty
            onChange={(e) => applyPreset(e.target.value)}
            renderValue={(val) => {
              const p = presets.find((x) => x.id === val);
              return p ? displayName(p) : <Box component="span" sx={{ color: c.faint }}>Choose a lab or figure…</Box>;
            }}
            sx={{ fontFamily: fonts.display, fontSize: '0.84rem', '& .MuiSelect-select': { display: 'flex', alignItems: 'center' } }}
            MenuProps={{ slotProps: { paper: { sx: { maxHeight: 420, bgcolor: c.panel, border: `1px solid ${c.line}` } } } }}
          >
            <ListSubheader sx={{ ...sectionLabel, bgcolor: c.panel, lineHeight: '28px', color: c.faint }}>Featured</ListSubheader>
            {featured.map((p) => presetItem(p, presetEv[p.id]))}
            <ListSubheader sx={{ ...sectionLabel, bgcolor: c.panel, lineHeight: '28px', color: c.faint }}>More labs &amp; orgs</ListSubheader>
            {moreLabsAndOrgs.map((p) => presetItem(p, presetEv[p.id]))}
            <ListSubheader sx={{ ...sectionLabel, bgcolor: c.panel, lineHeight: '28px', color: c.faint }}>More people</ListSubheader>
            {morePeople.map((p) => presetItem(p, presetEv[p.id]))}
          </Select>
        </FormControl>

        <Typography sx={{ flex: 1, minWidth: 0, alignSelf: 'center', fontSize: '0.78rem', color: c.mute, lineHeight: 1.4 }}>
          {mode === 'preset'
            ? 'The page shows this view. Move any slider to make it your own.'
            : origin
              ? `The page shows your beliefs, edited from ${origin.name}’s view.`
              : 'The page shows your beliefs. Move any slider below.'}
        </Typography>
      </Stack>

      <Stack direction="row" spacing={1.5} sx={{ mt: 1.5, alignItems: 'center' }}>
        <Typography sx={{ ...sectionLabel, fontSize: '0.64rem', flexShrink: 0, color: c.faint }}>
          Others’ p(doom)
          <br />
          click to load
        </Typography>
        <Box sx={{ flex: 1, minWidth: 0, height: 36 }}>
          <PresetCarousel doom={presetDoom} activeId={activePresetId} onSelect={applyPreset} />
        </Box>
      </Stack>

      {active && (
        <Box sx={{ mt: 1.5, p: 1.5, border: `1px solid ${c.line}`, borderRadius: 1.5, bgcolor: c.panel2 }}>
          <Typography sx={{ fontFamily: fonts.display, fontSize: '0.85rem', fontWeight: 600, color: c.bone }}>
            {displayName(active)}
          </Typography>
          <Typography sx={{ fontSize: '0.72rem', color: c.mute, mb: 1 }}>{active.role}</Typography>
          <Typography sx={{ fontSize: '0.78rem', color: c.bone, lineHeight: 1.45, mb: 1.25 }}>
            {active.summary}
          </Typography>

          <Box sx={{ mb: 1 }}>
            {active.pdoom && (
              <Typography sx={{ fontSize: '0.72rem', color: c.mute }}>
                Stated risk:{' '}
                <Box component="span" sx={{ fontFamily: fonts.mono, color: c.bone }}>{active.pdoom}</Box>
              </Typography>
            )}
            <Typography sx={{ fontSize: '0.72rem', color: c.mute, display: 'inline-flex', alignItems: 'center' }}>
              Model-implied extinction mass:{' '}
              <Box component="span" sx={{ fontFamily: fonts.mono, color: presetDoom[active.id] === undefined ? c.faint : valueColor(-presetDoom[active.id]), ml: 0.5 }}>
                {presetDoom[active.id] === undefined ? '…' : `${Math.round(presetDoom[active.id] * 100)}%`}
              </Box>
              <InfoTip>
                The probability this model puts on extinction-level outcomes (survival ≈ lost), given
                this entity's credences and the <em>shared</em> outcome model, so it equals the headline
                p(doom) once you load this preset. It can diverge from a <em>stated</em> p(doom) for two reasons:
                (1) a gestalt p(doom) often differs from the product of someone's per-factor credences
                (people aren't internally consistent), and (2) the outcome model is shared, so it may value
                a scenario like "misaligned but controlled" more optimistically than a given pessimist
                would. Large gaps point at a credence worth re-checking, or a value judgment the shared
                model can't express.
              </InfoTip>
            </Typography>
          </Box>

          <Stack direction="row" spacing={2} sx={{
            alignItems: "center"
          }}>
            <Button size="small" variant="outlined" onClick={backToOwn} sx={{ fontSize: '0.74rem', py: 0.25, color: c.bone, borderColor: c.accent }}>
              ← Back to your own beliefs
            </Button>
            <Link
              component="button"
              type="button"
              onClick={() => setShowSources(true)}
              sx={{ fontSize: '0.72rem', color: c.accent, textDecorationColor: c.accent }}
            >
              Sources & reasoning ↗
            </Link>
            <Link
              component="button"
              type="button"
              onClick={copyLink}
              sx={{ fontSize: '0.72rem', color: c.mute, textDecorationColor: c.faint }}
            >
              {copied ? 'Link copied ✓' : 'Copy link'}
            </Link>
          </Stack>

          <Dialog open={showSources} onClose={() => setShowSources(false)} maxWidth="sm" fullWidth>
            <DialogTitle sx={{ fontFamily: fonts.display, fontSize: '1rem', pb: 0.5 }}>
              {displayName(active)}
              <Typography sx={{ fontSize: '0.72rem', color: c.mute, fontWeight: 400 }}>{active.role}</Typography>
            </DialogTitle>
            <DialogContent>
              {active.reconciliation ? (
                <Box sx={{ mb: 1.75 }}>
                  <Typography sx={{ ...sectionLabel, fontSize: '0.64rem', mb: 0.5 }}>
                    How the numbers reconcile
                  </Typography>
                  <Typography sx={{ fontSize: '0.74rem', color: c.mute, mb: 0.6 }}>
                    Stated: <Box component="span" sx={{ fontFamily: fonts.mono, color: c.bone }}>{active.pdoom ?? 'no number on record'}</Box>
                    {' · '}model-implied extinction mass:{' '}
                    <Box component="span" sx={{ fontFamily: fonts.mono, color: presetDoom[active.id] === undefined ? c.faint : valueColor(-presetDoom[active.id]) }}>
                      {presetDoom[active.id] === undefined ? '…' : `${Math.round(presetDoom[active.id] * 100)}%`}
                    </Box>
                  </Typography>
                  <Typography sx={{ fontSize: '0.76rem', color: c.bone, lineHeight: 1.55 }}>
                    {active.reconciliation}
                  </Typography>
                </Box>
              ) : null}
              <Typography sx={{ ...sectionLabel, fontSize: '0.64rem', mb: 0.75 }}>
                How each factor was set · per-factor accuracy
              </Typography>
              {[...dataset.factors, ...(dataset.subfactors ?? [])].map((f) => {
                const view = active.factors[f.id as KnownFactorId];
                if (!view) return null;
                return (
                  <Box key={f.id} sx={{ mb: 0.85 }}>
                    <Stack
                      direction="row"
                      spacing={0.75}
                      sx={{
                        alignItems: "center",
                        mb: 0.15
                      }}>
                      <Tooltip title={`${Math.round(view.accuracy * 100)}%: how directly the public record pins this factor`} arrow>
                        <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: accuracyColor(view.accuracy), flexShrink: 0 }} />
                      </Tooltip>
                      <Typography sx={{ fontFamily: fonts.display, fontSize: '0.68rem', fontWeight: 600, color: c.bone }}>
                        {f.label}
                      </Typography>
                      <Typography sx={{ fontFamily: fonts.mono, fontSize: '0.62rem', color: c.faint }}>
                        {Math.round(view.accuracy * 100)}%
                      </Typography>
                    </Stack>
                    <Typography sx={{ fontSize: '0.68rem', color: c.mute, lineHeight: 1.4, pl: 1.75 }}>
                      {view.note}
                      {view.refs?.length ? (
                        <Box component="sup" sx={{ color: c.accent, fontFamily: fonts.mono, ml: 0.25 }}>
                          {view.refs.join(',')}
                        </Box>
                      ) : null}
                    </Typography>
                  </Box>
                );
              })}

              <Typography sx={{ ...sectionLabel, fontSize: '0.64rem', mt: 1.25, mb: 0.5 }}>References</Typography>
              {active.references.map((ref, i) => (
                <Box key={i} sx={{ mb: 0.85, display: 'flex', gap: 0.5 }}>
                  <Typography sx={{ fontFamily: fonts.mono, fontSize: '0.66rem', color: c.faint, flexShrink: 0 }}>{i + 1}.</Typography>
                  <Box>
                    <Link
                      href={ref.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      sx={{ fontSize: '0.7rem', color: c.bone, display: 'inline-flex', alignItems: 'center', gap: 0.4, textDecorationColor: c.faint }}
                    >
                      {ref.label}
                      <OpenInNewIcon sx={{ fontSize: 11, color: c.faint }} />
                    </Link>
                    {ref.quote && (
                      <Typography sx={{ fontSize: '0.68rem', color: c.mute, fontStyle: 'italic', borderLeft: `2px solid ${c.line}`, pl: 1, mt: 0.3, lineHeight: 1.4 }}>
                        {ref.quote}
                      </Typography>
                    )}
                  </Box>
                </Box>
              ))}
            </DialogContent>
          </Dialog>
        </Box>
      )}
    </Panel>
  );
}
