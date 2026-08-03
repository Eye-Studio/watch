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
import type { ConferenceTransport } from '../conference';
import type { RoomMember } from '../types/watch';

type VideoTransport = ConferenceTransport | 'mixed' | null;

const transportFrame = (transport: VideoTransport) => transport === 'turn'
  ? { borderColor: '#4aa3ff', boxShadow: '0 0 0 1px rgba(74,163,255,.28), 0 0 14px rgba(74,163,255,.2)' }
  : transport === 'stun'
    ? { borderColor: '#42dc88', boxShadow: '0 0 0 1px rgba(66,220,136,.25), 0 0 14px rgba(66,220,136,.18)' }
    : transport === 'mixed'
      ? {
          animation: 'conferenceMixedTransport 1.6s ease-in-out infinite',
          '@keyframes conferenceMixedTransport': {
            '0%, 100%': { borderColor: '#42dc88', boxShadow: '0 0 0 1px rgba(66,220,136,.25), 0 0 14px rgba(66,220,136,.18)' },
            '50%': { borderColor: '#4aa3ff', boxShadow: '0 0 0 1px rgba(74,163,255,.28), 0 0 14px rgba(74,163,255,.2)' },
          },
        }
      : {};

const FaceVideo = ({ stream, muted, mirror = false, cameraOn = true, label, avatarUrl, transport = null, onClick, large = false, enlarged = false }: { stream: MediaStream | null; muted: boolean; mirror?: boolean; cameraOn?: boolean; label: string; avatarUrl?: string | null; transport?: VideoTransport; onClick?: () => void; large?: boolean; enlarged?: boolean }) => {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => { if (ref.current) { ref.current.srcObject = stream; void ref.current.play().catch(() => undefined); } }, [stream]);
  const hasVideo = cameraOn && Boolean(stream?.getVideoTracks().some((track) => track.enabled && track.readyState === 'live'));
  return <Box title={transport === 'turn' ? 'TURN relay' : transport === 'stun' ? 'Прямое соединение (STUN)' : transport === 'mixed' ? 'Смешанное соединение STUN / TURN' : undefined} onClick={onClick} sx={{ width: large ? { xs: 'calc(100vw - 24px)', sm: 'min(72vw, 860px)' } : enlarged ? { xs: 144, sm: 176 } : { xs: 72, sm: 88 }, height: large ? 'auto' : enlarged ? { xs: 144, sm: 176 } : { xs: 72, sm: 88 }, aspectRatio: large ? '4 / 3' : undefined, flex: '0 0 auto', position: 'relative', overflow: 'hidden', borderRadius: '12px', bgcolor: 'rgba(14,18,26,.92)', border: '2px solid rgba(255,255,255,.14)', cursor: onClick ? 'pointer' : undefined, transition: 'width 180ms ease, height 180ms ease', ...transportFrame(transport) }}>
    <Box component="video" ref={ref} autoPlay playsInline muted={muted} disablePictureInPicture disableRemotePlayback sx={{ width: '100%', height: '100%', objectFit: 'cover', display: hasVideo ? 'block' : 'none', transform: mirror ? 'scaleX(-1)' : undefined }}/>
    {!hasVideo && <Box sx={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center' }}>{avatarUrl
      ? <Box component="img" src={avatarUrl} alt="" sx={{ width: large ? 88 : enlarged ? 72 : 36, height: large ? 88 : enlarged ? 72 : 36, borderRadius: '50%', objectFit: 'cover', opacity: .88 }}/>
      : <AccountCircleRoundedIcon sx={{ fontSize: large ? 96 : enlarged ? 84 : 42, color: 'rgba(255,255,255,.28)' }}/>}</Box>}
    <Typography variant="caption" sx={{ position: 'absolute', left: 5, right: 5, bottom: 3, color: '#fff', textShadow: '0 1px 4px #000', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</Typography>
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

export const ParticipantStrip = ({ peerIds, members, localAvatarUrl, localStream, remoteStreams, remoteCameraEnabled, peerTransports, localVideoTransport, cameraEnabled, microphoneEnabled, microphonePermissionGranted, pushToTalkActive, showPushToTalkHint, mutedForMe, largeTiles, fullVideoPeerId, controlsVisible, desktopHoverEnabled, onVisibleVideoPeersChange, onFullVideoPeerChange, onLargeTilesChange, onCameraToggle, onMicrophoneToggle, onMuteAllToggle }: {
  peerIds: string[];
  members: RoomMember[];
  localAvatarUrl?: string | null;
  localStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>;
  remoteCameraEnabled: Record<string, boolean>;
  peerTransports: Record<string, ConferenceTransport>;
  localVideoTransport: VideoTransport;
  cameraEnabled: boolean;
  microphoneEnabled: boolean;
  microphonePermissionGranted: boolean;
  pushToTalkActive: boolean;
  showPushToTalkHint: boolean;
  mutedForMe: boolean;
  largeTiles: boolean;
  fullVideoPeerId: string | null;
  controlsVisible: boolean;
  desktopHoverEnabled: boolean;
  onVisibleVideoPeersChange: (peerIds: string[]) => void;
  onFullVideoPeerChange: (peerId: string | null) => void;
  onLargeTilesChange: (large: boolean) => void;
  onCameraToggle: () => void;
  onMicrophoneToggle: () => void;
  onMuteAllToggle: () => void;
}) => {
  const pageSize = largeTiles ? 1 : 3;
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(peerIds.length / pageSize));
  const safePage = Math.min(page, pageCount - 1);
  const visiblePeerIds = useMemo(() => peerIds.slice(safePage * pageSize, safePage * pageSize + pageSize), [pageSize, peerIds, safePage]);
  const memberBySocketId = useMemo(() => new Map(members.map((member) => [member.socketId, member])), [members]);
  useEffect(() => { if (page !== safePage) setPage(safePage); }, [page, safePage]);
  useEffect(() => { onVisibleVideoPeersChange(visiblePeerIds); }, [onVisibleVideoPeersChange, visiblePeerIds]);
  const controlSx = { width: 36, height: 36, color: '#fff', bgcolor: 'rgba(255,255,255,.09)', '&:hover': { bgcolor: 'rgba(255,255,255,.17)' } } as const;
  const mediaControlSx = (enabled: boolean) => ({
    width: 26,
    height: 26,
    minWidth: 26,
    color: enabled ? '#fff' : '#ff5d67',
    bgcolor: enabled ? 'rgba(255,255,255,.09)' : 'rgba(255,55,68,.12)',
    '& .MuiSvgIcon-root': { fontSize: 17 },
    '&:hover': { bgcolor: enabled ? 'rgba(255,255,255,.17)' : 'rgba(255,55,68,.2)' },
  } as const);
  const microphoneTooltip = <Stack spacing={.15}>
    <Typography variant="caption">{microphoneEnabled ? 'Выключить микрофон' : microphonePermissionGranted ? 'Включить микрофон' : 'Разрешить и включить микрофон'}</Typography>
    {showPushToTalkHint && microphonePermissionGranted && <Typography variant="caption" color="rgba(255,255,255,.62)">PTT: удерживай V — временно {microphoneEnabled ? 'выключить' : 'включить'}</Typography>}
  </Stack>;
  return <>
  {fullVideoPeerId && <Box onClick={() => onFullVideoPeerChange(null)} sx={{ position: 'fixed', inset: 0, zIndex: 1302, display: 'grid', placeItems: 'center', bgcolor: 'rgba(0,0,0,.34)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}>
    <Box onClick={(event) => event.stopPropagation()}><FaceVideo large stream={remoteStreams[fullVideoPeerId] ?? null} muted cameraOn={remoteCameraEnabled[fullVideoPeerId] ?? false} avatarUrl={memberBySocketId.get(fullVideoPeerId)?.avatarUrl} transport={peerTransports[fullVideoPeerId] ?? null} label={memberBySocketId.get(fullVideoPeerId)?.displayName || memberBySocketId.get(fullVideoPeerId)?.userName || `Зритель ${fullVideoPeerId.slice(-4)}`} onClick={() => onFullVideoPeerChange(null)}/></Box>
  </Box>}
  <Box sx={{ position: 'fixed', left: '50%', bottom: controlsVisible ? { xs: 112, sm: 124 } : 12, zIndex: 1303, transform: 'translateX(-50%)', transition: 'bottom 220ms ease', maxWidth: 'calc(100vw - 24px)', p: 1, pr: 4.5, borderRadius: '16px', bgcolor: 'rgba(18,22,30,.58)', border: '1px solid rgba(255,255,255,.1)', backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)', boxShadow: '0 16px 50px rgba(0,0,0,.34)', ...(desktopHoverEnabled ? { '.desktop-hover-shell:hover &': { bottom: { xs: 112, sm: 124 } } } : null) }} onPointerDown={(event) => event.stopPropagation()}>
    <Tooltip title={largeTiles ? 'Уменьшить участников' : 'Увеличить участников'} placement="right">
      <IconButton aria-label={largeTiles ? 'Уменьшить участников' : 'Увеличить участников'} onClick={() => onLargeTilesChange(!largeTiles)} sx={{ position: 'absolute', top: 7, right: 7, width: 24, height: 24, color: largeTiles ? '#fff' : 'rgba(255,255,255,.62)', bgcolor: largeTiles ? 'rgba(255,255,255,.15)' : 'transparent', '& .MuiSvgIcon-root': { fontSize: 17 }, '&:hover': { bgcolor: 'rgba(255,255,255,.18)' } }}>
        {largeTiles ? <PhotoSizeSelectSmallRoundedIcon/> : <PhotoSizeSelectLargeRoundedIcon/>}
      </IconButton>
    </Tooltip>
    <Stack direction="row" spacing={1} alignItems="center">
      <FaceVideo enlarged={largeTiles} stream={localStream} muted mirror cameraOn={cameraEnabled} avatarUrl={localAvatarUrl} transport={localVideoTransport} label="Вы"/>
      {pageCount > 1 && <IconButton onClick={() => setPage((value) => Math.max(0, value - 1))} disabled={safePage === 0} sx={controlSx}><ChevronLeftRoundedIcon/></IconButton>}
      {visiblePeerIds.map((id) => <FaceVideo key={id} enlarged={largeTiles} stream={remoteStreams[id] ?? null} muted cameraOn={remoteCameraEnabled[id] ?? false} avatarUrl={memberBySocketId.get(id)?.avatarUrl} transport={peerTransports[id] ?? null} label={memberBySocketId.get(id)?.displayName || memberBySocketId.get(id)?.userName || `Зритель ${id.slice(-4)}`} onClick={() => onFullVideoPeerChange(id)}/>)}
      {pageCount > 1 && <IconButton onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))} disabled={safePage === pageCount - 1} sx={controlSx}><ChevronRightRoundedIcon/></IconButton>}
      <Stack spacing="2px" sx={{ ml: .25, height: largeTiles ? { xs: 144, sm: 176 } : { xs: 72, sm: 88 }, justifyContent: 'center', transition: 'height 180ms ease' }}>
        <Tooltip title={cameraEnabled ? 'Выключить камеру' : 'Включить камеру'} placement="right"><IconButton onClick={onCameraToggle} sx={mediaControlSx(cameraEnabled)}>{cameraEnabled ? <VideocamRoundedIcon/> : <VideocamOffRoundedIcon/>}</IconButton></Tooltip>
        <Tooltip title={microphoneTooltip} placement="right"><IconButton onClick={onMicrophoneToggle} sx={{ ...mediaControlSx(microphoneEnabled), ...(pushToTalkActive ? { boxShadow: '0 0 10px rgba(125,255,179,.55)' } : null) }}>{microphoneEnabled ? <MicRoundedIcon/> : <MicOffRoundedIcon/>}</IconButton></Tooltip>
        <Tooltip title={mutedForMe ? 'Слышать участников' : 'Заглушить всех для себя'} placement="right"><IconButton onClick={onMuteAllToggle} sx={mediaControlSx(!mutedForMe)}>{mutedForMe ? <VolumeOffRoundedIcon/> : <VolumeUpRoundedIcon/>}</IconButton></Tooltip>
      </Stack>
    </Stack>
  </Box></>;
};
