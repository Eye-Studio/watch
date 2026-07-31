import { useEffect, useState } from 'react';
import { Avatar, Box, Button, Chip, Container, Paper, Stack, Typography } from '@mui/material';
import { appBackdropGradient } from '../utils/watch';

type User = { id: string; shareId: string; displayName: string | null; email: string | null; avatarUrl: string | null };
type Device = { id: string; name: string; type: string; lastSeenAt: number };
type Room = { roomId: string; inviteToken?: string; ownerDisplayName?: string; sourceType: string; onlineMembers: number };

export const AccountPage = ({ navigate }: { navigate: (path: string) => void }) => {
  const [me, setMe] = useState<{ user: User; devices: Device[] } | null>(null);
  const [social, setSocial] = useState<{ following: User[]; friends: User[]; incoming: User[]; rooms: Room[] } | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    Promise.all([
      fetch('/api/me', { credentials: 'include' }),
      fetch('/api/social', { credentials: 'include' }),
    ]).then(async ([meResponse, socialResponse]) => {
      if (meResponse.ok) setMe(await meResponse.json());
      if (socialResponse.ok) setSocial(await socialResponse.json());
    }).finally(() => setLoading(false));
  }, []);
  const login = (provider: string) => { window.location.href = `/auth/${provider}?returnTo=${encodeURIComponent('/account')}`; };
  const acceptFriend = async (senderId: string) => {
    const response = await fetch(`/api/friend-requests/${encodeURIComponent(senderId)}/accept`, { method: 'POST', credentials: 'include' });
    if (!response.ok) return;
    const accepted = social?.incoming.find((user) => user.id === senderId);
    setSocial((current) => current && accepted ? { ...current, incoming: current.incoming.filter((user) => user.id !== senderId), friends: [...current.friends, accepted] } : current);
  };
  if (loading) return <Box sx={{ minHeight: '100vh', background: appBackdropGradient }} />;
  if (!me) return (
    <Box sx={{ minHeight: '100vh', background: appBackdropGradient, display: 'grid', placeItems: 'center', p: 2 }}>
      <Paper sx={{ p: 4, width: 'min(100%, 440px)', bgcolor: 'rgba(10,14,20,.9)', color: '#fff' }}>
        <Stack spacing={2}><Typography variant="h4" fontWeight={900}>Войти в Watch</Typography><Typography color="rgba(255,255,255,.65)">Комнаты, друзья и устройства будут доступны везде.</Typography>{['yandex', 'google', 'vk'].map((p) => <Button key={p} variant="contained" onClick={() => login(p)}>Войти через {p === 'vk' ? 'VK' : p[0].toUpperCase() + p.slice(1)}</Button>)}</Stack>
      </Paper>
    </Box>
  );
  const section = (title: string, users: User[] = []) => <Paper sx={{ p: 2.5 }}><Typography variant="h6" fontWeight={800}>{title}</Typography><Stack mt={1.5} spacing={1}>{users.length ? users.map((u) => <Stack key={u.id} direction="row" spacing={1.5} alignItems="center"><Avatar src={u.avatarUrl ?? undefined} /><Typography>{u.displayName || u.email || 'Пользователь Watch'}</Typography></Stack>) : <Typography color="text.secondary">Пока пусто</Typography>}</Stack></Paper>;
  return <Box sx={{ minHeight: '100vh', background: appBackdropGradient, py: 4 }}><Container maxWidth="md"><Stack spacing={2}>
    <Paper sx={{ p: 3 }}><Stack direction="row" spacing={2} alignItems="center"><Avatar src={me.user.avatarUrl ?? undefined} sx={{ width: 64, height: 64 }} /><Box flex={1}><Typography variant="h5" fontWeight={900}>{me.user.displayName || 'Пользователь Watch'}</Typography><Typography color="text.secondary">{me.user.email}</Typography></Box><Button onClick={() => navigate('/join')}>В плеер</Button></Stack></Paper>
    <Paper sx={{ p: 2.5 }}><Typography variant="h6" fontWeight={800}>Мои устройства</Typography><Stack mt={1.5} spacing={1}>{me.devices.map((d) => <Stack key={d.id} direction="row" justifyContent="space-between"><Typography>{d.name}</Typography><Chip size="small" label={d.type} /></Stack>)}</Stack></Paper>
    <Paper sx={{ p: 2.5 }}><Typography variant="h6" fontWeight={800}>Доступные комнаты</Typography><Stack mt={1.5} spacing={1}>{social?.rooms.length ? social.rooms.map((r) => <Stack key={r.roomId} direction="row" alignItems="center" justifyContent="space-between"><Box><Typography fontWeight={700}>{r.ownerDisplayName || 'Моя комната'}</Typography><Typography variant="body2" color="text.secondary">{r.sourceType} · онлайн {r.onlineMembers}</Typography></Box><Button disabled={!r.inviteToken} onClick={() => r.inviteToken && navigate(`/join?token=${encodeURIComponent(r.inviteToken)}`)}>Войти</Button></Stack>) : <Typography color="text.secondary">Нет активных комнат</Typography>}</Stack></Paper>
    {section('Подписки', social?.following)}{section('Друзья', social?.friends)}
    <Paper sx={{ p: 2.5 }}><Typography variant="h6" fontWeight={800}>Заявки в друзья</Typography><Stack mt={1.5} spacing={1}>{social?.incoming.length ? social.incoming.map((u) => <Stack key={u.id} direction="row" spacing={1.5} alignItems="center"><Avatar src={u.avatarUrl ?? undefined} /><Typography flex={1}>{u.displayName || u.email || 'Пользователь Watch'}</Typography><Button onClick={() => void acceptFriend(u.id)}>Принять</Button></Stack>) : <Typography color="text.secondary">Пока пусто</Typography>}</Stack></Paper>
  </Stack></Container></Box>;
};
