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

const FaceVideo = ({ stream, muted, mirror = false, label }: { stream: MediaStream | null; muted: boolean; mirror?: boolean; label: string }) => {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => { if (ref.current) { ref.current.srcObject = stream; void ref.current.play().catch(() => undefined); } }, [stream]);
  const hasVideo = Boolean(stream?.getVideoTracks().some((track) => track.enabled && track.readyState === 'live' && !track.muted));
  return <Box sx={{ width: { xs: 72, sm: 88 }, height: { xs: 72, sm: 88 }, flex: '0 0 auto', position: 'relative', overflow: 'hidden', borderRadius: '12px', bgcolor: 'rgba(14,18,26,.92)', border: '1px solid rgba(255,255,255,.14)' }}>
    <Box component="video" ref={ref} autoPlay playsInline muted={muted} sx={{ width: '100%', height: '100%', objectFit: 'cover', display: hasVideo ? 'block' : 'none', transform: mirror ? 'scaleX(-1)' : undefined }}/>
    {!hasVideo && <Box sx={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center' }}><Typography fontWeight={850} color="rgba(255,255,255,.65)">{label.slice(0, 1).toUpperCase()}</Typography></Box>}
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

export const ParticipantStrip = ({ peerIds, localStream, remoteStreams, cameraEnabled, microphoneEnabled, microphonePermissionGranted, pushToTalkActive, mutedForMe, onVisibleVideoPeersChange, onCameraToggle, onMicrophoneToggle, onMuteAllToggle }: {
  peerIds: string[];
  localStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>;
  cameraEnabled: boolean;
  microphoneEnabled: boolean;
  microphonePermissionGranted: boolean;
  pushToTalkActive: boolean;
  mutedForMe: boolean;
  onVisibleVideoPeersChange: (peerIds: string[]) => void;
  onCameraToggle: () => void;
  onMicrophoneToggle: () => void;
  onMuteAllToggle: () => void;
}) => {
  const pageSize = 3;
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(peerIds.length / pageSize));
  const safePage = Math.min(page, pageCount - 1);
  const visiblePeerIds = useMemo(() => peerIds.slice(safePage * pageSize, safePage * pageSize + pageSize), [peerIds, safePage]);
  useEffect(() => { if (page !== safePage) setPage(safePage); }, [page, safePage]);
  useEffect(() => { onVisibleVideoPeersChange(visiblePeerIds); }, [onVisibleVideoPeersChange, visiblePeerIds]);
  const controlSx = { width: 36, height: 36, color: '#fff', bgcolor: 'rgba(255,255,255,.09)', '&:hover': { bgcolor: 'rgba(255,255,255,.17)' } } as const;
  return <Box sx={{ position: 'fixed', left: '50%', bottom: 92, zIndex: 1303, transform: 'translateX(-50%)', maxWidth: 'calc(100vw - 24px)', p: 1, borderRadius: '16px', bgcolor: 'rgba(18,22,30,.58)', border: '1px solid rgba(255,255,255,.1)', backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)', boxShadow: '0 16px 50px rgba(0,0,0,.34)' }} onPointerDown={(event) => event.stopPropagation()}>
    <Stack direction="row" spacing={1} alignItems="center">
      <FaceVideo stream={localStream} muted mirror label="Вы"/>
      {pageCount > 1 && <IconButton onClick={() => setPage((value) => Math.max(0, value - 1))} disabled={safePage === 0} sx={controlSx}><ChevronLeftRoundedIcon/></IconButton>}
      {visiblePeerIds.map((id) => <FaceVideo key={id} stream={remoteStreams[id] ?? null} muted label={`Зритель ${id.slice(-4)}`}/>)}
      {pageCount > 1 && <IconButton onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))} disabled={safePage === pageCount - 1} sx={controlSx}><ChevronRightRoundedIcon/></IconButton>}
      <Stack spacing={.5} sx={{ ml: .5 }}>
        <Stack direction="row" spacing={.5}>
          <Tooltip title={cameraEnabled ? 'Выключить камеру' : 'Включить камеру'}><IconButton onClick={onCameraToggle} sx={controlSx}>{cameraEnabled ? <VideocamRoundedIcon/> : <VideocamOffRoundedIcon/>}</IconButton></Tooltip>
          <Tooltip title={microphoneEnabled ? 'Выключить микрофон' : 'Включить микрофон'}><IconButton onClick={onMicrophoneToggle} sx={controlSx}>{microphoneEnabled ? <MicRoundedIcon/> : <MicOffRoundedIcon/>}</IconButton></Tooltip>
          <Tooltip title={mutedForMe ? 'Слышать участников' : 'Заглушить всех для себя'}><IconButton onClick={onMuteAllToggle} sx={controlSx}>{mutedForMe ? <VolumeOffRoundedIcon/> : <VolumeUpRoundedIcon/>}</IconButton></Tooltip>
        </Stack>
        <Typography variant="caption" textAlign="center" color={pushToTalkActive ? '#7dffb3' : 'rgba(255,255,255,.52)'}>{microphonePermissionGranted ? 'PTT · удерживай V' : 'Сначала разреши микрофон'}</Typography>
      </Stack>
    </Stack>
  </Box>;
};
