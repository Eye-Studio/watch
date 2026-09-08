import { useEffect, useRef, useState } from 'react';
import {
  Box,
  Button,
  IconButton,
  Paper,
  Portal,
  Stack,
  Typography,
} from '@mui/material';
import DevicesRoundedIcon from '@mui/icons-material/DevicesRounded';
import PersonAddAltRoundedIcon from '@mui/icons-material/PersonAddAltRounded';
import GroupsRoundedIcon from '@mui/icons-material/GroupsRounded';
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded';
import LogoutRoundedIcon from '@mui/icons-material/LogoutRounded';
import PeopleAltRoundedIcon from '@mui/icons-material/PeopleAltRounded';
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import QrCode2RoundedIcon from '@mui/icons-material/QrCode2Rounded';
import QrCodeScannerRoundedIcon from '@mui/icons-material/QrCodeScannerRounded';
import { DeviceIcon, type Device, type WatchUser } from './AuthProfileDialog';
import { useWatchLocale } from '../i18n/LocaleProvider';
import { formatPlaybackClock, getDeviceId } from '../utils/watch';
import type { SourceType } from '../types/watch';
import { withRuntimeBase } from '../runtimeBase';

type DiscoveryRoom = {
  roomId: string;
  inviteToken?: string;
  ownerDisplayName?: string;
  relationship: 'mine' | 'friend' | 'following' | 'visited';
  sourceType?: SourceType;
  onlineMembers: number;
  currentDevicePresent?: boolean;
  previewUrl?: string | null;
  durationMs?: number;
  playback?: { positionMs: number; paused: boolean; anchorStartedAtMs?: number | null; anchorPositionMs?: number | null; updatedAt: number };
  closingAt?: number | null;
};

type SocialSnapshot = {
  friends?: WatchUser[];
  followers?: WatchUser[];
  following?: WatchUser[];
  incoming?: WatchUser[];
  outgoing?: WatchUser[];
  history?: HistoryEntry[];
};

type HistoryEntry = {
  roomId: string;
  title?: string;
  sourceType?: SourceType;
  ownerDisplayName?: string;
  durationMs?: number;
  positionMs?: number;
  paused?: boolean;
  watchedAt: number;
  active?: boolean;
  inviteToken?: string;
  onlineMembers?: number;
};

interface WatchHomeProps {
  user: WatchUser | null;
  unread: number;
  devices: Device[];
  rooms: DiscoveryRoom[];
  clock: number;
  qrImageSrc: string | null;
  qrLink: string;
  canScanQr: boolean;
  onScanQr: () => void;
  onCopyQr: () => void;
  onOpenProfile: () => void;
  onRevokeDevice: (device: Device) => void;
  onJoinRoom: (room: DiscoveryRoom) => void;
  onTransitionEnd: () => void;
  leaving: boolean;
}

const glass = {
  color: '#fff',
  bgcolor: 'rgba(12,16,23,.62)',
  backgroundImage: 'linear-gradient(145deg, rgba(255,255,255,.075), rgba(255,255,255,.018))',
  border: '1px solid rgba(255,255,255,.105)',
  boxShadow: '0 24px 70px rgba(0,0,0,.3)',
  backdropFilter: 'blur(24px)',
  WebkitBackdropFilter: 'blur(24px)',
} as const;

const roomPosition = (room: DiscoveryRoom, now: number) => {
  const playback = room.playback;
  if (!playback) return 0;
  const base = playback.anchorPositionMs ?? playback.positionMs ?? 0;
  const position = playback.paused || !playback.anchorStartedAtMs ? playback.positionMs : base + Math.max(0, now - playback.anchorStartedAtMs);
  return Math.min(Math.max(0, position), Math.max(0, room.durationMs ?? position));
};

const SectionTitle = ({ icon, children, action }: { icon: React.ReactNode; children: React.ReactNode; action?: React.ReactNode }) => (
  <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: { xs: 1.25, sm: 1.75 } }}>
    <Box sx={{ color: 'rgba(255,255,255,.55)', display: 'grid', placeItems: 'center', '& .MuiSvgIcon-root': { fontSize: 20 } }}>{icon}</Box>
    <Typography variant="h6" fontWeight={850} letterSpacing="-.02em">{children}</Typography>
    {action && <Box sx={{ ml: 'auto !important' }}>{action}</Box>}
  </Stack>
);

