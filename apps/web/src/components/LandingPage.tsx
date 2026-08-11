import { useEffect, useState } from 'react';
import {
  Box,
  Button,
  Container,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import { SvgLogo } from './SvgLogo';
import { appBackdropGradient, formatPlaybackClock, getDeviceId } from '../utils/watch';
import GroupsRoundedIcon from '@mui/icons-material/GroupsRounded';
import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';

interface LandingPageProps {
  iosUrl?: string;
  playStoreUrl: string;
  ruStoreUrl: string;
  siteUrl: string;
  onSiteNavigate?: () => void;
}

interface LandingCardProps {
  eyebrow: string;
  title: string;
  description: string;
  actions: Array<{
    overline: string;
    label: string;
    href?: string;
    disabled?: boolean;
    icon: React.ReactNode;
    onClick?: () => void;
  }>;
}

type DiscoveryRoom = { roomId: string; inviteToken?: string; ownerDisplayName?: string; relationship: 'mine' | 'friend' | 'following' | 'visited'; sourceType: string; durationMs?: number; playback?: { positionMs: number; paused: boolean; anchorStartedAtMs?: number | null; anchorPositionMs?: number | null }; onlineMembers: number; currentDevicePresent?: boolean; previewUrl?: string | null; closingAt?: number | null };

const roomPosition = (room: DiscoveryRoom, now: number) => {
  if (!room.playback) return 0;
  const base = room.playback.anchorPositionMs ?? room.playback.positionMs;
  const position = room.playback.paused || !room.playback.anchorStartedAtMs ? room.playback.positionMs : base + Math.max(0, now - room.playback.anchorStartedAtMs);
  return Math.min(Math.max(0, position), Math.max(0, room.durationMs ?? position));
};

const StoreBadgeIconBox: React.FC<React.PropsWithChildren<{ scale?: number }>> = ({ children, scale = 1 }) => (
  <Box
    sx={{
      width: 34,
      height: 34,
      display: 'grid',
      placeItems: 'center',
      flexShrink: 0,
      scale: scale,
    }}
  >
    {children}
  </Box>
);

const AppleBadgeIcon = () => (
  <StoreBadgeIconBox>
    <Box
      component="svg"
      viewBox="0 0 24 24"
      sx={{ width: 36, height: 36, fill: 'currentColor', color: '#fff' }}
    >
      <path d="M16.365 12.05c.02 2.15 1.885 2.868 1.906 2.878-.016.05-.297 1.016-1.002 2.014-.61.862-1.245 1.722-2.242 1.74-.978.02-1.293-.58-2.415-.58-1.122 0-1.472.56-2.398.6-.963.037-1.698-.938-2.314-1.798-1.26-1.822-2.223-5.15-.93-7.394.642-1.11 1.79-1.813 3.033-1.833.947-.018 1.84.64 2.416.64.576 0 1.656-.79 2.79-.676.474.02 1.805.19 2.66 1.442-.07.044-1.588.928-1.604 2.767ZM14.41 4.58c.514-.623.86-1.49.765-2.35-.74.03-1.635.49-2.165 1.112-.474.546-.888 1.425-.776 2.263.825.064 1.662-.42 2.176-1.025Z" />
    </Box>
  </StoreBadgeIconBox>
);

const GooglePlayBadgeIcon = () => (
  <StoreBadgeIconBox>
    <Box
      component="svg"
      viewBox="0 0 48 48"
      sx={{ width: 30, height: 30 }}
    >
      <path fill="#32c5ff" d="M6.72 5.08 27.5 24 6.72 42.92A4.1 4.1 0 0 1 5.5 40V8c0-1.07.43-2.05 1.22-2.92Z" />
      <path fill="#ffd54f" d="m32.02 28.12-4.52-4.12L6.72 42.92c.65.7 1.57 1.08 2.58 1.08.67 0 1.35-.17 1.96-.53l20.76-11.89Z" />
      <path fill="#ff6e6e" d="M32.02 19.88 11.26 7.99A3.88 3.88 0 0 0 9.3 7.46c-1 0-1.93.38-2.58 1.08L27.5 24l4.52-4.12Z" />
      <path fill="#8bc34a" d="M42.5 22.05c-.39 0-.78.1-1.13.3l-9.35 5.35L27.5 24l4.52-3.88 9.35 5.35c.35.2.74.3 1.13.3.83 0 1.5-.67 1.5-1.5s-.67-1.5-1.5-1.5Z" />
    </Box>
  </StoreBadgeIconBox>
);

const RuStoreBadgeIcon = () => (
  <StoreBadgeIconBox>
    <Box
      component="svg"
      viewBox="0 0 48 48"
      sx={{ width: 30, height: 30 }}
    >
      <rect x="6" y="6" width="36" height="36" rx="12" fill="#2563eb" />
      <path fill="#fff" d="M16 15h11.5c4.7 0 7.5 2.64 7.5 6.74 0 2.95-1.6 5.1-4.35 6.04L35 33h-5.95l-3.63-4.65H22V33h-6V15Zm6 8.73h4.4c1.66 0 2.6-.78 2.6-2.12 0-1.3-.94-2.06-2.6-2.06H22v4.18Z" />
    </Box>
  </StoreBadgeIconBox>
);

const WebBadgeIcon = () => (
  <StoreBadgeIconBox scale={2}>
    <SvgLogo invert size={34} />
  </StoreBadgeIconBox>
);

const StoreBadge: React.FC<LandingCardProps['actions'][number]> = ({
  overline,
  label,
  href,
  disabled,
  icon,
  onClick,
}) => {
  const isExternalLink = Boolean(href?.startsWith('http'));
  const isInteractive = isExternalLink || Boolean(onClick);

  return (
    <Box
      component={isExternalLink ? 'a' : isInteractive ? 'button' : 'div'}
      href={isExternalLink ? href : undefined}
      target={isExternalLink ? '_blank' : undefined}
      rel={isExternalLink ? 'noreferrer' : undefined}
      type={!isExternalLink && isInteractive ? 'button' : undefined}
      onClick={(event: React.MouseEvent<HTMLElement>) => {
        if (disabled || isExternalLink) return;
        event.preventDefault();
        onClick?.();
      }}
      sx={{
      display: 'flex',
      alignItems: 'center',
      gap: 1.5,
      px: 1.5,
      py: 1.2,
      minHeight: 68,
      borderRadius: 1.5,
      textDecoration: 'none',
      appearance: 'none',
      cursor: disabled ? 'default' : 'pointer',
      textAlign: 'left',
      width: '100%',
      font: 'inherit',
      bgcolor: disabled ? 'rgba(255,255,255,0.06)' : '#050608',
      color: disabled ? 'rgba(255,255,255,0.42)' : '#fff',
      border: disabled ? '1px solid rgba(255,255,255,0.08)' : '1px solid rgba(255,255,255,0.18)',
      boxShadow: disabled ? 'none' : '0 12px 28px rgba(0,0,0,0.22)',
      transition: 'transform 160ms ease, border-color 160ms ease, background-color 160ms ease',
      pointerEvents: disabled ? 'none' : 'auto',
      '&:hover': disabled
        ? undefined
        : {
            transform: 'translateY(-1px)',
            borderColor: 'rgba(255,255,255,0.3)',
            bgcolor: '#0a0d11',
          },
      }}
    >
      {icon}
      <Box sx={{ minWidth: 0 }}>
        <Typography
          sx={{
            fontSize: 11,
            lineHeight: 1.1,
            color: disabled ? 'inherit' : 'rgba(255,255,255,0.72)',
            letterSpacing: '0.04em',
          }}
        >
          {overline}
        </Typography>
        <Typography
          sx={{
            mt: 0.2,
            fontSize: 20,
            fontWeight: 800,
            lineHeight: 1.05,
            letterSpacing: '-0.02em',
          }}
        >
          {label}
        </Typography>
      </Box>
    </Box>
  );
};

const LandingCard: React.FC<LandingCardProps> = ({
  eyebrow,
  title,
  description,
  actions,
}) => (
  <Paper
    sx={{
      height: '100%',
      p: 3,
      borderRadius: 2,
      bgcolor: 'rgba(10, 14, 20, 0.72)',
      color: '#f3f6fb',
      border: '1px solid rgba(255,255,255,0.08)',
      backdropFilter: 'blur(18px)',
      WebkitBackdropFilter: 'blur(18px)',
      boxShadow: '0 30px 70px rgba(0,0,0,0.32)',
    }}
  >
      <Stack spacing={2.5} sx={{ height: '100%' }}>
      <Box>
        <Typography
          variant="overline"
          sx={{ color: 'rgba(255,255,255,0.48)', letterSpacing: '0.14em' }}
        >
          {eyebrow}
        </Typography>
        <Typography variant="h5" fontWeight={800} sx={{ mt: 0.5 }}>
          {title}
        </Typography>
      </Box>
      <Typography sx={{ color: 'rgba(243,246,251,0.76)', lineHeight: 1.65 }}>
        {description}
      </Typography>
      <Stack spacing={1.25} sx={{ mt: 'auto' }}>
        {actions.map((action) => <StoreBadge key={action.label} {...action} />)}
      </Stack>
    </Stack>
  </Paper>
);

export const LandingPage: React.FC<LandingPageProps> = ({
  iosUrl,
  playStoreUrl,
  ruStoreUrl,
  siteUrl,
  onSiteNavigate,
}) => {
  const [rooms, setRooms] = useState<DiscoveryRoom[]>([]);
  const [roomClock, setRoomClock] = useState(() => Date.now());
  useEffect(() => {
    let cancelled = false;
    const loadRooms = () => void fetch(`/api/social?deviceId=${encodeURIComponent(getDeviceId())}`, { credentials: 'include' })
      .then((response) => response.ok ? response.json() : null)
      .then((social) => {
        if (cancelled) return;
        setRooms([...new Map< string, DiscoveryRoom>((social?.rooms ?? []).map((room: DiscoveryRoom) => [room.roomId, room])).values()]);
      })
      .catch(() => undefined);
    loadRooms();
    const refreshOnFocus = () => loadRooms();
    window.addEventListener('focus', refreshOnFocus);
    return () => { cancelled = true; window.removeEventListener('focus', refreshOnFocus); };
  }, []);
  useEffect(() => {
    if (!rooms.some((room) => room.playback && !room.playback.paused)) return;
    const timer = window.setInterval(() => setRoomClock(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [rooms]);
  return (
  <Box sx={{ minHeight: '100vh', background: appBackdropGradient }}>
    <Container maxWidth="lg" sx={{ py: { xs: 4, md: 7 } }}>
      <Stack spacing={5}>
        <Stack spacing={2} alignItems="center" textAlign="center" sx={{ pt: { xs: 4, md: 7 } }}>
          <SvgLogo invert size={128} />
          <Typography variant="h4" fontWeight={900} sx={{ color: '#fff', letterSpacing: '-0.04em' }}>
            Watch
          </Typography>
          <Typography
            variant="h6"
            sx={{
              maxWidth: 700,
              color: 'rgba(243,246,251,0.72)',
              lineHeight: 1.7,
            }}
          >
            Social video player for watching together across web, mobile, and TV.
          </Typography>
        </Stack>

        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', md: 'repeat(3, minmax(0, 1fr))' },
            gap: 2,
          }}
        >
          <LandingCard
            eyebrow="iPhone & iPad"
            title="Get it on iOS"
            description="Install Watch from the App Store and open room invites directly on your device."
            actions={[
              {
                overline: iosUrl ? 'Download on the' : 'Coming soon to',
                label: 'App Store',
                href: iosUrl || undefined,
                disabled: !iosUrl,
                icon: <AppleBadgeIcon />,
              },
            ]}
          />
          <LandingCard
            eyebrow="Android"
            title="Get it on Android"
            description="Use the store you prefer. Both installs lead to the same Watch experience on phones and TVs."
            actions={[
              {
                overline: 'Get it on',
                label: 'Google Play',
                href: playStoreUrl,
                icon: <GooglePlayBadgeIcon />,
              },
              {
                overline: 'Available in',
                label: 'RuStore',
                href: ruStoreUrl,
                icon: <RuStoreBadgeIcon />,
              },
            ]}
          />
          <LandingCard
            eyebrow="Browser"
            title="Watch on Site"
            description="Open the web version to create a room, join by token, or start watching right away."
            actions={[
              {
                overline: 'Launch in your',
                label: 'Web Browser',
                href: siteUrl,
                icon: <WebBadgeIcon />,
                onClick: onSiteNavigate,
              },
            ]}
          />
        </Box>
        {!!rooms.length && <Stack spacing={2}>
          <Typography variant="h5" fontWeight={850} color="#fff">Открытые комнаты</Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3,minmax(0,1fr))' }, gap: 1.5 }}>
            {rooms.map((room) => {
              const positionMs = roomPosition(room, roomClock);
              const durationMs = Math.max(0, room.durationMs ?? 0);
              const playing = Boolean(room.playback && !room.playback.paused);
              const live = room.sourceType === 'webrtc_camera';
              const withHours = durationMs >= 3_600_000;
              const progress = durationMs > 0 ? Math.min(100, positionMs / durationMs * 100) : 0;
              return <Paper key={room.roomId} sx={{ position: 'relative', overflow: 'hidden', borderRadius: 2, color: '#fff', bgcolor: 'rgba(10,14,20,.72)', border: '1px solid rgba(255,255,255,.1)', backdropFilter: 'blur(18px)' }}>
              <Box sx={{ position: 'relative', aspectRatio: '16 / 9', bgcolor: 'rgba(0,0,0,.34)', backgroundImage: room.previewUrl ? `url(${room.previewUrl})` : 'linear-gradient(135deg, rgba(73,95,130,.28), rgba(8,10,15,.72))', backgroundSize: 'cover', backgroundPosition: 'center' }}>
                <Stack direction="row" spacing={.5} alignItems="center" sx={{ position: 'absolute', right: 10, top: 10, px: 1, py: .45, borderRadius: 999, bgcolor: 'rgba(4,7,11,.68)', backdropFilter: 'blur(8px)' }}><GroupsRoundedIcon sx={{ fontSize: 17 }}/><Typography variant="caption" fontWeight={800}>{room.onlineMembers}</Typography></Stack>
              </Box>
              <Box sx={{ p: 2 }}>
                <Typography fontWeight={800}>{room.ownerDisplayName || 'Моя комната'}</Typography>
                <Typography variant="body2" color="rgba(255,255,255,.56)" mt={.5}>{({ mine: 'На моём устройстве', friend: 'Комната с другом', following: 'Комната подписки', visited: 'Вы уже смотрели вместе' })[room.relationship]}</Typography>
                <Stack direction="row" spacing={.5} alignItems="center" mt={.7} color={playing ? '#72e8a5' : 'rgba(255,255,255,.72)'}>
                  {playing
                    ? <PlayArrowRoundedIcon sx={{ fontSize: 17 }}/>
                    : <PauseRoundedIcon sx={{ fontSize: 16 }}/>}
                  <Typography variant="caption" sx={{ fontFamily: 'monospace', color: 'inherit' }}>{live ? 'Прямой эфир' : durationMs > 0 ? `${formatPlaybackClock(positionMs, withHours)} / ${formatPlaybackClock(durationMs, withHours)}` : `${formatPlaybackClock(positionMs, false)} / --:--`}</Typography>
                </Stack>
                {room.currentDevicePresent
                  ? <Typography variant="caption" sx={{ display: 'block', mt: 1.5, color: '#72e8a5', fontWeight: 800 }}>Вы здесь</Typography>
                  : room.closingAt != null
                    ? <Typography variant="caption" sx={{ display: 'block', mt: 1.5, color: 'rgba(255,255,255,.55)', fontWeight: 800 }}>Закрывается…</Typography>
                    : <Button component="a" href={room.inviteToken ? `/join?token=${encodeURIComponent(room.inviteToken)}` : undefined} disabled={!room.inviteToken} size="small" sx={{ mt: 1.5, color: '#fff', bgcolor: 'rgba(255,255,255,.1)', borderRadius: '12px' }}>Войти</Button>}
              </Box>
              {!live && <Box sx={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, bgcolor: 'rgba(255,255,255,.08)' }}><Box sx={{ width: `${progress}%`, height: '100%', bgcolor: playing ? '#42d98b' : '#fff', transition: playing ? 'width 1s linear' : 'width 180ms ease' }}/></Box>}
            </Paper>})}
          </Box>
        </Stack>}
      </Stack>
    </Container>
  </Box>
  );
};
