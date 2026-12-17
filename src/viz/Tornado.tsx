import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import type { SensitivityRow } from '@engine/sensitivity';
import { c, fonts, kindColor, kindLabel } from '@shell/theme';
import { wrapLabel } from '@viz/text';

interface Props {
  rows: SensitivityRow[];
  /** Rows drawn as components of the row above them (indented, lighter). */
  childRows?: Set<string>;
  /** What the swing is measured on (e.g. "expected value", "agency"). */
  measureLabel?: string;
  /** Optional control (e.g. a dimension selector) rendered in the header. */
  control?: ReactNode;
}

/**
 * Tornado chart, colored by kind (the "where to act" read-out). Each row shows the
 * full EV range as a faint band, a dot per state sized by how likely that state is
 * now, and the row's stake (the ranking key) as the number.
 */
export function Tornado({ rows, childRows, measureLabel = 'EV', control }: Props) {
  const width = 880;
  const rowH = 40;
  const labelW = 250;
  const padR = 20;
  const chartTop = 6;
  const height = rows.length * rowH + 40;
  const plotW = width - labelW - padR;
  const xOf = (v: number) => labelW + ((v + 1) / 2) * plotW;
  const kinds = [...new Set(rows.map((r) => r.kind))];

  return (
    <Box>
      <Stack
        direction="row"
        spacing={1}
        sx={{
          alignItems: "center",
          justifyContent: "space-between",
          mb: 0.25
        }}>
        <Typography variant="subtitle2">Where it matters</Typography>
        {control}
      </Stack>
      <Typography variant="caption" sx={{ color: c.mute, display: 'block', mb: 1 }}>
        where each state of a factor would put {measureLabel}: dots are states, sized by how likely you think each is; the line is where you are now. Ranked by what is at stake: for a fact, the shift you should expect from learning the answer; for a lever, the gain still on the table; for a forecast (grey), how much rides on how it lands. Rows marked ↳ are the deep-dive beliefs behind the factor above them.
      </Typography>
      <svg width="100%" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Sensitivity tornado">
        <line x1={xOf(0)} x2={xOf(0)} y1={chartTop} y2={rows.length * rowH + chartTop} stroke={c.faint} strokeDasharray="2 4" />
        {rows.length > 0 && (
          <line x1={xOf(rows[0].evNow)} x2={xOf(rows[0].evNow)} y1={chartTop} y2={rows.length * rowH + chartTop} stroke={c.bone} strokeOpacity={0.55} />
        )}
        {rows.map((r, i) => {
          const y = i * rowH + chartTop;
          const x1 = xOf(Math.min(r.evLow, r.evHigh));
          const x2 = xOf(Math.max(r.evLow, r.evHigh));
          const barW = Math.max(3, x2 - x1);
          const child = childRows?.has(r.factorId) ?? false;
          const labelLines = wrapLabel(child ? `↳ ${r.label}` : r.label, child ? 26 : 24, 2);
          return (
            <g key={r.factorId}>
              <text x={child ? 14 : 0} y={y + rowH / 2} fill={child ? c.mute : c.bone} fontSize={child ? 12 : 13} fontFamily={fonts.display} dominantBaseline="middle">
                {labelLines.map((line, li) => (
                  <tspan key={li} x={child ? 14 : 0} dy={li === 0 ? (labelLines.length > 1 ? -7 : 0) : 14}>
                    {line}
                  </tspan>
                ))}
              </text>
              <rect x={x1} y={y + 8} width={barW} height={rowH - 18} rx={3} fill={kindColor[r.kind]} opacity={0.28}>
                <title>{`${r.label}: EV ${r.evLow.toFixed(2)} … ${r.evHigh.toFixed(2)} (range ${r.swing.toFixed(2)}, at stake ${r.stake.toFixed(2)})`}</title>
              </rect>
              {r.states.map((st) => (
                <circle key={st.stateId} cx={xOf(st.ev)} cy={y + rowH / 2 - 1} r={2.5 + 7 * Math.sqrt(st.p)} fill={kindColor[r.kind]} stroke={c.ink} strokeWidth={1}>
                  <title>{`${r.label} = ${st.label}: EV ${st.ev.toFixed(2)} · ${Math.round(st.p * 100)}% likely`}</title>
                </circle>
              ))}
              <text x={x2 + 14} y={y + rowH / 2} fill={c.mute} fontSize={13} fontFamily={fonts.mono} dominantBaseline="middle">
                {r.stake.toFixed(2)}
              </text>
            </g>
          );
        })}
        {[-1, 0, 1].map((v) => (
          <text key={v} x={xOf(v)} y={height - 8} fill={c.mute} fontSize={12.5} fontFamily={fonts.mono} textAnchor="middle">
            {v > 0 ? '+1' : v}
          </text>
        ))}
      </svg>
      <Stack
        direction="row"
        spacing={2.5}
        useFlexGap
        sx={{
          flexWrap: "wrap",
          mt: 1.5
        }}>
        {kinds.map((k) => (
          <Stack key={k} direction="row" spacing={0.75} sx={{
            alignItems: "center"
          }}>
            <Box sx={{ width: 11, height: 11, bgcolor: kindColor[k], borderRadius: 0.5 }} />
            <Typography variant="caption" sx={{ color: c.mute }}>
              {kindLabel[k]}
            </Typography>
          </Stack>
        ))}
      </Stack>
    </Box>
  );
}
