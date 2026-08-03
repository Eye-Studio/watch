import React from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { SvgLogo } from './SvgLogo';

interface WatchLoaderProps {
  label?: string;
  logoSize?: number;
  labelRef?: React.Ref<HTMLParagraphElement>;
  compact?: boolean;
}

export const WatchLoader: React.FC<WatchLoaderProps> = ({
  label = 'Loading Watch...',
  logoSize = 84,
  labelRef,
  compact = false,
}) => (
  <Stack
    spacing={compact ? 0.75 : 1.5}
    alignItems="center"
    justifyContent="center"
    sx={{
      animation: 'watchLoaderAppear 260ms ease-out both',
      '@keyframes watchLoaderAppear': {
        from: { opacity: 0, transform: 'translateY(5px) scale(.98)' },
        to: { opacity: 1, transform: 'translateY(0) scale(1)' },
      },
      '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
    }}
  >
    <Box sx={{ display: 'grid', placeItems: 'center' }}>
      <SvgLogo invert animate simple size={logoSize} />
    </Box>
    <Typography
      ref={labelRef}
      variant={compact ? 'caption' : 'body2'}
      sx={{
        color: 'rgba(255,255,255,.74)',
        letterSpacing: compact ? '.04em' : '.12em',
        textTransform: 'uppercase',
        textAlign: 'center',
        textShadow: '0 2px 14px rgba(0,0,0,.72)',
      }}
    >
      {label}
    </Typography>
  </Stack>
);
