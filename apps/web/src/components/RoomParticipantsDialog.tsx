import { useEffect, useMemo, useState } from 'react';
import { Avatar, Box, Button, Chip, Dialog, DialogContent, IconButton, Stack, TextField, Tooltip, Typography } from '@mui/material';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import AdminPanelSettingsRoundedIcon from '@mui/icons-material/AdminPanelSettingsRounded';
import PersonRemoveRoundedIcon from '@mui/icons-material/PersonRemoveRounded';
import DragIndicatorRoundedIcon from '@mui/icons-material/DragIndicatorRounded';
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded';
import EditRoundedIcon from '@mui/icons-material/EditRounded';
import PlaylistPlayRoundedIcon from '@mui/icons-material/PlaylistPlayRounded';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import CancelRoundedIcon from '@mui/icons-material/CancelRounded';
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded';
import type { RoomMember, RoomQueueItem } from '../types/watch';
import type { WatchUser } from './AuthProfileDialog';
import { GlassConfirmDialog, type ConfirmationRequest } from './GlassConfirmDialog';
import { mediaDisplayTitle as getMediaDisplayTitle } from '../media/mediaTitle';
import { useWatchLocale } from '../i18n/LocaleProvider';

type Relationship = { self: boolean; following: boolean; friend: boolean; incoming: boolean; outgoing: boolean };

