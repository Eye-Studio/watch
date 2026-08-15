import { useEffect, useMemo, useRef, useState } from 'react';
import { Box, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import VideocamRoundedIcon from '@mui/icons-material/VideocamRounded';
import VideocamOffRoundedIcon from '@mui/icons-material/VideocamOffRounded';
import MicRoundedIcon from '@mui/icons-material/MicRounded';
import MicOffRoundedIcon from '@mui/icons-material/MicOffRounded';
import VolumeOffRoundedIcon from '@mui/icons-material/VolumeOffRounded';
import VolumeUpRoundedIcon from '@mui/icons-material/VolumeUpRounded';
import ChevronLeftRoundedIcon from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import AccountCircleRoundedIcon from '@mui/icons-material/AccountCircleRounded';
import PhotoSizeSelectSmallRoundedIcon from '@mui/icons-material/PhotoSizeSelectSmallRounded';
import PhotoSizeSelectLargeRoundedIcon from '@mui/icons-material/PhotoSizeSelectLargeRounded';
import SmartphoneRoundedIcon from '@mui/icons-material/SmartphoneRounded';
import TabletMacRoundedIcon from '@mui/icons-material/TabletMacRounded';
import ComputerRoundedIcon from '@mui/icons-material/ComputerRounded';
import TvRoundedIcon from '@mui/icons-material/TvRounded';
import CastRoundedIcon from '@mui/icons-material/CastRounded';
import AutorenewRoundedIcon from '@mui/icons-material/AutorenewRounded';
import type { ConferenceTransport } from '../conference';
import type { RoomMember } from '../types/watch';
import { groupParticipants, type ParticipantDevice } from '../conference/participantGroups';

type VideoTransport = ConferenceTransport | 'mixed' | null;

const deviceIcon = (deviceType: RoomMember['deviceType']) => deviceType === 'phone' ? <SmartphoneRoundedIcon/> : deviceType === 'tablet' ? <TabletMacRoundedIcon/> : deviceType === 'desktop' ? <ComputerRoundedIcon/> : deviceType === 'tv' ? <TvRoundedIcon/> : <CastRoundedIcon/>;

const FaceVideo = ({ stream, muted, mirror = false, cameraOn = true, label, avatarUrl, transport = null, onClick, large = false, enlarged = false, grid = false, devices = [], stacked = false, onCycleDevice }: { stream: MediaStream | null; muted: boolean; mirror?: boolean; cameraOn?: boolean; label: string; avatarUrl?: string | null; transport?: VideoTransport; onClick?: () => void; large?: boolean; enlarged?: boolean; grid?: boolean; devices?: ParticipantDevice[]; stacked?: boolean; onCycleDevice?: () => void }) => {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => { if (ref.current) { ref.current.srcObject = stream; void ref.current.play().catch(() => undefined); } }, [stream]);
  const hasVideo = cameraOn && Boolean(stream?.getVideoTracks().some((track) => track.enabled && track.readyState === 'live'));
  return <Box role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} aria-label={onClick ? `Увеличить видео: ${label}` : undefined} title={transport === 'turn' ? 'TURN relay' : transport === 'stun' ? 'Прямое соединение (STUN)' : transport === 'mixed' ? 'Смешанное соединение STUN / TURN' : undefined} onClick={onClick} onKeyDown={onClick ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onClick(); } } : undefined} sx={{ width: grid ? '100%' : large ? { xs: 'calc(100vw - 24px)', sm: 'min(72vw, 860px)' } : enlarged ? { xs: 144, sm: 176 } : { xs: 72, sm: 88 }, height: grid ? '100%' : large ? 'auto' : enlarged ? { xs: 144, sm: 176 } : { xs: 72, sm: 88 }, minHeight: grid ? 0 : undefined, aspectRatio: large ? '4 / 3' : undefined, flex: grid ? '1 1 auto' : '0 0 auto', position: 'relative', overflow: 'visible', borderRadius: '12px', bgcolor: 'rgba(14,18,26,.92)', border: '2px solid rgba(255,255,255,.14)', cursor: onClick ? 'pointer' : undefined, transition: 'width 180ms ease, height 180ms ease', ...(stacked ? { '&:before, &:after': { content: '""', position: 'absolute', inset: 0, zIndex: -1, borderRadius: '12px', border: '1px solid rgba(255,255,255,.18)', bgcolor: 'rgba(14,18,26,.84)' }, '&:before': { transform: 'translate(5px, -5px)' }, '&:after': { transform: 'translate(9px, -9px)', opacity: .55 } } : null) }}>
    <Box sx={{ position: 'absolute', inset: 0, overflow: 'hidden', borderRadius: '10px' }}>
    <Box component="video" ref={ref} autoPlay playsInline muted={muted} disablePictureInPicture disableRemotePlayback sx={{ width: '100%', height: '100%', objectFit: 'cover', display: hasVideo ? 'block' : 'none', transform: mirror ? 'scaleX(-1)' : undefined }}/>
    {!hasVideo && <Box sx={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center' }}>{avatarUrl
      ? <Box component="img" src={avatarUrl} alt="" sx={{ width: large ? 88 : enlarged ? 72 : 36, height: large ? 88 : enlarged ? 72 : 36, borderRadius: '50%', objectFit: 'cover', opacity: .88 }}/>
      : <AccountCircleRoundedIcon sx={{ fontSize: large ? 96 : enlarged ? 84 : 42, color: 'rgba(255,255,255,.28)' }}/>}</Box>}
    <Typography variant="caption" sx={{ position: 'absolute', left: 5, right: 5, bottom: 3, color: '#fff', textShadow: '0 1px 4px #000', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</Typography></Box>
    <Stack direction="row" spacing={.25} sx={{ position: 'absolute', top: 4, left: 4, zIndex: 3 }}>{devices.map((device) => <Box key={device.socketId} title={device.deviceType} sx={{ width: 19, height: 19, display: 'grid', placeItems: 'center', borderRadius: '50%', bgcolor: 'rgba(5,7,11,.72)', color: 'rgba(255,255,255,.82)', '& .MuiSvgIcon-root': { fontSize: 13 } }}>{deviceIcon(device.deviceType)}</Box>)}</Stack>
    {onCycleDevice && <IconButton aria-label="Переключить камеру устройства" onClick={(event) => { event.stopPropagation(); onCycleDevice(); }} sx={{ position: 'absolute', top: 4, right: 4, zIndex: 4, width: 25, height: 25, color: '#fff', bgcolor: 'rgba(5,7,11,.68)', '&:hover': { bgcolor: 'rgba(5,7,11,.86)' }, '& .MuiSvgIcon-root': { fontSize: 16 } }}><AutorenewRoundedIcon/></IconButton>}
  </Box>;
};

const RemoteAudio = ({ stream, muted }: { stream: MediaStream | null; muted: boolean }) => {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => { if (ref.current) { ref.current.srcObject = stream; void ref.current.play().catch(() => undefined); } }, [stream]);
  return <audio ref={ref} autoPlay muted={muted} />;
};

