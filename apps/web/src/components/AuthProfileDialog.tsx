import { useCallback, useEffect, useState } from 'react';
import {
  Avatar,
  Box,
  Button,
  Dialog,
  DialogContent,
  IconButton,
  Stack,
  Typography,
} from '@mui/material';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import {
  IconApps,
  IconBrandAndroid,
  IconBrandApple,
  IconBrandChrome,
  IconBrandEdge,
  IconBrandFirefox,
  IconBrandSafari,
  IconBrandUbuntu,
  IconBrandWindows,
  IconBrandYandex,
  IconBrowser,
  IconCar,
  IconDeviceLaptop,
  IconDeviceMobile,
  IconDeviceProjector,
  IconDeviceTablet,
  IconDeviceTv,
} from '@tabler/icons-react';
import { getDeviceId } from '../utils/watch';
import { GlassConfirmDialog, type ConfirmationRequest } from './GlassConfirmDialog';

export type WatchUser = {
  id: string;
  shareId: string;
  displayName: string | null;
  email: string | null;
  avatarUrl: string | null;
};

export type Device = { id: string; name: string; type: string; platform?: 'ios' | 'android' | 'macos' | 'windows' | 'linux' | 'unknown'; client?: 'app' | 'pwa' | 'chrome' | 'yandex' | 'safari' | 'firefox' | 'edge' | 'browser'; formFactor?: 'phone' | 'tablet' | 'desktop' | 'tv' | 'projector' | 'car'; lastSeenAt: number; online?: boolean };
type SocialNotification = { id: string; type: 'followed' | 'friend_request' | 'friend_accepted' | 'friend_rejected'; createdAt: number; actor: WatchUser };
type Social = { notifications?: SocialNotification[] };

const notificationText = (notification: SocialNotification) => {
  const name = notification.actor.displayName || notification.actor.email || 'Пользователь Watch';
  if (notification.type === 'friend_request') return `${name} отправил(а) вам заявку в друзья`;
  if (notification.type === 'friend_accepted') return `${name} добавил(а) вас в друзья`;
  if (notification.type === 'friend_rejected') return `${name} отклонил(а) вашу заявку в друзья`;
  return `${name} подписался(-ась) на вас`;
};

export const currentDeviceMetadata = () => {
  const ua = navigator.userAgent;
  const client = /YaBrowser/i.test(ua) ? 'yandex' : /Edg/i.test(ua) ? 'edge' : /Firefox/i.test(ua) ? 'firefox' : /Chrome|CriOS/i.test(ua) ? 'chrome' : /Safari/i.test(ua) ? 'safari' : 'browser';
  const platform = /Android/i.test(ua) ? 'android' : /iPhone|iPad|iPod/i.test(ua) ? 'ios' : /Mac/i.test(ua) ? 'macos' : /Windows/i.test(ua) ? 'windows' : /Linux/i.test(ua) ? 'linux' : 'unknown';
  const formFactor = /iPad|Tablet/i.test(ua) ? 'tablet' : /Android|iPhone|iPod/i.test(ua) ? 'phone' : 'desktop';
  const standalone = window.matchMedia('(display-mode: standalone)').matches;
  const labels = { yandex: 'Яндекс Браузер', edge: 'Edge', firefox: 'Firefox', chrome: 'Chrome', safari: 'Safari', browser: 'Браузер' } as const;
  const platforms = { android: 'Android', ios: 'iOS', macos: 'macOS', windows: 'Windows', linux: 'Linux', unknown: 'устройство' } as const;
  return { name: `${standalone ? 'Watch PWA' : labels[client]} · ${platforms[platform]}`, type: standalone ? 'pwa' : 'unknown', platform, client: standalone ? 'pwa' : client, formFactor } as const;
};

