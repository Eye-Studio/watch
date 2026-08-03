import React from 'react';
import { Stack, Typography } from '@mui/material';
import { SvgLogo } from './SvgLogo';

export const WatchBrand: React.FC = () => (
  <Stack direction="row" spacing={1.2} alignItems="center">
    <SvgLogo invert size={34} />
    <Typography variant="h6" fontWeight={800} sx={{ color: '#fff', lineHeight: 1, letterSpacing: '-.03em' }}>
      Watch
    </Typography>
  </Stack>
);
