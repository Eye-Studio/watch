import { useEffect, useMemo, useState } from 'react';
import { Avatar, Box, Button, Dialog, DialogContent, IconButton, Stack, Typography } from '@mui/material';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import type { RoomMember } from '../types/watch';
import type { WatchUser } from './AuthProfileDialog';

type Relationship = { self: boolean; following: boolean; friend: boolean; incoming: boolean; outgoing: boolean };

export const RoomParticipantsDialog = ({ open, onClose, members, currentUser }: {
  open: boolean;
  onClose: () => void;
  members: RoomMember[];
  currentUser: WatchUser | null;
}) => {
  const people = useMemo(() => [...new Map(members.map((member) => [member.shareId || member.socketId, member])).values()], [members]);
  const [relationships, setRelationships] = useState<Record<string, Relationship>>({});

  const refresh = async () => {
    if (!currentUser) return;
    const rows = await Promise.all(people.filter((person) => person.shareId).map(async (person) => {
      const response = await fetch(`/api/profiles/${encodeURIComponent(person.shareId!)}/relationship`, { credentials: 'include' });
      return [person.shareId!, response.ok ? await response.json() as Relationship : null] as const;
    }));
    setRelationships(Object.fromEntries(rows.filter((row): row is readonly [string, Relationship] => Boolean(row[1]))));
  };
  useEffect(() => { if (open) void refresh(); }, [open, people, currentUser?.id]);

  const act = async (person: RoomMember, action: 'follow' | 'unfollow' | 'friend' | 'remove-friend' | 'reject') => {
    if (!person.shareId) return;
    const routes = {
      follow: [`/api/profiles/${person.shareId}/follow`, 'POST'],
      unfollow: [`/api/profiles/${person.shareId}/follow`, 'DELETE'],
      friend: [`/api/profiles/${person.shareId}/friend-request`, 'POST'],
      'remove-friend': [`/api/profiles/${person.shareId}/friend`, 'DELETE'],
      reject: [`/api/profiles/${person.shareId}/friend-request`, 'DELETE'],
    } as const;
    const [url, method] = routes[action];
    const response = await fetch(url, { method, credentials: 'include' });
    if (response.ok) await refresh();
  };

  return <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" PaperProps={{ sx: { borderRadius: '18px', color: '#fff', bgcolor: 'rgba(13,17,24,.76)', border: '1px solid rgba(255,255,255,.14)', boxShadow: '0 28px 90px rgba(0,0,0,.56)', backdropFilter: 'blur(24px)', WebkitBackdropFilter: 'blur(24px)' } }} slotProps={{ backdrop: { sx: { bgcolor: 'rgba(3,5,10,.48)', backdropFilter: 'blur(9px)' } } }}>
    <DialogContent sx={{ p: 2.5 }}><Stack spacing={2}>
      <Stack direction="row" alignItems="center"><Typography variant="h6" fontWeight={850}>Участники комнаты</Typography><IconButton onClick={onClose} sx={{ ml: 'auto', color: 'rgba(255,255,255,.75)' }}><CloseRoundedIcon/></IconButton></Stack>
      {people.length ? people.map((person) => {
        const relation = person.shareId ? relationships[person.shareId] : null;
        const self = relation?.self || person.shareId === currentUser?.shareId;
        return <Stack key={person.socketId} direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }} sx={{ p: 1.2, borderRadius: '14px', bgcolor: 'rgba(255,255,255,.07)', border: '1px solid rgba(255,255,255,.08)' }}>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ flex: 1, minWidth: 0 }}><Avatar src={person.avatarUrl ?? undefined}>{(person.displayName || person.userName || 'W').slice(0, 1)}</Avatar><Box minWidth={0}><Typography noWrap>{self ? 'Вы' : person.displayName || person.userName || 'Гость'}</Typography>{!person.shareId && <Typography variant="caption" color="rgba(255,255,255,.45)">Без авторизации</Typography>}</Box></Stack>
          {!self && person.shareId && currentUser && <Stack direction="row" spacing={.5} flexWrap="wrap">
            <Button size="small" onClick={() => void act(person, relation?.following ? 'unfollow' : 'follow')}>{relation?.following ? 'Отписаться' : 'Подписаться'}</Button>
            {relation?.friend ? <Button size="small" sx={{ color: '#ff9ca5' }} onClick={() => void act(person, 'remove-friend')}>Удалить из друзей</Button> : relation?.outgoing ? <Button size="small" disabled>Заявка отправлена</Button> : <Button size="small" onClick={() => void act(person, 'friend')}>{relation?.incoming ? 'Принять' : 'В друзья'}</Button>}
            {Boolean(relation?.incoming) && <Button size="small" onClick={() => void act(person, 'reject')}>Отклонить</Button>}
          </Stack>}
        </Stack>;
      }) : <Typography color="rgba(255,255,255,.56)">В комнате пока никого</Typography>}
    </Stack></DialogContent>
  </Dialog>;
};