export const DeviceIcon = ({ device }: { device: Device }) => {
  const MainIcon = device.formFactor === 'projector' ? IconDeviceProjector : device.formFactor === 'car' ? IconCar : device.formFactor === 'tv' ? IconDeviceTv : device.formFactor === 'desktop' ? IconDeviceLaptop : device.formFactor === 'tablet' ? IconDeviceTablet : device.formFactor === 'phone' ? IconDeviceMobile : device.type === 'tv' ? IconDeviceTv : IconDeviceMobile;
  const PlatformIcon = device.platform === 'android' ? IconBrandAndroid : device.platform === 'ios' || device.platform === 'macos' ? IconBrandApple : device.platform === 'windows' ? IconBrandWindows : device.platform === 'linux' ? IconBrandUbuntu : IconBrowser;
  const ClientIcon = ({ chrome: IconBrandChrome, yandex: IconBrandYandex, safari: IconBrandSafari, firefox: IconBrandFirefox, edge: IconBrandEdge, pwa: IconBrowser, app: IconApps, browser: IconBrowser } as const)[device.client ?? 'browser'];
  const webClient = device.client && device.client !== 'app';
  const native = device.client === 'app' || (!webClient && (device.type === 'ios' || device.type === 'android' || device.type === 'tv'));
  return <Box sx={{ width: 48, height: 48, position: 'relative', flex: '0 0 auto', borderRadius: '50%', bgcolor: 'rgba(255,255,255,.09)', border: '1px solid rgba(255,255,255,.08)' }}>
    {native ? <>
      <Box sx={{ position: 'absolute', left: 6, top: 0, bottom: 0, display: 'grid', placeItems: 'center' }}><MainIcon size={20} stroke={1.7}/></Box>
      <Box sx={{ position: 'absolute', right: 6, top: 0, bottom: 0, display: 'grid', placeItems: 'center' }}><PlatformIcon size={18} stroke={1.8}/></Box>
    </> : <>
      <Box sx={{ position: 'absolute', left: 0, right: 0, top: 4, display: 'grid', placeItems: 'center' }}><MainIcon size={21} stroke={1.7}/></Box>
      <Box sx={{ position: 'absolute', left: 7, bottom: 5, display: 'grid', placeItems: 'center' }}><PlatformIcon size={15} stroke={1.8}/></Box>
      <Box sx={{ position: 'absolute', right: 7, bottom: 5, display: 'grid', placeItems: 'center' }}><ClientIcon size={15} stroke={1.8}/></Box>
    </>}
    {device.online && (
      <Box aria-label="Устройство онлайн" sx={{ position: 'absolute', width: 11, height: 11, right: -1, top: -1, borderRadius: '50%', bgcolor: '#42dc88', border: '2px solid #20242c', boxShadow: '0 0 8px rgba(66,220,136,.7)' }}/>
    )}
  </Box>;
};

const ProviderIcon = ({ provider }: { provider: 'google' | 'vk' | 'yandex' }) => {
  if (provider === 'google') return (
    <svg viewBox="0 0 32 32" aria-hidden="true"><defs><path id="watch-google-shape" d="M44.5 20H24v8.5h11.8C34.7 33.9 30.1 37 24 37c-7.2 0-13-5.8-13-13s5.8-13 13-13c3.1 0 5.9 1.1 8.1 2.9l6.4-6.4C34.6 4.1 29.6 2 24 2 11.8 2 2 11.8 2 24s9.8 22 22 22c11 0 21-8 21-22 0-1.3-.2-2.7-.5-4z"/><clipPath id="watch-google-clip"><use href="#watch-google-shape"/></clipPath></defs><g transform="matrix(.727273 0 0 .727273 -.954545 -1.45455)"><path d="M0 37V11l17 13z" clipPath="url(#watch-google-clip)" fill="#fbbc05"/><path d="M0 11l17 13 7-6.1L48 14V0H0z" clipPath="url(#watch-google-clip)" fill="#ea4335"/><path d="M0 37l30-23 7.9 1L48 0v48H0z" clipPath="url(#watch-google-clip)" fill="#34a853"/><path d="M48 48L17 24l-4-3 35-10z" clipPath="url(#watch-google-clip)" fill="#4285f4"/></g></svg>
  );
  if (provider === 'vk') return (
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.79 7.3H4.05c.13 6.24 3.25 9.99 8.72 9.99h.31v-3.57c2.01.2 3.53 1.67 4.14 3.57h2.84c-.78-2.84-2.83-4.41-4.11-5.01 1.28-.74 3.08-2.54 3.51-4.98h-2.58c-.56 1.98-2.22 3.78-3.8 3.95V7.3H10.5v6.92c-1.6-.4-3.62-2.34-3.71-6.92Z"/></svg>
  );
  return <svg viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" fill="#F8604A" rx="20"/><path fill="#fff" d="M22.776 31.5h4.178v-24h-6.078c-6.112 0-9.324 3.142-9.324 7.77 0 3.695 1.762 5.87 4.904 8.115L11 31.5h4.524l6.077-9.082-2.106-1.416c-2.555-1.726-3.799-3.073-3.799-5.974 0-2.555 1.796-4.282 5.215-4.282h1.864V31.5Z"/></svg>;
};

