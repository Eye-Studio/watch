import { Box, Typography } from '@mui/material';

/** A non-interactive title shares the chrome lifecycle without stealing video gestures. */
export function PlayerMediaTitle({ title, visible, hasMobileModes }: { title: string; visible: boolean; hasMobileModes: boolean }) {
  return <Box data-player-media-title translate="no" aria-hidden={!visible} sx={{
    position: 'fixed', left: '50%', zIndex: 1310,
    top: { xs: `calc(env(safe-area-inset-top, 0px) + ${hasMobileModes ? 112 : 62}px)`,
      sm: 'calc(env(safe-area-inset-top, 0px) + 62px)',
      lg: `calc(env(safe-area-inset-top, 0px) + ${hasMobileModes ? 62 : 12}px)` },
    maxWidth: { xs: 'calc(100vw - 32px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px))',
      lg: hasMobileModes ? 'min(680px, calc(100vw - 48px))' : 'min(680px, calc(100vw - 800px))' },
    boxSizing: 'border-box', px: 1.35, py: 1, borderRadius: '11px',
    color: '#fff', bgcolor: 'rgba(12,16,23,.58)', border: '1px solid rgba(255,255,255,.12)',
    backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)',
    opacity: visible ? 1 : 0, transform: visible ? 'translate(-50%, 0)' : 'translate(-50%, -16px)',
    pointerEvents: 'none', transition: 'opacity 180ms ease, transform 220ms ease',
    '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
  }}><Typography component="div" translate="no" noWrap sx={{ fontSize: { xs: 13, sm: 14 }, fontWeight: 650,
    lineHeight: '22px', textAlign: 'center', letterSpacing: '.005em' }}>{title}</Typography></Box>;
}
