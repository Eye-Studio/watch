import React from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { withRuntimeBase } from '../runtimeBase';
import { useWatchLocale } from '../i18n/LocaleProvider';

export const WatchBrand: React.FC<{ transportLabel?: 'direct' | 'hls' | 'dash' | 'p2p' | 'webrtc'; videoSize?: string }> = ({ transportLabel, videoSize }) => {
  const { t } = useWatchLocale();
  const transportText = transportLabel === 'p2p' ? `P2P · ${t('Фрагменты')}`
    : transportLabel === 'webrtc' ? `RTC · ${t('Видеопоток')}` : transportLabel;
  return (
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
    {transportLabel && <Stack spacing={.4} sx={{ ml: 1, alignItems: 'flex-start' }}>
      <Typography component="span" sx={{ height: 18, px: .65, display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap', color: 'rgba(255,255,255,.66)', bgcolor: 'rgba(255,255,255,.08)', border: '1px solid rgba(255,255,255,.1)', borderRadius: '7px', fontSize: 9, fontWeight: 800, lineHeight: 1, letterSpacing: '.04em', textTransform: 'uppercase' }}>{transportText}</Typography>
      {videoSize && <Typography component="span" translate="no" sx={{ px: .65, color: 'rgba(255,255,255,.7)', fontSize: 9, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{videoSize}</Typography>}
    </Stack>}
  </Stack>
  );
};