export const AuthProfileDialog = ({ open, onClose, user, onUserChange, onUnreadChange, onScanQr }: {
  open: boolean;
  onClose: () => void;
  user: WatchUser | null;
  onUserChange: (user: WatchUser | null) => void;
  onNavigate: (path: string) => void;
  onUnreadChange: (count: number) => void;
  onScanQr: () => void;
  onRevokeDevice: (deviceId: string) => Promise<void>;
}) => {
  const [recentNotifications, setRecentNotifications] = useState<SocialNotification[]>([]);
  const [confirmation, setConfirmation] = useState<ConfirmationRequest | null>(null);
  const [foreignRegion, setForeignRegion] = useState(false);
  const confirm = (title: string, message: string, confirmLabel: string, onConfirm: () => void | Promise<void>) => setConfirmation({ title, message, confirmLabel, onConfirm });
  const loadSocial = useCallback(async () => {
    const socialResponse = await fetch(`/api/social?deviceId=${encodeURIComponent(getDeviceId())}`, { credentials: 'include' });
    if (socialResponse.ok) {
      const next = await socialResponse.json() as Social;
      if (next.notifications?.length) setRecentNotifications(next.notifications);
    }
  }, []);
  const load = useCallback(async () => {
    const meResponse = await fetch('/api/me', { credentials: 'include' });
    if (!meResponse.ok) { onUserChange(null); return; }
    const me = await meResponse.json();
    onUserChange(me.user ?? null);
    const metadata = currentDeviceMetadata();
    await fetch('/api/devices/current', {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: getDeviceId(), ...metadata }),
    });
    await loadSocial();
  }, [loadSocial, onUserChange]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!open || !user) return;
    void (async () => {
      await load();
      const response = await fetch('/api/social/read', { method: 'POST', credentials: 'include' });
      if (response.ok) onUnreadChange(0);
    })();
    const refreshOnFocus = () => void load();
    window.addEventListener('focus', refreshOnFocus);
    return () => window.removeEventListener('focus', refreshOnFocus);
  }, [load, loadSocial, onUnreadChange, open, user?.id]);
  useEffect(() => { if (!open) setRecentNotifications([]); }, [open]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    fetch('/api/client-region').then((response) => response.ok ? response.json() : null)
      .then((region: { foreign?: boolean } | null) => { if (active) setForeignRegion(region?.foreign === true); })
      .catch(() => { if (active) setForeignRegion(false); });
    return () => { active = false; };
  }, [open]);
  useEffect(() => {
    const handler = (event: MessageEvent<{ ok?: boolean }>) => { if (event.origin === window.location.origin && event.data?.ok) void load(); };
    window.addEventListener('message', handler); return () => window.removeEventListener('message', handler);
  }, [load]);
  const login = (provider: string) => {
    const popup = window.open(`/auth/${provider}`, 'watch_oauth', 'popup=yes,width=520,height=720');
    if (popup) onClose();
  };
  const logout = () => confirm('Выйти из аккаунта?', 'Сессия на этом устройстве завершится.', 'Выйти', async () => { const response = await fetch('/api/logout', { method: 'POST', credentials: 'include' }); if (response.ok) { onUserChange(null); onClose(); } });
  const deleteAccount = () => confirm('Удалить аккаунт?', 'Все сессии будут завершены, устройства отвязаны, а профиль и социальные связи удалены. Это действие нельзя отменить.', 'Удалить аккаунт', async () => {
    const response = await fetch('/api/account', { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmation: 'DELETE' }) });
    if (response.ok) { onUserChange(null); onClose(); }
  });
  const accept = async (id: string) => { const response = await fetch(`/api/friend-requests/${encodeURIComponent(id)}/accept`, { method: 'POST', credentials: 'include' }); if (response.ok) await load(); };
  const reject = (id: string, name: string) => confirm('Отклонить заявку?', `Заявка от ${name} будет отклонена.`, 'Отклонить', async () => { const response = await fetch(`/api/friend-requests/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' }); if (response.ok) await load(); });
  const follow = async (person: WatchUser) => { const response = await fetch(`/api/profiles/${encodeURIComponent(person.shareId)}/follow`, { method: 'POST', credentials: 'include' }); if (response.ok) await load(); };
  const requestFriend = async (person: WatchUser) => { const response = await fetch(`/api/profiles/${encodeURIComponent(person.shareId)}/friend-request`, { method: 'POST', credentials: 'include' }); if (response.ok) await load(); };
  const providerButton = (provider: 'yandex' | 'google' | 'vk') => (
    <Button key={provider} aria-label={`Войти через ${provider}`} title={provider} onClick={() => login(provider)} sx={{ minWidth: 0, minHeight: 68, borderRadius: '16px', bgcolor: provider === 'yandex' ? '#ffdc00' : provider === 'vk' ? '#447bba' : '#fff', '&:hover': { bgcolor: provider === 'yandex' ? '#ffe43b' : provider === 'vk' ? '#5189c8' : '#f2f2f2', transform: 'translateY(-1px)' } }}><Box sx={{ width: 36, height: 36, borderRadius: '50%', bgcolor: '#fff', color: provider === 'vk' ? '#447bba' : '#111', display: 'grid', placeItems: 'center', '& svg': { width: 24, height: 24, fill: 'currentColor' } }}><ProviderIcon provider={provider}/></Box></Button>
  );
  const mobileScannerAvailable = ['phone', 'tablet'].includes(currentDeviceMetadata().formFactor);
  return <><Dialog open={open} onClose={onClose} aria-labelledby="watch-profile-dialog-title" fullWidth maxWidth="sm" PaperProps={{ sx: { maxHeight: 'calc(100dvh - 32px)', borderRadius: '18px', color: '#fff', bgcolor: 'rgba(13,17,24,.72)', backgroundImage: 'radial-gradient(120% 120% at 0% 0%, rgba(255,255,255,.12), rgba(10,13,19,.82))', border: '1px solid rgba(255,255,255,.14)', boxShadow: '0 28px 90px rgba(0,0,0,.56)', backdropFilter: 'blur(24px)', WebkitBackdropFilter: 'blur(24px)', scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,.22) transparent', '&::-webkit-scrollbar': { width: 8 }, '&::-webkit-scrollbar-track': { background: 'transparent', marginBlock: 12 }, '&::-webkit-scrollbar-thumb': { background: 'rgba(255,255,255,.2)', borderRadius: 999, border: '2px solid transparent', backgroundClip: 'padding-box' }, '&::-webkit-scrollbar-thumb:hover': { background: 'rgba(255,255,255,.34)', backgroundClip: 'padding-box' } } }} slotProps={{ backdrop: { sx: { bgcolor: 'rgba(3,5,10,.48)', backdropFilter: 'blur(9px)', WebkitBackdropFilter: 'blur(9px)' } } }}>
    <DialogContent sx={{ p: 2.5 }}><Stack spacing={2}>
      <Stack direction="row" alignItems="center"><Typography id="watch-profile-dialog-title" variant="h6" fontWeight={850}>{user ? 'Профиль' : 'Вход'}</Typography><IconButton aria-label={user ? 'Закрыть профиль' : 'Закрыть вход'} onClick={onClose} sx={{ ml: 'auto', color: 'rgba(255,255,255,.75)' }}><CloseRoundedIcon/></IconButton></Stack>
      {!user ? <><Typography color="rgba(255,255,255,.62)">Войди, чтобы видеть свои устройства, друзей и их комнаты.</Typography><Box sx={{ display: 'grid', gridTemplateColumns: `repeat(${foreignRegion ? 3 : 2},1fr)`, gap: 1.5 }}>{(['yandex', ...(foreignRegion ? ['google'] as const : []), 'vk'] as const).map(providerButton)}</Box>{mobileScannerAvailable && <Button variant="outlined" onClick={() => { onClose(); onScanQr(); }} sx={{ color: '#fff', borderColor: 'rgba(255,255,255,.24)' }}>Scan QR</Button>}</> : <>
        <Stack direction="row" spacing={1.5} alignItems="center"><Avatar src={user.avatarUrl ?? undefined} sx={{ width: 62, height: 62, borderRadius: '16px' }}/><Box minWidth={0}><Typography variant="h6" fontWeight={850} noWrap>{user.displayName || 'Пользователь Watch'}</Typography><Typography color="rgba(255,255,255,.58)" noWrap>{user.email || `watch/${user.shareId}`}</Typography></Box></Stack>
        {Boolean(recentNotifications.length) && <Box sx={{ p: 1.5, borderRadius: '14px', bgcolor: 'rgba(78,168,255,.1)', border: '1px solid rgba(105,184,255,.24)' }}>
          <Typography fontWeight={800}>События</Typography>
          <Stack spacing={1} mt={1}>
            {recentNotifications.map((notification) => <Stack key={notification.id} direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }}>
              <Stack direction="row" spacing={1} alignItems="center" flex={1} minWidth={0}>
                <Avatar src={notification.actor.avatarUrl ?? undefined} sx={{ width: 36, height: 36 }}/>
                <Typography variant="body2" color="rgba(255,255,255,.88)">{notificationText(notification)}</Typography>
              </Stack>
              {notification.type === 'friend_request' && <Stack direction="row" spacing={.5}><Button size="small" onClick={() => void accept(notification.actor.id)}>Принять</Button><Button size="small" onClick={() => reject(notification.actor.id, notification.actor.displayName || notification.actor.email || 'пользователя')} sx={{ color: 'rgba(255,255,255,.58)' }}>Отклонить</Button></Stack>}
              {notification.type === 'followed' && <Stack direction="row" spacing={.5}><Button size="small" onClick={() => void follow(notification.actor)}>Подписаться</Button><Button size="small" onClick={() => void requestFriend(notification.actor)}>В друзья</Button></Stack>}
            </Stack>)}
          </Stack>
        </Box>}
        <Box sx={{ p: 1.5, borderRadius: '14px', bgcolor: 'rgba(255,255,255,.07)', border: '1px solid rgba(255,255,255,.1)' }}>
          <Typography fontWeight={750}>Способы входа</Typography>
          <Typography variant="body2" color="rgba(255,255,255,.5)" mt={.45}>Аккаунт Watch доступен через Яндекс и VK{foreignRegion ? ', а также Google' : ''}.</Typography>
          <Stack direction="row" spacing={1} mt={1.2}>{(['yandex', ...(foreignRegion ? ['google'] as const : []), 'vk'] as const).map((provider) => <Box key={provider} title={provider} sx={{ width: 42, height: 42, p: .8, display: 'grid', placeItems: 'center', borderRadius: '12px', bgcolor: provider === 'yandex' ? '#ffdc00' : provider === 'vk' ? '#447bba' : '#fff', color: provider === 'vk' ? '#447bba' : '#111', '& svg': { width: 25, height: 25 } }}><ProviderIcon provider={provider}/></Box>)}</Stack>
        </Box>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <Button fullWidth onClick={logout} sx={{ color: '#ff9ca5', bgcolor: 'rgba(255,80,100,.1)', border: '1px solid rgba(255,100,120,.2)', borderRadius: '13px' }}>Выйти</Button>
          <Button fullWidth onClick={deleteAccount} sx={{ color: '#ff6878', bgcolor: 'rgba(255,50,75,.13)', border: '1px solid rgba(255,75,95,.3)', borderRadius: '13px' }}>Удалить аккаунт</Button>
        </Stack>
      </>}
    </Stack></DialogContent>
  </Dialog><GlassConfirmDialog request={confirmation} onClose={() => setConfirmation(null)}/></>;
};