export const RoomParticipantsDialog = ({ open, onClose, members, currentUser, localSocketId, queue, currentQueueItemId, canManageQueue, canManageAdmins, onSetAdmin, onKick, onQueueAdd, onQueueUpdate, onQueueRemove, onQueueReorder, onQueueSelect }: {
  open: boolean;
  onClose: () => void;
  members: RoomMember[];
  currentUser: WatchUser | null;
  localSocketId?: string;
  queue: RoomQueueItem[];
  currentQueueItemId: string | null;
  canManageQueue: boolean;
  canManageAdmins: boolean;
  onSetAdmin: (userId: string, admin: boolean) => void;
  onKick: (socketId: string) => void;
  onQueueAdd: (url: string) => void;
  onQueueUpdate: (itemId: string, url: string) => void;
  onQueueRemove: (itemId: string) => void;
  onQueueReorder: (itemIds: string[]) => void;
  onQueueSelect: (itemId: string) => void;
}) => {
  const people = useMemo(() => [...new Map(members.map((member) => [member.shareId || member.socketId, member])).values()], [members]);
  const [relationships, setRelationships] = useState<Record<string, Relationship>>({});
  const { t: translateUi } = useWatchLocale();
  const mediaDisplayTitle = (item: RoomQueueItem) => getMediaDisplayTitle(item, translateUi('Видео'));
  const [newUrl, setNewUrl] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<{ id: string; url: string; failed: boolean } | null>(null);
  const copyMediaUrl = async (item: RoomQueueItem) => {
    const url = item.mediaUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopyStatus({ id: item.id, url, failed: false });
    } catch {
      setCopyStatus({ id: item.id, url, failed: true });
    }
  };
  const [editingUrl, setEditingUrl] = useState('');
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<ConfirmationRequest | null>(null);
  const confirm = (title: string, message: string, confirmLabel: string, onConfirm: () => void | Promise<void>) => setConfirmation({ title, message, confirmLabel, onConfirm });

  const refresh = async () => {
    if (!currentUser) return;
    const rows = await Promise.all(people.filter((person) => person.shareId).map(async (person) => {
      const response = await fetch(`/api/profiles/${encodeURIComponent(person.shareId!)}/relationship`, { credentials: 'include' });
      return [person.shareId!, response.ok ? await response.json() as Relationship : null] as const;
    }));
    setRelationships(Object.fromEntries(rows.filter((row): row is readonly [string, Relationship] => Boolean(row[1]))));
  };
  useEffect(() => { if (open) void refresh(); }, [open, people, currentUser?.id]);

  const act = async (person: RoomMember, action: 'follow' | 'unfollow' | 'friend' | 'remove-friend' | 'reject' | 'cancel-friend') => {
    if (!person.shareId) return;
    const profilePath = `/api/profiles/${encodeURIComponent(person.shareId)}`;
    const routes = {
      follow: [`${profilePath}/follow`, 'POST'],
      unfollow: [`${profilePath}/follow`, 'DELETE'],
      friend: [`${profilePath}/friend-request`, 'POST'],
      'remove-friend': [`${profilePath}/friend`, 'DELETE'],
      reject: [`${profilePath}/friend-request`, 'DELETE'],
      'cancel-friend': [`${profilePath}/friend-request`, 'DELETE'],
    } as const;
    const [url, method] = routes[action];
    const response = await fetch(url, { method, credentials: 'include' });
    if (response.ok) await refresh();
  };

  return <><Dialog open={open} onClose={onClose} fullWidth maxWidth="md" PaperProps={{ sx: { borderRadius: '18px', color: '#fff', bgcolor: 'rgba(13,17,24,.76)', border: '1px solid rgba(255,255,255,.14)', boxShadow: '0 28px 90px rgba(0,0,0,.56)', backdropFilter: 'blur(24px)', WebkitBackdropFilter: 'blur(24px)' } }} slotProps={{ backdrop: { sx: { bgcolor: 'rgba(3,5,10,.48)', backdropFilter: 'blur(9px)' } } }}>
    <DialogContent sx={{ p: 2.5 }}><Stack spacing={2}>
      <Stack direction="row" alignItems="center"><Typography variant="h6" fontWeight={850}>Участники комнаты</Typography><IconButton onClick={onClose} sx={{ ml: 'auto', color: 'rgba(255,255,255,.75)' }}><CloseRoundedIcon/></IconButton></Stack>
      {people.length ? people.map((person) => {
        const relation = person.shareId ? relationships[person.shareId] : null;
        const self = person.socketId === localSocketId || relation?.self || person.shareId === currentUser?.shareId;
        return <Stack key={person.socketId} direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }} sx={{ p: 1.2, borderRadius: '14px', bgcolor: 'rgba(255,255,255,.07)', border: '1px solid rgba(255,255,255,.08)' }}>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ flex: 1, minWidth: 0 }}><Avatar src={person.avatarUrl ?? undefined}>{(person.displayName || person.userName || 'W').slice(0, 1)}</Avatar><Box minWidth={0}><Stack direction="row" spacing={.6} alignItems="center"><Typography noWrap>{self ? 'Вы' : person.displayName || person.userName || 'Гость'}</Typography>{person.role && person.role !== 'member' && <Chip size="small" label={person.role === 'owner' ? 'Организатор' : 'Админ'} sx={{ height: 20, color: '#fff', bgcolor: 'rgba(90,160,255,.2)' }}/>}</Stack>{!person.shareId && <Typography variant="caption" color="rgba(255,255,255,.45)">Без авторизации</Typography>}</Box></Stack>
          {!self && person.shareId && currentUser && <Stack direction="row" spacing={.5} flexWrap="wrap">
            <Button size="small" onClick={() => relation?.following ? confirm('Отписаться?', `Вы перестанете видеть обновления ${person.displayName || 'пользователя'}.`, 'Отписаться', () => act(person, 'unfollow')) : void act(person, 'follow')}>{relation?.following ? 'Отписаться' : 'Подписаться'}</Button>
            {relation?.friend ? <Button size="small" sx={{ color: '#ff9ca5' }} onClick={() => confirm('Удалить из друзей?', `${person.displayName || 'Пользователь'} будет удалён из списка друзей.`, 'Удалить', () => act(person, 'remove-friend'))}>Удалить из друзей</Button> : relation?.outgoing ? <Button size="small" onClick={() => confirm('Отменить заявку?', 'Отправленная заявка в друзья будет отозвана.', 'Отменить заявку', () => act(person, 'cancel-friend'))}>Отменить заявку</Button> : <Button size="small" onClick={() => void act(person, 'friend')}>{relation?.incoming ? 'Принять' : 'В друзья'}</Button>}
            {Boolean(relation?.incoming) && <Button size="small" onClick={() => confirm('Отклонить заявку?', 'Входящая заявка в друзья будет отклонена.', 'Отклонить', () => act(person, 'reject'))}>Отклонить</Button>}
            {canManageAdmins && person.userId && person.role !== 'owner' && <Tooltip title={person.role === 'admin' ? 'Снять права администратора' : 'Сделать администратором'}><IconButton size="small" onClick={() => person.role === 'admin' ? confirm('Снять права администратора?', `${person.displayName || 'Пользователь'} больше не сможет управлять комнатой.`, 'Снять права', () => onSetAdmin(person.userId!, false)) : onSetAdmin(person.userId!, true)} sx={{ color: person.role === 'admin' ? '#72aaff' : 'rgba(255,255,255,.55)' }}><AdminPanelSettingsRoundedIcon/></IconButton></Tooltip>}
            {canManageQueue && person.role !== 'owner' && <Tooltip title="Исключить из комнаты"><IconButton size="small" onClick={() => confirm('Исключить участника?', `${person.displayName || person.userName || 'Участник'} будет отключён от комнаты.`, 'Исключить', () => onKick(person.socketId))} sx={{ color: '#ff9ca5' }}><PersonRemoveRoundedIcon/></IconButton></Tooltip>}
          </Stack>}
          {!self && canManageQueue && !person.shareId && <Tooltip title="Исключить из комнаты"><IconButton size="small" onClick={() => confirm('Исключить участника?', 'Анонимный участник будет отключён от комнаты.', 'Исключить', () => onKick(person.socketId))} sx={{ alignSelf: { xs: 'flex-end', sm: 'center' }, color: '#ff9ca5' }}><PersonRemoveRoundedIcon/></IconButton></Tooltip>}
        </Stack>;
      }) : <Typography color="rgba(255,255,255,.56)">В комнате пока никого</Typography>}
      <Box sx={{ height: 1, bgcolor: 'rgba(255,255,255,.1)' }}/>
      <Stack direction="row" spacing={1} alignItems="center"><PlaylistPlayRoundedIcon/><Typography variant="h6" fontWeight={800}>Очередь воспроизведения</Typography></Stack>
      {queue.length ? <Stack spacing={.7}>{queue.map((item) => {
        const current = item.id === currentQueueItemId;
        const editing = item.id === editingId;
        const matchingCopyStatus = copyStatus?.id === item.id && copyStatus.url === item.mediaUrl ? copyStatus : null;
        return <Stack
          key={item.id}
          draggable={canManageQueue}
          onDragStart={() => setDraggedId(item.id)}
          onDragEnd={() => setDraggedId(null)}
          onDragOver={(event) => { if (canManageQueue) event.preventDefault(); }}
          onDrop={() => {
            if (!draggedId || draggedId === item.id) return;
            const next = [...queue];
            const from = next.findIndex((entry) => entry.id === draggedId);
            const to = next.findIndex((entry) => entry.id === item.id);
            next.splice(to, 0, next.splice(from, 1)[0]);
            setDraggedId(null);
            onQueueReorder(next.map((entry) => entry.id));
          }}
          direction="row" spacing={.75} alignItems="center"
          sx={{ p: .8, borderRadius: '12px', border: `1px solid ${current ? 'rgba(74,220,136,.5)' : 'rgba(255,255,255,.08)'}`, bgcolor: current ? 'rgba(74,220,136,.08)' : 'rgba(255,255,255,.045)' }}
        >
          {canManageQueue && <DragIndicatorRoundedIcon sx={{ cursor: 'grab', color: 'rgba(255,255,255,.38)' }}/>} {editing ? <TextField autoFocus size="small" fullWidth value={editingUrl} onChange={(event) => setEditingUrl(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && editingUrl.trim()) { onQueueUpdate(item.id, editingUrl.trim()); setEditingId(null); setEditingUrl(''); } else if (event.key === 'Escape') { setEditingId(null); setEditingUrl(''); } }} sx={{ '& input': { color: '#fff' } }}/>  : <Box sx={{ flex: 1, minWidth: 0 }}>
            <Box component="button" onClick={() => onQueueSelect(item.id)} sx={{ display: 'block', width: '100%', p: 0, border: 0, bgcolor: 'transparent', color: 'inherit', textAlign: 'left', cursor: 'pointer', borderRadius: '4px', '&:focus-visible': { outline: '2px solid #72aaff' } }}>
              <Typography component="span" translate="no" noWrap fontWeight={current ? 800 : 600} sx={{ display: 'block' }}>{mediaDisplayTitle(item)}</Typography>
              <Typography component="span" variant="caption" noWrap sx={{ display: 'block', color: 'rgba(255,255,255,.43)' }}>{current ? 'Сейчас воспроизводится' : 'Нажмите для воспроизведения'}</Typography>
            </Box>
            {item.mediaUrl && <Stack direction="row" spacing={.25} alignItems="center" sx={{ minWidth: 0 }}>
              <Typography component="span" translate="no" variant="caption" title={item.mediaUrl} sx={{ flex: 1, minWidth: 0, fontSize: '10px', color: 'rgba(255,255,255,.43)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', userSelect: 'text' }}>{item.mediaUrl}</Typography>
              <Tooltip title={matchingCopyStatus ? matchingCopyStatus.failed ? 'Не удалось скопировать ссылку' : 'Ссылка скопирована' : 'Скопировать ссылку'}><IconButton size="small" aria-label="Скопировать ссылку на видео" draggable={false} onClick={() => void copyMediaUrl(item)} sx={{ p: .5, color: 'rgba(255,255,255,.65)' }}>{matchingCopyStatus && !matchingCopyStatus.failed ? <CheckRoundedIcon sx={{ fontSize: 15 }}/> : <ContentCopyRoundedIcon sx={{ fontSize: 15 }}/>}</IconButton></Tooltip>
            </Stack>}
            {matchingCopyStatus && <Typography role="status" variant="caption" sx={{ fontSize: '10px', color: matchingCopyStatus.failed ? '#ff9ca5' : '#72e8a5' }}>{matchingCopyStatus.failed ? 'Не удалось скопировать ссылку' : 'Ссылка скопирована'}</Typography>}
          </Box>}
          {canManageQueue && (editing ? <><Tooltip title="Сохранить"><span><IconButton size="small" disabled={!editingUrl.trim()} onClick={() => { onQueueUpdate(item.id, editingUrl.trim()); setEditingId(null); setEditingUrl(''); }} sx={{ color: '#72e8a5' }}><CheckRoundedIcon fontSize="small"/></IconButton></span></Tooltip><Tooltip title="Отменить"><IconButton size="small" onClick={() => { setEditingId(null); setEditingUrl(''); }} sx={{ color: 'rgba(255,255,255,.68)' }}><CancelRoundedIcon fontSize="small"/></IconButton></Tooltip></> : <><Tooltip title="Изменить ссылку"><IconButton size="small" onClick={() => { setEditingId(item.id); setEditingUrl(item.mediaUrl ?? ''); }} sx={{ color: 'rgba(255,255,255,.7)' }}><EditRoundedIcon fontSize="small"/></IconButton></Tooltip><Tooltip title="Удалить"><IconButton size="small" onClick={() => confirm(current ? 'Удалить текущее видео?' : 'Удалить видео?', current ? 'Воспроизведение переключится на следующее видео или комната останется без видео.' : 'Видео будет удалено из очереди.', 'Удалить', () => onQueueRemove(item.id))} sx={{ color: '#ff9ca5' }}><DeleteOutlineRoundedIcon fontSize="small"/></IconButton></Tooltip></>)}
        </Stack>;
      })}</Stack> : <Typography color="rgba(255,255,255,.52)">Видео не выбрано</Typography>}
      {canManageQueue && <Stack direction="row" spacing={1}><TextField size="small" fullWidth placeholder="Ссылка на видео" value={newUrl} onChange={(event) => setNewUrl(event.target.value)} sx={{ '& input': { color: '#fff' } }}/><Button startIcon={<AddRoundedIcon/>} disabled={!newUrl.trim()} onClick={() => { onQueueAdd(newUrl.trim()); setNewUrl(''); }}>Добавить</Button></Stack>}
    </Stack></DialogContent>
  </Dialog><GlassConfirmDialog request={confirmation} onClose={() => setConfirmation(null)}/></>;
};
