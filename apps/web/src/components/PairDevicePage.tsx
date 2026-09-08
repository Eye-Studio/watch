import { useEffect, useState } from 'react';
import { Box, Button, Paper, Stack, Typography } from '@mui/material';
import { appBackdropGradient } from '../utils/watch';
import { withRuntimeBase } from '../runtimeBase';

export const PairDevicePage = ({ navigate }: { navigate: (path: string) => void }) => {
  const token = new URLSearchParams(window.location.search).get('token');
  const [state, setState] = useState<'ready' | 'login' | 'done' | 'error'>('ready');
  const [foreignRegion, setForeignRegion] = useState(false);
  useEffect(() => { fetch('/api/me', { credentials: 'include' }).then((r) => { if (!r.ok) setState('login'); }); }, []);
  useEffect(() => { fetch('/api/client-region').then((r) => r.ok ? r.json() : null).then((region) => setForeignRegion(region?.foreign === true)).catch(() => setForeignRegion(false)); }, []);
  const approve = async () => {
    if (!token) return setState('error');
    const response = await fetch(`/api/device-pairings/${encodeURIComponent(token)}/approve`, { method: 'POST', credentials: 'include' });
    setState(response.ok ? 'done' : response.status === 401 ? 'login' : 'error');
  };
  const returnTo = `${window.location.pathname}${window.location.search}`;
  const providers = ['yandex', ...(foreignRegion ? ['google'] : []), 'vk'];
  return <Box sx={{ minHeight: '100vh', background: appBackdropGradient, display: 'grid', placeItems: 'center', p: 2 }}><Paper sx={{ p: 4, maxWidth: 440 }}><Stack spacing={2}><Typography variant="h5" fontWeight={900}>Подключить устройство</Typography>{state === 'done' ? <><Typography>Готово. Новое устройство вошло в ваш аккаунт.</Typography><Button onClick={() => navigate('/join')}>Вернуться в Watch</Button></> : state === 'login' ? <><Typography>Сначала войдите на этом телефоне — после входа вернём к подтверждению.</Typography>{providers.map((provider) => <Button key={provider} href={withRuntimeBase(`/auth/${provider}?returnTo=${encodeURIComponent(returnTo)}`)}>Войти через {provider === 'vk' ? 'VK' : provider}</Button>)}</> : state === 'error' ? <Typography color="error">Код устарел или некорректен.</Typography> : <><Typography>Подтвердите вход только если код показан на вашем устройстве.</Typography><Button variant="contained" onClick={approve}>Разрешить вход</Button></>}</Stack></Paper></Box>;
};