export const ParticipantAudio = ({ peerIds, remoteStreams, muted }: { peerIds: string[]; remoteStreams: Record<string, MediaStream>; muted: boolean }) => <>
  {peerIds.map((id) => <RemoteAudio key={`audio-${id}`} stream={remoteStreams[id] ?? null} muted={muted}/>)}
</>;

export const ParticipantStrip = ({ peerIds, members, localSocketId, localAvatarUrl, localStream, remoteStreams, remoteCameraEnabled, peerTransports, localVideoTransport, cameraEnabled, microphoneEnabled, microphonePermissionGranted, pushToTalkActive, showPushToTalkHint, mutedForMe, largeTiles, fullVideoPeerId, controlsVisible, fullScreen = false, onVisibleVideoPeersChange, onFullVideoPeerChange, onLargeTilesChange, onCameraToggle, onMicrophoneToggle, onMuteAllToggle }: {
  peerIds: string[]; members: RoomMember[]; localSocketId: string | null; localAvatarUrl?: string | null; localStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>; remoteCameraEnabled: Record<string, boolean>; peerTransports: Record<string, ConferenceTransport>;
  localVideoTransport: VideoTransport; cameraEnabled: boolean; microphoneEnabled: boolean; microphonePermissionGranted: boolean; pushToTalkActive: boolean;
  showPushToTalkHint: boolean; mutedForMe: boolean; largeTiles: boolean; fullVideoPeerId: string | null; controlsVisible: boolean; fullScreen?: boolean;
  onVisibleVideoPeersChange: (peerIds: string[]) => void; onFullVideoPeerChange: (peerId: string | null) => void; onLargeTilesChange: (large: boolean) => void;
  onCameraToggle: () => void; onMicrophoneToggle: () => void; onMuteAllToggle: () => void;
}) => {
  const groups = useMemo(() => groupParticipants(members, peerIds, localSocketId), [localSocketId, members, peerIds]);
  const [selectedDeviceByGroup, setSelectedDeviceByGroup] = useState<Record<string, string>>({});
  const activeByGroup = useMemo(() => new Map(groups.map((group) => [group.key, group.devices.filter((device) => device.local ? cameraEnabled : remoteCameraEnabled[device.socketId] === true)])), [cameraEnabled, groups, remoteCameraEnabled]);
  const selectedByGroup = useMemo(() => new Map(groups.map((group) => {
    const active = activeByGroup.get(group.key) ?? [];
    const selected = active.find((device) => device.socketId === selectedDeviceByGroup[group.key]) ?? active[0] ?? group.devices.find((device) => device.local) ?? group.devices[0];
    return [group.key, selected] as const;
  })), [activeByGroup, groups, selectedDeviceByGroup]);
  const pageSize = largeTiles ? 1 : 3;
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(groups.length / pageSize));
  const safePage = Math.min(page, pageCount - 1);
  const visibleGroups = useMemo(() => fullScreen ? groups : groups.slice(safePage * pageSize, safePage * pageSize + pageSize), [fullScreen, groups, pageSize, safePage]);
  const requestedPeerIds = useMemo(() => visibleGroups.flatMap((group) => {
    const selected = selectedByGroup.get(group.key);
    return selected && !selected.local && (activeByGroup.get(group.key) ?? []).some((device) => device.socketId === selected.socketId) ? [selected.socketId] : [];
  }), [activeByGroup, selectedByGroup, visibleGroups]);
  const memberBySocketId = useMemo(() => new Map(members.map((member) => [member.socketId, member])), [members]);
  useEffect(() => { if (page !== safePage) setPage(safePage); }, [page, safePage]);
  useEffect(() => { onVisibleVideoPeersChange(requestedPeerIds); }, [onVisibleVideoPeersChange, requestedPeerIds]);
  const controlSx = { width: 36, height: 36, color: '#fff', bgcolor: 'rgba(255,255,255,.09)', '&:hover': { bgcolor: 'rgba(255,255,255,.17)' } } as const;
  const mediaControlSx = (enabled: boolean) => ({ width: { xs: 18, sm: 20 }, height: { xs: 18, sm: 20 }, minWidth: { xs: 18, sm: 20 }, minHeight: { xs: 18, sm: 20 }, p: 0, color: enabled ? '#fff' : '#ff5d67', bgcolor: enabled ? 'rgba(255,255,255,.09)' : 'rgba(255,55,68,.12)', '& .MuiSvgIcon-root': { fontSize: { xs: 12, sm: 13 } }, '&:hover': { bgcolor: enabled ? 'rgba(255,255,255,.17)' : 'rgba(255,55,68,.2)' } } as const);
  const microphoneTooltip = <Stack spacing={.15}><Typography variant="caption">{microphoneEnabled ? 'Выключить микрофон' : microphonePermissionGranted ? 'Включить микрофон' : 'Разрешить и включить микрофон'}</Typography>{showPushToTalkHint && microphonePermissionGranted && <Typography variant="caption" color="rgba(255,255,255,.62)">PTT: удерживай V — временно {microphoneEnabled ? 'выключить' : 'включить'}</Typography>}</Stack>;
  const cycleDevice = (group: (typeof groups)[number]) => {
    const active = activeByGroup.get(group.key) ?? [];
    if (active.length < 2) return;
    const current = selectedByGroup.get(group.key);
    const currentIndex = active.findIndex((device) => device.socketId === current?.socketId);
    setSelectedDeviceByGroup((value) => ({ ...value, [group.key]: active[(currentIndex + 1) % active.length].socketId }));
  };
  const renderGroup = (group: (typeof groups)[number], layout: { grid?: boolean; enlarged?: boolean } = {}) => {
    const active = activeByGroup.get(group.key) ?? [];
    const device = selectedByGroup.get(group.key);
    const showingCamera = Boolean(device && active.some((candidate) => candidate.socketId === device.socketId));
    const includesLocalDevice = group.devices.some((item) => item.local);
    return <FaceVideo key={group.key} {...layout} stream={showingCamera ? (device?.local ? localStream : remoteStreams[device?.socketId ?? ''] ?? null) : null} muted mirror={device?.local} cameraOn={showingCamera} avatarUrl={group.avatarUrl ?? (includesLocalDevice ? localAvatarUrl : null)} transport={device?.local ? localVideoTransport : peerTransports[device?.socketId ?? ''] ?? null} label={`${group.displayName}${includesLocalDevice ? ' · Вы' : ''}`} devices={group.devices} stacked={active.length > 1} onCycleDevice={active.length > 1 ? () => cycleDevice(group) : undefined} onClick={!device?.local && device ? () => onFullVideoPeerChange(device.socketId) : undefined}/>;
  };
  if (fullScreen) {
    const count = groups.length;
    return <Box sx={{ position: 'fixed', inset: 0, zIndex: 1298, p: { xs: 1, sm: 1.5 }, pt: { xs: 7, sm: 7.5 }, pb: controlsVisible ? { xs: 12, sm: 13 } : 1.5, display: 'grid', gridTemplateColumns: count <= 1 ? '1fr' : count <= 4 ? 'repeat(2, minmax(0, 1fr))' : 'repeat(3, minmax(0, 1fr))', gridAutoRows: 'minmax(0, 1fr)', gap: 1, bgcolor: '#05070b', transition: 'padding-bottom 220ms ease' }}>{groups.map((group) => renderGroup(group, { grid: true }))}<Stack spacing="2px" sx={{ position: 'fixed', right: 12, bottom: controlsVisible ? 118 : 12, zIndex: 1304, transition: 'bottom 220ms ease' }}><IconButton aria-label={cameraEnabled ? 'Выключить камеру' : 'Включить камеру'} onClick={onCameraToggle} sx={mediaControlSx(cameraEnabled)}>{cameraEnabled ? <VideocamRoundedIcon/> : <VideocamOffRoundedIcon/>}</IconButton><IconButton aria-label={microphoneEnabled ? 'Выключить микрофон' : microphonePermissionGranted ? 'Включить микрофон' : 'Разрешить и включить микрофон'} onClick={onMicrophoneToggle} sx={mediaControlSx(microphoneEnabled)}>{microphoneEnabled ? <MicRoundedIcon/> : <MicOffRoundedIcon/>}</IconButton><IconButton aria-label={mutedForMe ? 'Слышать участников' : 'Заглушить всех для себя'} onClick={onMuteAllToggle} sx={mediaControlSx(!mutedForMe)}>{mutedForMe ? <VolumeOffRoundedIcon/> : <VolumeUpRoundedIcon/>}</IconButton></Stack></Box>;
  }
  return <>{fullVideoPeerId && <Box onClick={() => onFullVideoPeerChange(null)} sx={{ position: 'fixed', inset: 0, zIndex: 1302, display: 'grid', placeItems: 'center', bgcolor: 'rgba(0,0,0,.34)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}><Box onClick={(event) => event.stopPropagation()}><FaceVideo large stream={remoteStreams[fullVideoPeerId] ?? null} muted cameraOn={remoteCameraEnabled[fullVideoPeerId] ?? false} avatarUrl={memberBySocketId.get(fullVideoPeerId)?.avatarUrl} transport={peerTransports[fullVideoPeerId] ?? null} label={memberBySocketId.get(fullVideoPeerId)?.displayName || memberBySocketId.get(fullVideoPeerId)?.userName || `Зритель ${fullVideoPeerId.slice(-4)}`} onClick={() => onFullVideoPeerChange(null)}/></Box></Box>}
  <Box sx={{ position: 'fixed', left: '50%', bottom: controlsVisible ? { xs: 112, sm: 124 } : 12, zIndex: 1303, transform: 'translateX(-50%)', transition: 'bottom 220ms ease', maxWidth: 'calc(100vw - 24px)' }} onPointerDown={(event) => event.stopPropagation()}><Stack direction="row" spacing={1} alignItems="center">{pageCount > 1 && <IconButton aria-label="Предыдущие участники" onClick={() => setPage((value) => Math.max(0, value - 1))} disabled={safePage === 0} sx={controlSx}><ChevronLeftRoundedIcon/></IconButton>}{visibleGroups.map((group) => renderGroup(group, { enlarged: largeTiles }))}{pageCount > 1 && <IconButton aria-label="Следующие участники" onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))} disabled={safePage === pageCount - 1} sx={controlSx}><ChevronRightRoundedIcon/></IconButton>}<Stack spacing="2px" alignItems="center" justifyContent="center" sx={{ ml: .25, width: { xs: 26, sm: 28 }, height: largeTiles ? { xs: 144, sm: 176 } : { xs: 72, sm: 88 }, borderRadius: '12px', bgcolor: 'rgba(18,22,30,.58)', border: '1px solid rgba(255,255,255,.1)', backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)', boxShadow: '0 12px 34px rgba(0,0,0,.3)', opacity: controlsVisible ? 1 : 0, pointerEvents: controlsVisible ? 'auto' : 'none', transform: controlsVisible ? 'translateX(0) scale(1)' : 'translateX(12px) scale(.86)', transformOrigin: 'left center', transition: 'opacity 180ms ease, transform 220ms ease' }}><Tooltip title={largeTiles ? 'Уменьшить участников' : 'Увеличить участников'} placement="right"><IconButton aria-label={largeTiles ? 'Уменьшить участников' : 'Увеличить участников'} onClick={() => onLargeTilesChange(!largeTiles)} sx={{ ...mediaControlSx(largeTiles), color: largeTiles ? '#fff' : 'rgba(255,255,255,.72)' }}>{largeTiles ? <PhotoSizeSelectSmallRoundedIcon/> : <PhotoSizeSelectLargeRoundedIcon/>}</IconButton></Tooltip><Tooltip title={cameraEnabled ? 'Выключить камеру' : 'Включить камеру'} placement="right"><IconButton aria-label={cameraEnabled ? 'Выключить камеру' : 'Включить камеру'} onClick={onCameraToggle} sx={mediaControlSx(cameraEnabled)}>{cameraEnabled ? <VideocamRoundedIcon/> : <VideocamOffRoundedIcon/>}</IconButton></Tooltip><Tooltip title={microphoneTooltip} placement="right"><IconButton aria-label={microphoneEnabled ? 'Выключить микрофон' : microphonePermissionGranted ? 'Включить микрофон' : 'Разрешить и включить микрофон'} onClick={onMicrophoneToggle} sx={{ ...mediaControlSx(microphoneEnabled), ...(pushToTalkActive ? { boxShadow: '0 0 8px rgba(125,255,179,.55)' } : null) }}>{microphoneEnabled ? <MicRoundedIcon/> : <MicOffRoundedIcon/>}</IconButton></Tooltip><Tooltip title={mutedForMe ? 'Слышать участников' : 'Заглушить всех для себя'} placement="right"><IconButton aria-label={mutedForMe ? 'Слышать участников' : 'Заглушить всех для себя'} onClick={onMuteAllToggle} sx={mediaControlSx(!mutedForMe)}>{mutedForMe ? <VolumeOffRoundedIcon/> : <VolumeUpRoundedIcon/>}</IconButton></Tooltip></Stack></Stack></Box></>;
};
