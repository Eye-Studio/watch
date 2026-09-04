import React from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { withRuntimeBase } from '../runtimeBase';

export const WatchBrand: React.FC<{ transportLabel?: 'direct' | 'hls' | 'dash' | 'p2p' | 'webrtc' }> = ({ transportLabel }) => (
  <Stack direction="row" alignItems="center">
    <Box
      component="img"
      src={withRuntimeBase('/logo-light.svg')}
      alt=""
      aria-hidden="true"
      sx={{ width: 34, height: 34, flex: '0 0 34px', objectFit: 'contain' }}
    />
    <Typography variant="h6" fontWeight={800} sx={{ ml: 1.2, color: '#fff', lineHeight: 1, letterSpacing: '-.03em' }}>
      Watch
    </Typography>
    {transportLabel && <Typography component="span" sx={{ ml: 1, height: 18, px: .65, display: 'inline-flex', alignItems: 'center', color: 'rgba(255,255,255,.66)', bgcolor: 'rgba(255,255,255,.08)', border: '1px solid rgba(255,255,255,.1)', borderRadius: '7px', fontSize: 9, fontWeight: 800, lineHeight: 1, letterSpacing: '.08em', textTransform: 'uppercase' }}>
      {transportLabel}
    </Typography>}
  </Stack>
);
