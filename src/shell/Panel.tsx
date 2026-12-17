import type { ReactNode } from 'react';
import { Box, Paper, Typography } from '@mui/material';
import { c } from '@shell/theme';

/** A standard raised content panel with consistent padding and spacing. */
export function Panel({ children }: { children: ReactNode }) {
  return <Paper sx={{ p: { xs: 1.75, sm: 2.5 }, mb: 2 }}>{children}</Paper>;
}

/** Stands in for a result that has not arrived yet. */
export function Calculating() {
  return (
    <Typography variant="caption" sx={{ color: c.faint, display: 'block', py: 6, textAlign: 'center' }}>
      calculating…
    </Typography>
  );
}

/** Dims a result that is about to be replaced. Brief waits pass without a flicker. */
export function Settling({ pending, children }: { pending: boolean; children: ReactNode }) {
  return <Box sx={{ opacity: pending ? 0.45 : 1, transition: pending ? 'opacity 200ms 150ms' : 'opacity 120ms' }}>{children}</Box>;
}