const RoomCard = ({ room, now, onJoin, compact = false }: { room: DiscoveryRoom; now: number; onJoin: () => void; compact?: boolean }) => {
  const position = roomPosition(room, now);
  const duration = Math.max(0, room.durationMs ?? 0);
  const live = room.sourceType === 'webrtc_camera';
  const progress = duration ? Math.min(100, position / duration * 100) : 0;
  const withHours = duration >= 3_600_000;
  const relationship = { mine: 'Моя комната', friend: 'Комната друга', following: 'По подписке', visited: 'Смотрели раньше' }[room.relationship];
  return <Paper component="article" elevation={0} sx={{ ...glass, minWidth: 0, overflow: 'hidden', borderRadius: '16px', boxShadow: '0 16px 36px rgba(0,0,0,.22)', transition: 'transform 180ms ease, border-color 180ms ease, box-shadow 180ms ease', '@media (hover: hover)': { '&:hover': { transform: 'translateY(-3px)', borderColor: 'rgba(255,255,255,.18)', boxShadow: '0 22px 48px rgba(0,0,0,.3)' } } }}>
    <Box sx={{ position: 'relative', aspectRatio: compact ? '2 / 1' : '16 / 9', background: room.previewUrl ? `center / cover url(${room.previewUrl})` : 'radial-gradient(circle at 25% 15%, rgba(102,121,154,.5), transparent 42%), linear-gradient(145deg,#222a36,#080a0f)' }}>
      <Stack direction="row" spacing={.45} alignItems="center" sx={{ position: 'absolute', top: 9, right: 9, px: .8, py: .35, borderRadius: '9px', bgcolor: 'rgba(3,5,9,.7)', backdropFilter: 'blur(8px)' }}>
        <GroupsRoundedIcon sx={{ fontSize: 15 }}/><Typography variant="caption" fontWeight={800}>{room.onlineMembers}</Typography>
      </Stack>
      {!room.currentDevicePresent && room.inviteToken && room.closingAt == null && <IconButton aria-label="Открыть комнату в новой вкладке" onClick={onJoin} sx={{ position: 'absolute', inset: 0, m: 'auto', width: 48, height: 48, color: '#101319', bgcolor: 'rgba(255,255,255,.9)', boxShadow: '0 10px 30px rgba(0,0,0,.34)', '&:hover': { bgcolor: '#fff', transform: 'scale(1.06)' } }}><PlayArrowRoundedIcon/></IconButton>}
      {room.currentDevicePresent && <Typography variant="caption" fontWeight={850} sx={{ position: 'absolute', left: 9, top: 9, px: .8, py: .35, borderRadius: '8px', color: '#86f3b4', bgcolor: 'rgba(3,20,12,.7)' }}>Вы здесь</Typography>}
      {room.closingAt != null && !room.currentDevicePresent && <Typography variant="caption" fontWeight={850} sx={{ position: 'absolute', left: 9, top: 9, px: .8, py: .35, borderRadius: '8px', color: '#ffd58a', bgcolor: 'rgba(28,17,3,.76)' }}>Комната закрывается…</Typography>}
    </Box>
    <Box sx={{ p: compact ? 1.35 : { xs: 1.5, sm: 1.75 } }}>
      <Typography fontWeight={850} noWrap>{room.ownerDisplayName || relationship}</Typography>
      <Stack direction="row" alignItems="center" spacing={.7} sx={{ mt: .45, color: 'rgba(255,255,255,.52)' }}>
        <Typography variant="caption" noWrap>{relationship}</Typography><Box sx={{ width: 3, height: 3, borderRadius: '50%', bgcolor: 'currentColor' }}/>
        <Typography variant="caption" noWrap sx={{ fontFamily: 'monospace', fontVariantNumeric: 'tabular-nums' }}>{live ? 'В эфире' : duration ? `${formatPlaybackClock(position, withHours)} / ${formatPlaybackClock(duration, withHours)}` : '--:--'}</Typography>
      </Stack>
    </Box>
    {!live && <Box sx={{ height: 3, bgcolor: 'rgba(255,255,255,.07)' }}><Box sx={{ height: '100%', width: `${progress}%`, bgcolor: '#fff', boxShadow: '0 0 9px rgba(255,255,255,.5)' }}/></Box>}
  </Paper>;
};

