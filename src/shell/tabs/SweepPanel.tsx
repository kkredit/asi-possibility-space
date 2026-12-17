import type { ReactNode } from 'react';
import { FormControl, MenuItem, Select, Stack, Typography } from '@mui/material';
import type { Factor, FactorId, StateId } from '@model/types';
import type { BeliefThreshold as BeliefThresholdData } from '@engine/index';
import { Panel, Settling } from '@shell/Panel';
import { c, fonts } from '@shell/theme';
import { BeliefThreshold } from '@viz/BeliefThreshold';
import { VizHeading } from '@viz/VizHeading';

interface Props {
  info: ReactNode;
  /** The factors whose credence can be swept. */
  factors: Factor[];
  factorId: FactorId;
  stateId: StateId;
  onPick: (pick: { factor: FactorId; state: StateId }) => void;
  sweep: { data: BeliefThresholdData | null; pending: boolean };
}

const selectSx = { fontFamily: fonts.display, fontSize: '0.84rem' };

/** "How sure would you need to be?": pick a factor-state and see the break-even sweep. */
export function SweepPanel({ info, factors, factorId, stateId, onPick, sweep }: Props) {
  const factor = factors.find((f) => f.id === factorId)!;
  const stateLabel = factor.states.find((s) => s.id === stateId)?.label ?? stateId;
  return (
    <Panel>
      <VizHeading title="How sure would you need to be?" info={info} />
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mt: 0.5, mb: 1.5 }}>
        <Typography variant="caption" sx={{ color: c.mute }}>credence in</Typography>
        <FormControl size="small" sx={{ minWidth: 190 }}>
          <Select
            value={factorId}
            onChange={(e) => {
              const f = factors.find((x) => x.id === e.target.value)!;
              onPick({ factor: f.id, state: f.states[0].id });
            }}
            sx={selectSx}
          >
            {factors.map((f) => (
              <MenuItem key={f.id} value={f.id} sx={selectSx}>{f.label}</MenuItem>
            ))}
          </Select>
        </FormControl>
        <Typography sx={{ color: c.faint, fontFamily: fonts.body }}>=</Typography>
        <FormControl size="small" sx={{ minWidth: 130 }}>
          <Select value={stateId} onChange={(e) => onPick({ factor: factorId, state: e.target.value })} sx={selectSx}>
            {factor.states.map((s) => (
              <MenuItem key={s.id} value={s.id} sx={selectSx}>{s.label}</MenuItem>
            ))}
          </Select>
        </FormControl>
      </Stack>
      <Settling pending={sweep.pending}>
        <BeliefThreshold data={sweep.data} factorLabel={factor.label} stateLabel={stateLabel} />
      </Settling>
    </Panel>
  );
}
