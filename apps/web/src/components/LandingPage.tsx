import { useEffect, useMemo, useState } from 'react';
import {
  Avatar,
  Box,
  Button,
  Container,
  IconButton,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded';
import GroupsRoundedIcon from '@mui/icons-material/GroupsRounded';
import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import VolumeUpRoundedIcon from '@mui/icons-material/VolumeUpRounded';
import { IconBrandAppleFilled, IconBrandGooglePlay } from '@tabler/icons-react';
import { formatPlaybackClock, getDeviceId } from '../utils/watch';

interface LandingPageProps {
  iosUrl?: string;
  playStoreUrl: string;
  ruStoreUrl: string;
  siteUrl: string;
  onSiteNavigate?: () => void;
}

type DiscoveryRoom = {
  roomId: string;
  inviteToken?: string;
  ownerDisplayName?: string;
  relationship: 'mine' | 'friend' | 'following' | 'visited';
  sourceType: string;
  title?: string;
  durationMs?: number;
  playback?: { positionMs: number; paused: boolean; anchorStartedAtMs?: number | null; anchorPositionMs?: number | null };
  onlineMembers: number;
  currentDevicePresent?: boolean;
  previewUrl?: string | null;
  closingAt?: number | null;
};

const glass = {
  color: '#f7f8fb',
  bgcolor: 'rgba(13,16,22,.68)',
  border: '1px solid rgba(255,255,255,.11)',
  backdropFilter: 'blur(22px)',
  WebkitBackdropFilter: 'blur(22px)',
  boxShadow: '0 28px 80px rgba(0,0,0,.38)',
};

const roomPosition = (room: DiscoveryRoom, now: number) => {
  if (!room.playback) return 0;
  const base = room.playback.anchorPositionMs ?? room.playback.positionMs;
  const position = room.playback.paused || !room.playback.anchorStartedAtMs
    ? room.playback.positionMs
    : base + Math.max(0, now - room.playback.anchorStartedAtMs);
  return Math.min(Math.max(0, position), Math.max(0, room.durationMs ?? position));
};

const roomLabel = (room: DiscoveryRoom) => room.title || room.ownerDisplayName || 'Комната Watch';

const RoomCard = ({ room, now }: { room: DiscoveryRoom; now: number }) => {
  const positionMs = roomPosition(room, now);
  const durationMs = Math.max(0, room.durationMs ?? 0);
  const progress = durationMs ? Math.min(100, positionMs / durationMs * 100) : 0;
  const live = room.sourceType === 'webrtc_camera';
  const playing = Boolean(room.playback && !room.playback.paused);
  const withHours = durationMs >= 3_600_000;
  const canJoin = Boolean(room.inviteToken && room.closingAt == null);

  return (
    <Paper
      component={canJoin ? 'a' : 'article'}
      href={canJoin ? `/join?token=${encodeURIComponent(room.inviteToken!)}` : undefined}
      sx={{
        ...glass,
        display: 'block',
        overflow: 'hidden',
        borderRadius: '18px',
        textDecoration: 'none',
        transition: 'transform .25s ease, border-color .25s ease',
        '&:hover': canJoin ? { transform: 'translateY(-5px)', borderColor: 'rgba(255,255,255,.25)' } : undefined,
      }}
    >
      <Box sx={{ position: 'relative', aspectRatio: '16/9', bgcolor: '#10141b', background: room.previewUrl ? `linear-gradient(180deg, transparent 45%, rgba(4,6,9,.85)), url(${room.previewUrl}) center/cover` : 'radial-gradient(circle at 75% 20%, rgba(88,116,154,.45), transparent 38%), linear-gradient(135deg,#252b35,#090b10)' }}>
        <Stack direction="row" alignItems="center" spacing={.6} sx={{ position: 'absolute', top: 12, right: 12, px: 1, py: .5, borderRadius: '10px', bgcolor: 'rgba(4,6,10,.65)', backdropFilter: 'blur(10px)' }}>
          <GroupsRoundedIcon sx={{ fontSize: 16 }}/><Typography variant="caption" fontWeight={800}>{room.onlineMembers}</Typography>
        </Stack>
        <Stack direction="row" alignItems="center" spacing={.6} sx={{ position: 'absolute', left: 12, bottom: 12, color: playing ? '#8ff2b8' : 'rgba(255,255,255,.8)' }}>
          {playing ? (
            <PlayArrowRoundedIcon sx={{ fontSize: 18 }}/>
          ) : (
            <PauseRoundedIcon sx={{ fontSize: 17 }}/>
          )}
          <Typography variant="caption" sx={{ fontFamily: 'monospace', fontWeight: 700 }}>{live ? 'LIVE' : durationMs ? `${formatPlaybackClock(positionMs, withHours)} / ${formatPlaybackClock(durationMs, withHours)}` : '--:--'}</Typography>
        </Stack>
      </Box>
      <Box sx={{ p: 2.1 }}>
        <Typography fontWeight={850} noWrap>{roomLabel(room)}</Typography>
        <Stack direction="row" justifyContent="space-between" alignItems="center" mt={.7}>
          <Typography variant="body2" color="rgba(255,255,255,.5)" noWrap>{room.ownerDisplayName || 'Смотрите вместе'}</Typography>
          {canJoin && (
            <ArrowForwardRoundedIcon sx={{ fontSize: 20, color: 'rgba(255,255,255,.6)' }}/>
          )}
        </Stack>
      </Box>
      {!live && <Box sx={{ height: 3, bgcolor: 'rgba(255,255,255,.08)' }}><Box sx={{ height: '100%', width: `${progress}%`, bgcolor: '#fff', transition: playing ? 'width 1s linear' : undefined }}/></Box>}
    </Paper>
  );
};

const featureMotion = {
  transition: 'transform .45s cubic-bezier(.2,.8,.2,1), border-color .3s ease, box-shadow .3s ease',
  '&:hover': {
    transform: 'translateY(-7px)',
    borderColor: 'rgba(255,255,255,.2)',
    boxShadow: '0 34px 90px rgba(0,0,0,.42)',
  },
  '@media (prefers-reduced-motion: reduce)': {
    transition: 'none',
    '&:hover': { transform: 'none' },
  },
};

const FeatureVisual = ({
  image,
  eyebrow,
  title,
  text,
  children,
}: {
  image: string;
  eyebrow: string;
  title: string;
  text: string;
  children?: React.ReactNode;
}) => (
  <Paper
    component="article"
    sx={{
      ...glass,
      ...featureMotion,
      position: 'relative',
      isolation: 'isolate',
      minHeight: { xs: 460, md: 520 },
      overflow: 'hidden',
      borderRadius: { xs: '20px', md: '24px' },
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'flex-end',
      p: { xs: 2.5, sm: 3, lg: 3.5 },
      backgroundColor: '#11151c',
      '&:before': {
        content: '""',
        position: 'absolute',
        zIndex: -2,
        inset: 0,
        backgroundImage: `url(${image})`,
        backgroundPosition: 'center',
        backgroundSize: 'cover',
        transform: 'scale(1.015)',
      },
      '&:after': {
        content: '""',
        position: 'absolute',
        zIndex: -1,
        inset: 0,
        background: 'linear-gradient(180deg,rgba(5,7,10,.04) 16%,rgba(5,7,10,.25) 48%,rgba(5,7,10,.96) 86%), linear-gradient(115deg,rgba(4,6,9,.3),transparent 55%)',
      },
    }}
  >
    {children}
    <Typography variant="overline" sx={{ color: 'rgba(255,255,255,.58)', fontWeight: 800, letterSpacing: '.15em' }}>{eyebrow}</Typography>
    <Typography component="h3" sx={{ mt: .5, fontSize: { xs: 28, lg: 33 }, lineHeight: 1.05, letterSpacing: '-.045em', fontWeight: 900 }}>{title}</Typography>
    <Typography sx={{ mt: 1.2, maxWidth: 390, color: 'rgba(255,255,255,.62)', lineHeight: 1.55 }}>{text}</Typography>
  </Paper>
);

const BrandLogo = ({ footer = false }: { footer?: boolean }) => (
  <Stack direction="row" alignItems="center" spacing={footer ? 1.15 : 1.35}>
    <Box
      component="img"
      src="/logo-light.svg"
      alt=""
      aria-hidden="true"
      sx={{
        display: 'block',
        width: footer ? { xs: 48, md: 54 } : { xs: 54, md: 64 },
        height: footer ? { xs: 32, md: 36 } : { xs: 36, md: 43 },
        objectFit: 'contain',
        flex: '0 0 auto',
        filter: 'drop-shadow(0 8px 22px rgba(255,255,255,.11))',
      }}
    />
    <Typography fontSize={footer ? 19 : { xs: 22, md: 24 }} fontWeight={900} letterSpacing="-.04em">Watch</Typography>
  </Stack>
);

const RuStoreIcon = () => (
  <Box component="svg" viewBox="0 0 40 40" aria-hidden="true" sx={{ width: 27, height: 27, display: 'block' }}>
    <defs>
      <linearGradient id="rustore-icon-a" x1="7" y1="5" x2="34" y2="35" gradientUnits="userSpaceOnUse">
        <stop stopColor="#00D48A"/><stop offset="1" stopColor="#00A3FF"/>
      </linearGradient>
    </defs>
    <path fill="url(#rustore-icon-a)" d="M8.3 6.5A4.4 4.4 0 0 1 12 4.4h16a4.4 4.4 0 0 1 3.7 2.1l5.3 8.7a4.4 4.4 0 0 1 0 4.6l-5.3 8.7a4.4 4.4 0 0 1-3.7 2.1H12a4.4 4.4 0 0 1-3.7-2.1L3 19.8a4.4 4.4 0 0 1 0-4.6z"/>
    <path fill="#fff" d="M13 11.4h9.2c4.8 0 7.6 2.3 7.6 6.3 0 2.9-1.5 4.9-4.2 5.8l4.5 5.1h-6.4l-3.8-4.5h-1.6v4.5H13zm5.3 4.5v3.9h3.5c1.7 0 2.6-.6 2.6-2s-.9-1.9-2.6-1.9z"/>
  </Box>
);

const PlatformLink = ({ href, icon, title, caption, disabled }: { href?: string; icon: React.ReactNode; title: string; caption: string; disabled?: boolean }) => (
  <Box component={href && !disabled ? 'a' : 'div'} href={href} target={href?.startsWith('http') ? '_blank' : undefined} rel="noreferrer" sx={{ display: 'flex', alignItems: 'center', gap: 1.4, p: 1.4, minWidth: { xs: '100%', sm: 210 }, color: disabled ? 'rgba(255,255,255,.35)' : '#fff', textDecoration: 'none', borderRadius: '14px', transition: 'background .2s ease', '&:hover': href && !disabled ? { bgcolor: 'rgba(255,255,255,.07)' } : undefined }}>
    <Box sx={{ width: 40, height: 40, display: 'grid', placeItems: 'center', borderRadius: '12px', bgcolor: 'rgba(255,255,255,.08)' }}>{icon}</Box>
    <Box><Typography variant="caption" color="inherit" sx={{ opacity: .55 }}>{caption}</Typography><Typography fontWeight={800} lineHeight={1.15}>{title}</Typography></Box>
  </Box>
);

export const LandingPage = ({ iosUrl, playStoreUrl, ruStoreUrl, siteUrl, onSiteNavigate }: LandingPageProps) => {
  const [rooms, setRooms] = useState<DiscoveryRoom[]>([]);
  const [clock, setClock] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    const load = () => void fetch(`/api/social?deviceId=${encodeURIComponent(getDeviceId())}`, { credentials: 'include' })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => { if (!cancelled) setRooms([...new Map<string, DiscoveryRoom>((data?.rooms ?? []).map((room: DiscoveryRoom) => [room.roomId, room])).values()]); })
      .catch(() => undefined);
    load();
    window.addEventListener('focus', load);
    return () => { cancelled = true; window.removeEventListener('focus', load); };
  }, []);

  useEffect(() => {
    if (!rooms.some((room) => room.playback && !room.playback.paused)) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [rooms]);

  const featuredRoom = useMemo(() => rooms.find((room) => room.previewUrl) ?? rooms[0], [rooms]);
  const playerImage = featuredRoom?.previewUrl || '/landing/hero.webp';

  const openSite = (event: React.MouseEvent<HTMLElement>) => {
    if (!onSiteNavigate) return;
    event.preventDefault();
    onSiteNavigate();
  };

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: '#07090d', color: '#fff', overflow: 'hidden' }}>
      <Box sx={{ position: 'relative', minHeight: { xs: 760, md: 790 }, display: 'flex', flexDirection: 'column', '&:before': { content: '""', position: 'absolute', inset: 0, bgcolor: '#0d1118', backgroundImage: 'linear-gradient(90deg, rgba(5,7,10,.98) 5%, rgba(5,7,10,.72) 48%, rgba(5,7,10,.24)), linear-gradient(0deg,#07090d 0%, transparent 35%), url(/landing/hero.webp)', backgroundPosition: { xs: '68% center', md: 'center' }, backgroundSize: 'cover', backgroundRepeat: 'no-repeat', transform: 'scale(1.02)' } }}>
        <Container maxWidth="xl" sx={{ position: 'relative', zIndex: 1 }}>
          <Stack component="header" direction="row" alignItems="center" justifyContent="space-between" sx={{ height: { xs: 78, md: 92 } }}>
            <BrandLogo/>
            <Stack direction="row" spacing={1}>
              <Button component="a" href={siteUrl} onClick={openSite} sx={{ color: '#fff', display: { xs: 'none', sm: 'inline-flex' } }}>Войти</Button>
              <Button component="a" href={siteUrl} onClick={openSite} variant="contained" endIcon={<ArrowForwardRoundedIcon/>} sx={{ color: '#0a0b0e', bgcolor: '#fff', borderRadius: '12px', px: 2.2, fontWeight: 800, boxShadow: 'none', '&:hover': { bgcolor: '#e9ebef', boxShadow: 'none' } }}>Смотреть</Button>
            </Stack>
          </Stack>
        </Container>

        <Container maxWidth="xl" sx={{ position: 'relative', zIndex: 1, flex: 1, display: 'flex', alignItems: 'center', pb: { xs: 9, md: 12 } }}>
          <Box sx={{ width: '100%', display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 600px) minmax(360px, 1fr)' }, gap: { xs: 6, md: 8 }, alignItems: 'center' }}>
            <Box>
              <Typography variant="overline" sx={{ color: 'rgba(255,255,255,.55)', letterSpacing: '.2em', fontWeight: 700 }}>ОДНО КИНО. ОДИН МОМЕНТ.</Typography>
              <Typography component="h1" sx={{ mt: 2, fontSize: { xs: '3.25rem', sm: '4.6rem', lg: '5.4rem' }, fontWeight: 900, lineHeight: .96, letterSpacing: '-.065em', maxWidth: 620 }}>Смотрите вместе.<br/><Box component="span" sx={{ color: 'rgba(255,255,255,.42)' }}>Где угодно.</Box></Typography>
              <Typography sx={{ mt: 3, maxWidth: 550, color: 'rgba(255,255,255,.63)', fontSize: { xs: 17, md: 19 }, lineHeight: 1.65 }}>Создайте комнату, пригласите друзей и смотрите видео синхронно — с реакциями, голосом и живым присутствием.</Typography>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.3} mt={4} alignItems={{ sm: 'center' }}>
                <Button component="a" href={siteUrl} onClick={openSite} variant="contained" startIcon={<PlayArrowRoundedIcon/>} sx={{ minHeight: 52, px: 3, bgcolor: '#fff', color: '#090b0f', borderRadius: '13px', fontWeight: 850, boxShadow: '0 12px 34px rgba(0,0,0,.3)', '&:hover': { bgcolor: '#e9ebef' } }}>Смотреть в браузере</Button>
                <Button href="#apps" sx={{ minHeight: 52, px: 2.5, color: '#fff', borderRadius: '13px' }}>Скачать приложение</Button>
              </Stack>
            </Box>

            <Paper sx={{ ...glass, display: 'block', ml: 'auto', width: 'min(100%, 570px)', borderRadius: { xs: '17px', md: '22px' }, p: { xs: .8, md: 1.2 }, transform: { md: 'perspective(1100px) rotateY(-3deg) rotateX(1deg)' } }}>
              <Box sx={{ position: 'relative', aspectRatio: '16/9', overflow: 'hidden', borderRadius: '15px', bgcolor: '#171c24', background: `linear-gradient(0deg,rgba(4,6,9,.55),transparent 55%), url(${playerImage}) center/cover` }}>
                <Stack direction="row" spacing={-.8} sx={{ position: 'absolute', top: 15, right: 15 }}>{['А','М','К'].map((letter, index) => <Avatar key={letter} sx={{ width: 31, height: 31, fontSize: 12, bgcolor: ['#536376','#765c57','#4c675d'][index], border: '2px solid #101318' }}>{letter}</Avatar>)}</Stack>
                <Box sx={{ position: 'absolute', left: 18, right: 18, bottom: 17 }}>
                  <Stack direction="row" alignItems="center" spacing={1.2}><IconButton sx={{ width: 38, height: 38, color: '#090b0e', bgcolor: '#fff', '&:hover': { bgcolor: '#fff' } }}><PauseRoundedIcon/></IconButton><Box sx={{ flex: 1, height: 3, bgcolor: 'rgba(255,255,255,.24)', borderRadius: 2 }}><Box sx={{ width: '56%', height: '100%', bgcolor: '#fff' }}/></Box><Typography variant="caption" sx={{ fontFamily: 'monospace' }}>42:18</Typography><VolumeUpRoundedIcon sx={{ fontSize: 20 }}/></Stack>
                </Box>
                <Typography sx={{ position: 'absolute', left: '50%', top: '46%', transform: 'translate(-50%,-50%)', fontSize: 36, filter: 'drop-shadow(0 4px 8px #000)' }}>👏</Typography>
              </Box>
              <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: .8, pt: 1.2, pb: .2 }}><Stack direction="row" spacing={1} alignItems="center"><Box sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: '#72e8a5' }}/><Typography variant="caption" color="rgba(255,255,255,.55)">Синхронизация включена</Typography></Stack><Typography variant="caption" color="rgba(255,255,255,.38)">3 участника</Typography></Stack>
            </Paper>
          </Box>
        </Container>
      </Box>

      <Container maxWidth="xl" sx={{ pt: { xs: 2, md: 3 }, pb: rooms.length ? { xs: 10, md: 15 } : { xs: 5, md: 7 } }}>
        <Box sx={{ mb: { xs: 4, md: 5.5 }, maxWidth: 760 }}>
          <Typography variant="overline" sx={{ color: 'rgba(255,255,255,.4)', fontWeight: 800, letterSpacing: '.18em' }}>РАССТОЯНИЕ БОЛЬШЕ НЕ МЕШАЕТ</Typography>
          <Typography component="h2" sx={{ mt: 1, fontSize: { xs: 38, sm: 52, md: 62 }, lineHeight: .98, letterSpacing: '-.055em', fontWeight: 900 }}>Один вечер.<br/><Box component="span" sx={{ color: 'rgba(255,255,255,.38)' }}>Ощущение, что все рядом.</Box></Typography>
        </Box>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3,minmax(0,1fr))' }, gap: { xs: 2, md: 2.2 } }}>
          <FeatureVisual image="/landing/sync.webp" eyebrow="ОДИН ТАЙМЛАЙН" title="Всегда синхронно" text="Пауза, перемотка и продолжение происходят одновременно у всех участников.">
            <Stack direction="row" alignItems="center" spacing={1} sx={{ position: 'absolute', top: 20, left: 20, px: 1.3, py: .8, borderRadius: '11px', bgcolor: 'rgba(8,11,16,.64)', border: '1px solid rgba(255,255,255,.12)', backdropFilter: 'blur(14px)' }}><Box sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: '#75e4a4', boxShadow: '0 0 14px rgba(117,228,164,.7)' }}/><Typography variant="caption" fontWeight={800}>Синхронизация включена</Typography></Stack>
          </FeatureVisual>
          <FeatureVisual image="/landing/people.webp" eyebrow="ЖИВОЕ ПРИСУТСТВИЕ" title="Люди рядом" text="Голос, видео и реакции превращают обычный просмотр в живой вечер с друзьями.">
            <Stack direction="row" spacing={-.8} sx={{ position: 'absolute', top: 20, right: 20 }}>{['А','М','К','+2'].map((letter, index) => <Avatar key={letter} sx={{ width: 36, height: 36, fontSize: 12, bgcolor: ['#536376','#765c57','#4c675d','#242b35'][index], border: '2px solid rgba(8,11,16,.9)', backdropFilter: 'blur(10px)' }}>{letter}</Avatar>)}</Stack>
          </FeatureVisual>
          <FeatureVisual image="/landing/qr.webp" eyebrow="БЕЗ ПАРОЛЕЙ" title="Один QR — любой экран" text="Телефон, браузер, планшет или телевизор подключаются к комнате за одно движение."/>
        </Box>
      </Container>

      {!!rooms.length && <Box sx={{ py: { xs: 8, md: 13 }, background: 'linear-gradient(180deg,#0a0d12,#07090d)' }}><Container maxWidth="xl">
        <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'end' }} spacing={2} mb={4}>
          <Box><Typography variant="overline" color="rgba(255,255,255,.42)" letterSpacing=".16em">ПРЯМО СЕЙЧАС</Typography><Typography variant="h3" fontWeight={900} letterSpacing="-.045em" mt={.5}>Доступные вам комнаты</Typography></Box>
          <Button component="a" href={siteUrl} onClick={openSite} endIcon={<ArrowForwardRoundedIcon/>} sx={{ color: '#fff', alignSelf: { xs: 'flex-start', sm: 'auto' } }}>Открыть Watch</Button>
        </Stack>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2,minmax(0,1fr))', lg: 'repeat(3,minmax(0,1fr))' }, gap: 2 }}>{rooms.slice(0, 6).map((room) => <RoomCard key={room.roomId} room={room} now={clock}/>)}</Box>
      </Container></Box>}

      <Container id="apps" maxWidth="xl" sx={{ pt: rooms.length ? { xs: 9, md: 14 } : { xs: 4, md: 6 }, pb: { xs: 9, md: 14 } }}>
        <Paper sx={{ ...glass, borderRadius: { xs: '20px', md: '24px' }, p: { xs: 3, md: 5 }, background: 'radial-gradient(circle at 90% 20%,rgba(98,120,150,.2),transparent 32%),rgba(13,16,22,.68)' }}>
          <Stack direction={{ xs: 'column', lg: 'row' }} justifyContent="space-between" alignItems={{ lg: 'center' }} spacing={4}>
            <Box sx={{ maxWidth: 520 }}><Typography variant="h4" fontWeight={900} letterSpacing="-.04em">Watch всегда с вами</Typography><Typography color="rgba(255,255,255,.52)" mt={1.2} lineHeight={1.65}>Начните на телефоне, продолжите на телевизоре. Все устройства связаны одним профилем.</Typography></Box>
            <Stack direction={{ xs: 'column', sm: 'row' }} flexWrap="wrap" gap={.8} sx={{ minWidth: { lg: 660 } }}>
              <PlatformLink href={iosUrl} disabled={!iosUrl} icon={<IconBrandAppleFilled size={27} stroke={1.7}/>} caption={iosUrl ? 'Загрузите в' : 'Скоро в'} title="App Store"/>
              <PlatformLink href={playStoreUrl} icon={<IconBrandGooglePlay size={28} stroke={1.7}/>} caption="Доступно в" title="Google Play"/>
              <PlatformLink href={ruStoreUrl} icon={<RuStoreIcon/>} caption="Доступно в" title="RuStore"/>
            </Stack>
          </Stack>
        </Paper>
      </Container>

      <Box component="footer" sx={{ borderTop: '1px solid rgba(255,255,255,.08)' }}><Container maxWidth="xl"><Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} spacing={2} py={4}><BrandLogo footer/><Stack direction="row" spacing={3}><Typography component="a" href={siteUrl} onClick={openSite} color="rgba(255,255,255,.5)" sx={{ textDecoration: 'none' }}>Открыть</Typography><Typography component="a" href="#apps" color="rgba(255,255,255,.5)" sx={{ textDecoration: 'none' }}>Приложения</Typography></Stack><Typography variant="caption" color="rgba(255,255,255,.3)">Смотрите вместе</Typography></Stack></Container></Box>
    </Box>
  );
};