const HistoryCard = ({ item, onJoin, locale }: { item: HistoryEntry; onJoin: () => void; locale: 'ru' | 'en' }) => {
  const duration = Math.max(0, item.durationMs ?? 0);
  const position = Math.min(Math.max(0, item.positionMs ?? 0), duration || Number.MAX_SAFE_INTEGER);
  const withHours = duration >= 3_600_000;
  const watchedAt = new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-US', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(item.watchedAt));
  return <Paper elevation={0} sx={{ ...glass, minWidth: 0, px: { xs: 1.25, sm: 1.5 }, py: 1.05, borderRadius: '13px', boxShadow: '0 10px 28px rgba(0,0,0,.18)', transition: 'border-color 180ms ease, background-color 180ms ease', '@media (hover: hover)': { '&:hover': { borderColor: 'rgba(255,255,255,.17)', bgcolor: 'rgba(18,23,31,.72)' } } }}>
    <Stack direction="row" alignItems="center" spacing={1.2}>
      <HistoryRoundedIcon sx={{ flex: '0 0 auto', color: 'rgba(255,255,255,.38)', fontSize: 20 }}/>
      <Box minWidth={0} flex={1}>
        <Typography fontWeight={800} noWrap sx={{ fontSize: { xs: '.9rem', sm: '.96rem' } }}>{item.title || 'Совместный просмотр'}</Typography>
        <Stack direction="row" spacing={.65} alignItems="center" color="rgba(255,255,255,.48)" minWidth={0}>
          <Typography variant="caption" noWrap>{watchedAt}</Typography>
          <Box sx={{ width: 3, height: 3, flex: '0 0 auto', borderRadius: '50%', bgcolor: 'currentColor' }}/>
          <Typography variant="caption" noWrap>{item.ownerDisplayName ? (locale === 'en' ? `with ${item.ownerDisplayName}` : `с ${item.ownerDisplayName}`) : 'в Watch'}</Typography>
          {duration > 0 && <><Box sx={{ width: 3, height: 3, flex: '0 0 auto', borderRadius: '50%', bgcolor: 'currentColor' }}/><Typography variant="caption" noWrap sx={{ fontFamily: 'monospace' }}>{formatPlaybackClock(position, withHours)}</Typography></>}
        </Stack>
      </Box>
      {item.active && item.inviteToken && <IconButton aria-label="Продолжить просмотр" onClick={onJoin} size="small" sx={{ flex: '0 0 auto', width: 34, height: 34, color: '#101319', bgcolor: '#fff', '&:hover': { bgcolor: '#e9edf2' } }}><PlayArrowRoundedIcon fontSize="small"/></IconButton>}
    </Stack>
  </Paper>;
};

const PeopleList = ({ title, people }: { title: string; people?: WatchUser[] }) => <Box>
  <Typography fontWeight={820} sx={{ mb: 1, color: 'rgba(255,255,255,.72)' }}>{title}</Typography>
  <Paper elevation={0} sx={{ ...glass, p: .8, borderRadius: '15px' }}>
    {people?.length ? <Stack>{people.map((person, index) => <Stack key={person.id} direction="row" alignItems="center" spacing={1.15} sx={{ p: 1, borderBottom: index < people.length - 1 ? '1px solid rgba(255,255,255,.06)' : 0 }}>
      <Box component="img" src={person.avatarUrl || withRuntimeBase('/logo-light.svg')} alt="" sx={{ width: 42, height: 42, borderRadius: '50%', objectFit: 'cover', bgcolor: 'rgba(255,255,255,.08)' }}/>
      <Box minWidth={0}><Typography fontWeight={760} noWrap>{person.displayName || person.email || 'Пользователь Watch'}</Typography><Typography variant="caption" color="rgba(255,255,255,.43)" noWrap>watch/{person.shareId}</Typography></Box>
    </Stack>)}</Stack> : <Typography sx={{ p: 1.2 }} color="rgba(255,255,255,.45)">Пока никого.</Typography>}
  </Paper>
