import { useMemo, useState } from 'react';
import { Box, FormControl, MenuItem, Select, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { dataset } from '@model/dataset';
import type { FactorId, StateId } from '@model/types';
import { isConditionFactor, type ActionMetric } from '@engine/index';
import type { Beliefs } from '@shell/compute/jobs';
import { useJob } from '@shell/compute/useJob';
import { Calculating, Panel } from '@shell/Panel';
import { c, fonts, valueColor } from '@shell/theme';
import { ActionRanking } from '@viz/ActionRanking';
import { ConditionTornado } from '@viz/ConditionTornado';
import { ConditionHeatmap } from '@viz/ConditionHeatmap';
import { SweepPanel } from '@shell/tabs/SweepPanel';
import { ConditionList } from '@shell/tabs/ConditionList';
import { InfoTip } from '@viz/InfoTip';

const stateSelectSx = { fontFamily: fonts.display, fontSize: '0.84rem' };

/**
 * Everything about ACTIONS: which lever is best at your current beliefs (the ranking),
 * and — for a chosen action — under what conditions it's the best lever / how much it
 * helps on its own. Conditions are the objective and contingent factors (what no action
 * here moves); each action is scored as an intervention on the active joint.
 */
export function ActionsTab({ beliefs }: { beliefs: Beliefs }) {
  // Follows the top-ranked action until the user picks one.
  const [pickedAction, setActionId] = useState<string | null>(null);
  // 'gain' = absolute effect vs. doing nothing; 'margin' = vs. the best alternative.
  const [metric, setMetric] = useState<ActionMetric>('gain');
  const { data } = useJob('actionsTab', [beliefs, pickedAction, metric]);

  const sweepable = useMemo(() => dataset.factors.filter(isConditionFactor), []);
  const [sweep, setSweep] = useState<{ factor: FactorId; state: StateId } | null>(null);
  const sweepFactorId =
    sweep && sweepable.some((f) => f.id === sweep.factor)
      ? sweep.factor
      : data?.conditions.cruxes.find((x) => sweepable.some((f) => f.id === x.factorId))?.factorId ?? sweepable[0].id;
  const sweepFactor = dataset.factors.find((f) => f.id === sweepFactorId)!;
  const sweepStateId =
    sweep && sweep.factor === sweepFactorId && sweepFactor.states.some((s) => s.id === sweep.state)
      ? sweep.state
      : sweepFactor.states[0].id;
  // The sweep is the costliest block, so it waits for the sliders to come to rest.
  const threshold = useJob(
    'actionSweep',
    data ? [beliefs, data.actionId, sweepFactorId, sweepStateId, metric] : null,
    { settleMs: 200, priority: 1 },
  );

  if (!data) return <Panel><Calculating /></Panel>;
  const { ranking, conditions: ac, grid } = data;
  const action = dataset.actions.find((a) => a.id === data.actionId)!;
  const actionId = pickedAction ?? data.actionId;
  const pins = beliefs.pins;
  const labelOf = (fid: string) => dataset.factors.find((f) => f.id === fid)?.label ?? fid;


  return (
    <>
      <Panel>
        <ActionRanking ranked={ranking.ranked} baselineEv={ranking.baselineEv} />
      </Panel>

      <Panel>
        <Stack
          direction="row"
          useFlexGap
          sx={{
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            mb: 1
          }}>
          <Typography variant="overline" sx={{ color: c.mute }}>When does an action help, and when is it the best one?</Typography>
        </Stack>
        <Stack
          direction="row"
          spacing={1}
          useFlexGap
          sx={{
            alignItems: "center",
            flexWrap: "wrap",
            mt: 0.5,
            mb: 1.5
          }}>
          <FormControl size="small" sx={{ minWidth: 260 }}>
            <Select value={actionId} onChange={(e) => setActionId(e.target.value)} sx={stateSelectSx}>
              {dataset.actions.map((a) => (
                <MenuItem key={a.id} value={a.id} sx={stateSelectSx}>{a.label}</MenuItem>
              ))}
            </Select>
          </FormControl>
          <Typography variant="caption" sx={{ color: c.faint }}>measured vs</Typography>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={metric}
            onChange={(_, v) => v && setMetric(v)}
            sx={{ '& .MuiToggleButton-root': { fontFamily: fonts.display, fontSize: '0.7rem', textTransform: 'none', py: 0.25, px: 1, color: c.mute } }}
          >
            <ToggleButton value="gain">doing nothing</ToggleButton>
            <ToggleButton value="margin">the best other action</ToggleButton>
          </ToggleButtonGroup>
        </Stack>

        <Box sx={{ borderTop: `1px solid ${c.line}`, pt: 1.5 }}>
          <Typography variant="body2" sx={{ color: c.mute, mb: 0.5, display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap' }}>
            At your current beliefs, pursuing
            <Box component="span" sx={{ color: c.teal, mx: 0.5 }}>{action.label}</Box>
            is
            <InfoTip>
              For each setting of the <em>objective</em> and <em>contingent</em> factors (the conditions no action here moves),
              this action's conditional-mean EV gain is compared to the best alternative action (floored at
              doing nothing). "Best lever" = it beats every alternative there; the absolute view compares it
              to doing nothing. Each action is applied as an intervention on your current joint: it moves its target and whatever that target causes, and leaves those conditions as they are.
              {Object.keys(pins).length > 0 ? ` Holding fixed the ${Object.keys(pins).length} condition(s) you pinned in Beliefs.` : ''}
            </InfoTip>
          </Typography>
          <Stack
            direction="row"
            spacing={3}
            useFlexGap
            sx={{
              alignItems: "baseline",
              flexWrap: "wrap"
            }}>
            <Typography sx={{ fontFamily: fonts.display, fontSize: '1.5rem', color: valueColor(Math.max(-1, Math.min(1, ac.mean * 3))) }}>
              {ac.mean >= 0 ? '+' : ''}{ac.mean.toFixed(3)}
              <Box component="span" sx={{ fontSize: '0.8rem', color: c.mute, ml: 0.75 }}>
                {metric === 'gain' ? 'mean EV gain (absolute)' : 'mean margin vs. next-best'}
              </Box>
            </Typography>
            <Typography sx={{ fontFamily: fonts.mono, fontSize: '1.05rem', color: c.bone }}>
              {(ac.favorableShare * 100).toFixed(0)}%
              <Box component="span" sx={{ fontSize: '0.78rem', color: c.mute, ml: 0.75 }}>
                {metric === 'gain' ? 'of these worlds where it improves EV' : 'of these worlds where it’s the best lever'}
              </Box>
            </Typography>
          </Stack>
          <Typography variant="caption" sx={{ color: c.faint, display: 'block', mt: 0.75 }}>
            On its own it improves EV in <Box component="span" sx={{ color: ac.positiveGainShare > 0.5 ? c.teal : c.mute }}>{(ac.positiveGainShare * 100).toFixed(0)}%</Box> of worlds
            (mean {ac.meanGain >= 0 ? '+' : ''}{ac.meanGain.toFixed(3)}) · the single best lever in {(ac.bestLeverShare * 100).toFixed(0)}%.
            {ac.positiveGainShare > 0.9 && ac.bestLeverShare < 0.5
              ? ranking.ranked[0]?.action.id === actionId
                ? ' It helps almost everywhere and gains the most on average, though in most individual worlds some other action edges it out.'
                : ' It helps almost everywhere, but some other action usually helps more.'
              : ''}
          </Typography>
        </Box>
      </Panel>

      <Panel>
        <ConditionTornado rows={ac.cruxes} decisionLabel={`pursuing ${action.label.toLowerCase()}`} />
        <Box sx={{ display: 'flex', gap: 3, flexWrap: 'wrap', mt: 2 }}>
          <ConditionList title={metric === 'gain' ? 'HELPS MOST WHEN' : 'BEST LEVER WHEN'} color={c.teal} lines={ac.favorableWhen} sign="+" />
          <ConditionList title={metric === 'gain' ? 'HELPS LEAST / HARMFUL WHEN' : 'NOT THE PRIORITY WHEN'} color={c.red} lines={ac.unfavorableWhen} sign="" />
        </Box>
      </Panel>

      {grid ? (
        <Panel>
          <ConditionHeatmap
            data={{ f1Label: labelOf(grid.f1), f2Label: labelOf(grid.f2), rows: grid.rows, cols: grid.cols, cells: grid.cells, maxAbs: grid.maxAbs }}
          />
        </Panel>
      ) : null}

      <SweepPanel
        info={
            <>
              Sweeps your credence in one condition's state from 0 to 100% and traces the{' '}
              {metric === 'gain' ? "action's absolute EV gain vs. doing nothing" : "action's mean margin over the next-best alternative"},
              marking the break-even credence where the verdict flips.
            </>
        }
        factors={sweepable}
        factorId={sweepFactorId}
        stateId={sweepStateId}
        onPick={setSweep}
        sweep={threshold}
      />
    </>
  );
}