</Box>;

export const WatchHome = ({ user, unread, devices, rooms, clock, qrImageSrc, qrLink, canScanQr, onScanQr, onCopyQr, onOpenProfile, onRevokeDevice, onJoinRoom, onTransitionEnd, leaving }: WatchHomeProps) => {
  const { locale } = useWatchLocale();
  const [social, setSocial] = useState<SocialSnapshot>({});
  const [section, setSection] = useState<'home' | 'rooms' | 'devices' | 'history' | 'friends' | 'follows'>('home');
  const [qrCopied, setQrCopied] = useState(false);
  const [qrSpotlight, setQrSpotlight] = useState(false);
  const qrSpotlightTimer = useRef<number | null>(null);
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const load = () => void fetch(`/api/social?deviceId=${encodeURIComponent(getDeviceId())}`, { credentials: 'include' }).then((response) => response.ok ? response.json() : null).then((payload) => { if (!cancelled && payload) setSocial(payload); }).catch(() => undefined);
    load();
    window.addEventListener('focus', load);
    return () => { cancelled = true; window.removeEventListener('focus', load); };
  }, [userId]);
  const currentSocial = userId ? social : {};
  const history = currentSocial.history ?? [];
  const continueHistory = history.filter((item) => item.active && item.inviteToken && (item.positionMs ?? 0) > 0).slice(0, 4);
  const tabs = [
    { id: 'home' as const, label: 'Главная', icon: <PlayArrowRoundedIcon/> },
    { id: 'rooms' as const, label: 'Комнаты', icon: <GroupsRoundedIcon/> },
    { id: 'devices' as const, label: 'Устройства', icon: <DevicesRoundedIcon/> },
    { id: 'history' as const, label: 'История', icon: <HistoryRoundedIcon/> },
    { id: 'friends' as const, label: 'Друзья', icon: <PeopleAltRoundedIcon/> },
    { id: 'follows' as const, label: 'Подписки', icon: <PersonAddAltRoundedIcon/> },
  ];
  const greetingName = (user?.displayName || (locale === 'en' ? 'friend' : 'друг')).split(' ')[0];
  const greeting = user ? (locale === 'en' ? `Hello, ${greetingName}` : `Привет, ${greetingName}`) : (locale === 'en' ? 'Watch together' : 'Смотри вместе');
  const roomsSummary = rooms.length
    ? (locale === 'en'
      ? `${rooms.length} ${rooms.length === 1 ? 'room available' : 'rooms available'} right now`
      : `${rooms.length} ${rooms.length === 1 ? 'комната доступна' : 'комнаты доступны'} прямо сейчас`)
    : (locale === 'en' ? 'Create a room or connect another device' : 'Создай комнату или подключи другое устройство');
  const show = (id: typeof section) => section === id || (section === 'home' && (id === 'rooms' || id === 'devices'));
  const copyQr = () => {
    if (!qrLink) return;
    onCopyQr();
    setQrCopied(true);
    window.setTimeout(() => setQrCopied(false), 1800);
  };
  const closeQrSpotlight = () => {
    if (qrSpotlightTimer.current != null) window.clearTimeout(qrSpotlightTimer.current);
    qrSpotlightTimer.current = null;
    setQrSpotlight(false);
  };
  const toggleQrSpotlight = () => {
    if (qrSpotlight) {
      closeQrSpotlight();
      return;
    }
    setQrSpotlight(true);
    qrSpotlightTimer.current = window.setTimeout(closeQrSpotlight, 5000);
  };
  useEffect(() => () => {
    if (qrSpotlightTimer.current != null) window.clearTimeout(qrSpotlightTimer.current);
  }, []);
  useEffect(() => {
    if (!qrSpotlight) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') closeQrSpotlight(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [qrSpotlight]);
  return <Box onAnimationEnd={onTransitionEnd} sx={{ width: '100%', minHeight: '100vh', animation: leaving ? 'homeOut 320ms ease both' : 'homeIn 360ms cubic-bezier(.22,1,.36,1) both', '@keyframes homeIn': { from: { opacity: 0, transform: 'translateY(18px)' }, to: { opacity: 1, transform: 'none' } }, '@keyframes homeOut': { to: { opacity: 0, transform: 'scale(.985)' } }, '@media (prefers-reduced-motion: reduce)': { animationDuration: '1ms' } }}>
    {qrSpotlight && <Portal><Box role="dialog" aria-modal="true" aria-label="QR-код устройства для сканирования" tabIndex={-1} autoFocus onClick={closeQrSpotlight} sx={{ position: 'fixed', zIndex: 1600, inset: 0, display: 'grid', placeItems: 'center', p: 2, bgcolor: 'rgba(1,3,7,.72)', backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)', cursor: 'pointer', outline: 0, animation: 'qrBackdropIn 220ms ease both', '@keyframes qrBackdropIn': { from: { opacity: 0 }, to: { opacity: 1 } }, '@media (prefers-reduced-motion: reduce)': { animationDuration: '1ms' } }}>
      <Paper elevation={0} sx={{ ...glass, p: { xs: 1.5, sm: 2 }, borderRadius: '20px', pointerEvents: 'none', animation: 'qrSlideToCenter 420ms cubic-bezier(.2,.86,.24,1) both', '@keyframes qrSlideToCenter': { from: { opacity: .2, transform: { xs: 'translate(22vw,-35vh) scale(.28)', md: 'translate(40vw,-38vh) scale(.24)' } }, to: { opacity: 1, transform: 'translate(0,0) scale(1)' } }, '@media (prefers-reduced-motion: reduce)': { animationDuration: '1ms' } }}>
        <Box sx={{ width: 'min(72vw, 360px)', aspectRatio: '1', p: 1, display: 'grid', placeItems: 'center', bgcolor: '#fff', borderRadius: '14px' }}>
          {qrImageSrc
            ? <Box component="img" src={qrImageSrc} alt="QR-код устройства" sx={{ display: 'block', width: '100%', height: '100%' }}/>
            : <QrCode2RoundedIcon sx={{ color: '#151920', fontSize: 96 }}/>
          }
        </Box>
        <Typography align="center" sx={{ mt: 1.25, fontWeight: 800 }}>Нажмите ещё раз, чтобы закрыть</Typography>
        <Typography align="center" variant="caption" color="rgba(255,255,255,.5)">Закроется автоматически через 5 секунд</Typography>
      </Paper>
    </Box></Portal>}
    <Box sx={{ width: 'min(1320px, 100%)', mx: 'auto', px: 0, pt: { xs: 9, md: 10.5 }, pb: { xs: 12, md: 6 } }}>
      <Stack direction="row" alignItems="center" spacing={{ xs: 1.25, sm: 2 }} sx={{ mb: { xs: 3, md: 4.5 }, px: { xs: .25, sm: .5 } }}>
        <Box minWidth={0} flex={1}>
          <Typography sx={{ fontSize: { xs: '1.75rem', sm: '2.15rem' }, lineHeight: 1.08 }} fontWeight={900} letterSpacing="-.045em">{greeting}</Typography>
          <Typography color="rgba(255,255,255,.5)" mt={.65} sx={{ fontSize: { xs: '.92rem', sm: '1rem' } }}>{roomsSummary}</Typography>
        </Box>
        <Paper elevation={0} sx={{ ...glass, flex: '0 0 auto', p: .65, pr: { xs: .65, sm: 1 }, borderRadius: '14px' }}>
          <Stack direction="row" alignItems="center" spacing={1}>
            <Box onClick={toggleQrSpotlight} role="button" tabIndex={qrLink ? 0 : -1} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleQrSpotlight(); } }} aria-label="Показать QR-код устройства" sx={{ width: { xs: 66, sm: 78 }, height: { xs: 66, sm: 78 }, p: .45, display: 'grid', placeItems: 'center', bgcolor: '#fff', borderRadius: '10px', cursor: qrLink ? 'pointer' : 'default', transition: 'transform 160ms ease', '@media (hover: hover)': { '&:hover': { transform: 'scale(1.035)' } } }}>
              {qrImageSrc
                ? <Box component="img" src={qrImageSrc} alt="QR-код устройства" sx={{ display: 'block', width: '100%', height: '100%' }}/>
                : <QrCode2RoundedIcon sx={{ color: '#151920', fontSize: 30 }}/>
              }
            </Box>
            <Box sx={{ display: { xs: 'none', sm: 'block' }, width: 128 }}>
              <Typography fontWeight={850} fontSize={13}>{qrCopied ? 'Ссылка скопирована' : 'QR устройства'}</Typography>
              <Button size="small" onClick={copyQr} disabled={!qrLink} sx={{ minWidth: 0, mt: .1, p: 0, color: qrCopied ? '#75eaa8' : 'rgba(255,255,255,.52)', fontSize: 11, lineHeight: 1.25, textTransform: 'none' }}>{qrCopied ? 'Скопировано' : 'Копировать ссылку'}</Button>
            </Box>
            {canScanQr && <IconButton aria-label="Сканировать QR" onClick={onScanQr} sx={{ color: '#fff', bgcolor: 'rgba(255,255,255,.08)', '&:hover': { bgcolor: 'rgba(255,255,255,.14)' } }}><QrCodeScannerRoundedIcon/></IconButton>}
          </Stack>
        </Paper>
        {unread > 0 && <Typography variant="caption" onClick={onOpenProfile} sx={{ px: 1, py: .5, borderRadius: '9px', cursor: 'pointer', color: '#fff', bgcolor: '#e54d61' }}>{unread > 99 ? '99+' : unread}</Typography>}
      </Stack>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', md: '184px minmax(0,1fr)', lg: '196px minmax(0,1fr)' }, gap: { xs: 0, md: 3.5, lg: 4.5 } }}>
        <Stack component="nav" spacing={.65} sx={{ display: { xs: 'none', md: 'flex' }, position: 'sticky', top: 92, alignSelf: 'start', p: .75, borderRadius: '16px', bgcolor: 'rgba(7,10,15,.26)', border: '1px solid rgba(255,255,255,.045)' }}>
          {tabs.map((tab) => <Button key={tab.id} onClick={() => setSection(tab.id)} startIcon={tab.icon} sx={{ justifyContent: 'flex-start', px: 1.5, py: 1.1, color: section === tab.id ? '#fff' : 'rgba(255,255,255,.48)', bgcolor: section === tab.id ? 'rgba(255,255,255,.1)' : 'transparent', borderRadius: '12px' }}>{tab.label}</Button>)}
        </Stack>

        <Stack spacing={{ xs: 3.5, md: 4.5 }} minWidth={0}>
          {show('rooms') && <Box>
            <Box minWidth={0}>
              <SectionTitle icon={<GroupsRoundedIcon/>}>Комнаты</SectionTitle>
              {rooms.length ? <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', sm: 'repeat(2,minmax(0,1fr))', xl: section === 'home' ? 'repeat(2,minmax(0,1fr))' : 'repeat(3,minmax(0,1fr))' }, gap: { xs: 1.75, md: 2 } }}>{rooms.map((room) => <RoomCard key={room.roomId} room={room} now={clock} onJoin={() => { if (room.inviteToken) window.open(`/join?token=${encodeURIComponent(room.inviteToken)}`, '_blank', 'noopener,noreferrer'); }}/>)}</Box> : <Paper sx={{ ...glass, p: { xs: 2.25, sm: 3 }, borderRadius: '16px' }}><Typography fontWeight={800}>Пока тихо</Typography><Typography color="rgba(255,255,255,.5)" mt={.5}>Здесь появятся ваши комнаты, комнаты друзей и подписок.</Typography></Paper>}
            </Box>
          </Box>}

          {show('history') && <Box>
            <SectionTitle icon={<HistoryRoundedIcon/>}>Продолжить просмотр</SectionTitle>
            {continueHistory.length ? <Stack spacing={1}>{continueHistory.map((item) => <HistoryCard key={`${item.roomId}-${item.watchedAt}`} item={item} locale={locale} onJoin={() => onJoinRoom({ ...item, relationship: 'visited', onlineMembers: item.onlineMembers ?? 0, playback: { positionMs: item.positionMs ?? 0, paused: item.paused ?? true, updatedAt: item.watchedAt } })}/>)}</Stack> : <Paper sx={{ ...glass, p: { xs: 2, sm: 2.5 }, borderRadius: '16px' }}><Typography color="rgba(255,255,255,.52)">Активных просмотров с сохранённым таймингом сейчас нет.</Typography></Paper>}
            {history.length > continueHistory.length && <Box sx={{ mt: { xs: 2.5, md: 3 } }}><SectionTitle icon={<HistoryRoundedIcon/>}>Недавние просмотры</SectionTitle><Stack spacing={1}>{history.filter((item) => !continueHistory.includes(item)).slice(0, 12).map((item) => <HistoryCard key={`${item.roomId}-${item.watchedAt}`} item={item} locale={locale} onJoin={() => item.active && item.inviteToken && onJoinRoom({ ...item, relationship: 'visited', onlineMembers: item.onlineMembers ?? 0, playback: { positionMs: item.positionMs ?? 0, paused: item.paused ?? true, updatedAt: item.watchedAt } })}/>)}</Stack></Box>}
          </Box>}

          {show('friends') && <Box>
            <SectionTitle icon={<PeopleAltRoundedIcon/>}>Друзья</SectionTitle>
            <Stack spacing={2}><PeopleList title="Заявки в друзья" people={currentSocial.incoming}/><PeopleList title="Мои друзья" people={currentSocial.friends}/><PeopleList title="Исходящие заявки" people={currentSocial.outgoing}/></Stack>
          </Box>}

          {show('follows') && <Box>
            <SectionTitle icon={<PersonAddAltRoundedIcon/>}>Подписки</SectionTitle>
            <Stack spacing={2}><PeopleList title="Я подписан" people={currentSocial.following}/><PeopleList title="Подписаны на меня" people={currentSocial.followers}/></Stack>
          </Box>}

          {show('devices') && <Box>
            <Box>
              <SectionTitle icon={<DevicesRoundedIcon/>}>Ваши устройства</SectionTitle>
              <Paper sx={{ ...glass, p: 1, borderRadius: '16px' }}>
                {devices.length ? <Stack>{devices.map((device, index) => <Stack key={device.id} direction="row" alignItems="center" spacing={1.25} sx={{ p: 1.1, borderBottom: index < devices.length - 1 ? '1px solid rgba(255,255,255,.065)' : 0 }}><DeviceIcon device={device}/><Box flex={1} minWidth={0}><Typography fontWeight={750} noWrap>{device.name}</Typography><Typography variant="caption" color={device.online ? '#75eaa8' : 'rgba(255,255,255,.4)'}>{device.online ? 'В сети' : device.formFactor || device.type}</Typography></Box>{device.id !== getDeviceId() && <IconButton aria-label={locale === 'en' ? `Log out ${device.name}` : `Разлогинить ${device.name}`} onClick={() => onRevokeDevice(device)} sx={{ color: 'rgba(255,118,132,.78)' }}><LogoutRoundedIcon fontSize="small"/></IconButton>}</Stack>)}</Stack> : <Typography sx={{ p: 2 }} color="rgba(255,255,255,.5)">{user ? 'Устройства появятся после авторизации.' : 'Войдите, чтобы управлять устройствами.'}</Typography>}
              </Paper>
            </Box>
          </Box>}
        </Stack>
      </Box>
    </Box>
    <Paper component="nav" elevation={0} sx={{ ...glass, display: { xs: 'grid', md: 'none' }, position: 'fixed', zIndex: 30, left: 12, right: 12, bottom: 'max(12px, env(safe-area-inset-bottom))', gridTemplateColumns: 'repeat(6,1fr)', px: .45, py: .4, borderRadius: '16px' }}>
      {tabs.map((tab) => <Button key={tab.id} onClick={() => setSection(tab.id)} aria-label={tab.label} sx={{ minWidth: 0, px: .5, py: .7, display: 'flex', flexDirection: 'column', gap: .15, color: section === tab.id ? '#fff' : 'rgba(255,255,255,.42)', borderRadius: '11px', bgcolor: section === tab.id ? 'rgba(255,255,255,.09)' : 'transparent', '& .MuiSvgIcon-root': { fontSize: 21 } }}>{tab.icon}<Typography variant="caption" fontSize={10}>{tab.label}</Typography></Button>)}
    </Paper>
  </Box>;
};
