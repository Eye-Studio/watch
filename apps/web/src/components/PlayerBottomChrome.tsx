import {
  AppBar,
  Box,
  IconButton,
  Stack,
  SpeedDial,
  SpeedDialAction,
  SpeedDialIcon,
  Tooltip,
  Typography,
  useMediaQuery,
  Paper,
} from '@mui/material';
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import HighQualityIcon from '@mui/icons-material/HighQuality';
import AudiotrackIcon from '@mui/icons-material/Audiotrack';
import VolumeOffIcon from '@mui/icons-material/VolumeOff';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import QrCode2Icon from '@mui/icons-material/QrCode2';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import { FitScreen } from '@mui/icons-material';
import GroupsRoundedIcon from '@mui/icons-material/GroupsRounded';
import AddReactionRoundedIcon from '@mui/icons-material/AddReactionRounded';
import { useRef, useState } from 'react';

interface SpeedDialActionItem {
  key: string;
  icon: React.ReactNode;
  title: string;
}

interface PlayerBottomChromeProps {
  visible: boolean;
  controlsFabOpen: boolean;
  desktopHoverEnabled?: boolean;
  qrTitle: string;
  qrImageSrc: string | null;
  qrHint: string;
  canTransport: boolean;
  isPlaybackPaused: boolean;
  sliderMaxSeconds: number;
  playbackPositionMs: number;
  playbackPositionLabel: string;
  playbackDurationLabel: string;
  isMuted: boolean;
  playbackVolume: number;
  hasQualitySelector: boolean;
  hasAudioSelector: boolean;
  isPlayerFullscreen: boolean;
  playbackLabelRef: React.RefObject<HTMLParagraphElement | null>;
  playbackSliderRef: React.RefObject<HTMLInputElement | null>;
  onQrClick: () => void;
  onControlsFabOpenChange: (open: boolean) => void;
  speedDialActions: SpeedDialActionItem[];
  onSpeedDialAction: (key: string) => void;
  onTransportToggle: () => void;
  onSeekPointerDown: () => void;
  onSeekPointerUp: (event: React.PointerEvent<HTMLInputElement>) => void;
  onSeekChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onSeekBlur: (event: React.FocusEvent<HTMLInputElement>) => void;
  onMuteToggle: () => void;
  onVolumeChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onQualityMenuOpen: (event: React.MouseEvent<HTMLElement>) => void;
  onAudioMenuOpen: (event: React.MouseEvent<HTMLElement>) => void;
  onFullscreenToggle: () => void;
  onParticipantsToggle: () => void;
  participantsVisible: boolean;
  reactionsEnabled: boolean;
  onReaction: (reaction: string) => void;
}

export const PlayerBottomChrome: React.FC<PlayerBottomChromeProps> = ({
  visible,
  controlsFabOpen,
  desktopHoverEnabled,
  qrTitle,
  qrImageSrc,
  qrHint,
  canTransport,
  isPlaybackPaused,
  sliderMaxSeconds,
  playbackPositionMs,
  playbackPositionLabel,
  playbackDurationLabel,
  isMuted,
  playbackVolume,
  hasQualitySelector,
  hasAudioSelector,
  isPlayerFullscreen,
  playbackLabelRef,
  playbackSliderRef,
  onQrClick,
  onControlsFabOpenChange,
  speedDialActions,
  onSpeedDialAction,
  onTransportToggle,
  onSeekPointerDown,
  onSeekPointerUp,
  onSeekChange,
  onSeekBlur,
  onMuteToggle,
  onVolumeChange,
  onQualityMenuOpen,
  onAudioMenuOpen,
  onFullscreenToggle,
  onParticipantsToggle,
  participantsVisible,
  reactionsEnabled,
  onReaction,
}) => {
  const isMobile = useMediaQuery('(max-width:600px)');
  const [mobileVolumeOpen, setMobileVolumeOpen] = useState(false);
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const reactionCloseTimerRef = useRef<number | null>(null);
  const keepReactionPickerOpen = () => {
    if (reactionCloseTimerRef.current != null) window.clearTimeout(reactionCloseTimerRef.current);
    reactionCloseTimerRef.current = null;
  };
  const scheduleReactionPickerClose = () => {
    keepReactionPickerOpen();
    reactionCloseTimerRef.current = window.setTimeout(() => setReactionPickerOpen(false), 180);
  };
  const shouldShowSpeedDial = speedDialActions.length > 0 || hasQualitySelector || hasAudioSelector;
  const iconButtonSx = {
    width: { xs: 34, sm: 40 }, height: { xs: 34, sm: 40 }, color: 'rgba(255,255,255,0.5)', bgcolor: 'transparent', border: 0,
    transition: 'opacity 180ms ease, color 180ms ease', '& .MuiSvgIcon-root': { transition: 'filter 180ms ease' },
    '&:hover': { bgcolor: 'transparent', color: '#fff', '& .MuiSvgIcon-root': { filter: 'drop-shadow(0 0 6px rgba(255,255,255,.5))' } },
  } as const;

  return (
  <Box
    sx={{
      position: 'fixed',
      left: 12,
      right: 12,
      bottom: 12,
      zIndex: 1305,
      transform: visible || reactionPickerOpen ? 'translateY(4px)' : 'translateY(130%)',
      transition: 'transform 220ms ease',
      ...(desktopHoverEnabled
        ? {
            '.desktop-hover-shell:hover &': {
              transform: 'translateY(4px)',
            },
          }
        : null),
    }}
    onPointerDown={(event) => event.stopPropagation()}
  >
    <AppBar
      position="static"
      elevation={0}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      sx={{
        px: { xs: 1, sm: 1.5 },
        py: 1.2,
        borderRadius: '22px',
        bgcolor: 'rgba(18, 22, 30, 0.52)',
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        backgroundImage: 'none',
        overflow: 'visible',
        '& .MuiIconButton-root, & .MuiFab-root': {
          transition: 'color 180ms ease, filter 180ms ease, opacity 180ms ease',
        },
        '& .MuiIconButton-root:not(.Mui-disabled):hover, & .MuiFab-root:not(.Mui-disabled):hover': {
          color: '#fff',
          filter: 'drop-shadow(0 0 7px rgba(255,255,255,.58))',
        },
      }}
    >
      <Stack spacing={0.1}>
        <Stack direction="row" spacing={1.5} alignItems="center">
          <IconButton size="small" disabled={!canTransport} onClick={onTransportToggle} sx={iconButtonSx}>
            {isPlaybackPaused ? <PlayArrowIcon /> : <PauseIcon />}
          </IconButton>
          <Typography ref={playbackLabelRef} variant="caption" sx={{ color: 'rgba(255,255,255,.64)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
            {playbackPositionLabel}
          </Typography>
          <Box
            component="input"
            type="range"
            ref={playbackSliderRef}
            min={0}
            max={sliderMaxSeconds}
            defaultValue={Math.max(0, Math.min(sliderMaxSeconds, Math.round(playbackPositionMs / 1000)))}
            disabled={!canTransport}
            onPointerDown={onSeekPointerDown}
            onPointerUp={onSeekPointerUp}
            onChange={onSeekChange}
            onBlur={onSeekBlur}
            sx={{
              flex: 1,
              minWidth: 0,
              height: 24,
              appearance: 'none',
              WebkitAppearance: 'none',
              background: 'transparent',
              cursor: canTransport ? 'pointer' : 'not-allowed',
              '&::-webkit-slider-runnable-track': { height: '1px', borderRadius: 999, background: `linear-gradient(to right, rgba(255,255,255,1) 0%, rgba(255,255,255,1) var(--seek-fill, 0%), rgba(255,255,255,0.2) var(--seek-fill, 0%), rgba(255,255,255,0.2) 100%)` },
              '&::-moz-range-track': { height: '1px', borderRadius: 999, background: 'rgba(255,255,255,0.2)' },
              '&::-moz-range-progress': { height: '1px', borderRadius: 999, background: 'rgba(255,255,255,1)' },
              '&::-webkit-slider-thumb': { WebkitAppearance: 'none', appearance: 'none', width: 14, height: 14, borderRadius: '50%', background: '#fff', border: 0, boxShadow: '0 0 0 1px rgba(255,255,255,0.22)', marginTop: '-6.5px' },
              '&::-moz-range-thumb': { width: 14, height: 14, borderRadius: '50%', background: '#fff', border: 0, boxShadow: '0 0 0 1px rgba(255,255,255,0.22)' },
              '&:hover::-webkit-slider-runnable-track': { filter: 'drop-shadow(0 0 5px rgba(255,255,255,.75))' },
              '&:hover::-moz-range-track': { filter: 'drop-shadow(0 0 5px rgba(255,255,255,.75))' },
              '&:hover::-moz-range-progress': { filter: 'drop-shadow(0 0 5px rgba(255,255,255,.75))' },
              '&:hover::-webkit-slider-thumb': { boxShadow: '0 0 10px rgba(255,255,255,.9)' },
              '&:hover::-moz-range-thumb': { boxShadow: '0 0 10px rgba(255,255,255,.9)' },
            }}
            style={{ ['--seek-fill' as string]: `${sliderMaxSeconds > 0 ? Math.max(0, Math.min(100, (Math.round(playbackPositionMs / 1000) / sliderMaxSeconds) * 100)) : 0}%` }}
          />
          <Typography variant="caption" sx={{ color: 'rgba(255,255,255,.64)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
            {playbackDurationLabel}
          </Typography>
          <IconButton size="small" onClick={onFullscreenToggle} sx={iconButtonSx}>
            {isPlayerFullscreen ? <FullscreenExitIcon /> : <FitScreen />}
          </IconButton>
        </Stack>
        <Stack direction="row" gap={{ xs: 0.5, sm: 2 }} alignItems="center" sx={{ width: '100%' }}>
        {(() => {
          return (
            <>
          {qrImageSrc ? (
            <Tooltip
              arrow
              placement="top"
              slotProps={{
                popper: {
                  modifiers: [
                    { name: 'preventOverflow', options: { boundary: 'viewport', padding: 12 } },
                    { name: 'flip', options: { boundary: 'viewport', padding: 12 } },
                  ],
                },
                tooltip: {
                  sx: {
                    bgcolor: '#ffffff',
                    color: '#111827',
                    boxShadow: '0 20px 48px rgba(0,0,0,0.28)',
                    borderRadius: 1,
                  },
                },
                arrow: {
                  sx: {
                    color: '#ffffff',
                  },
                },
              }}
              title={(
                <Stack
                  spacing={1}
                  sx={{
                    p: 0.25,
                    maxWidth: 280,
                    color: '#111827',
                  }}
                >
                  <Typography variant="caption" textAlign="center" color="inherit">
                    {qrTitle}
                  </Typography>
                  <Box
                    component="img"
                    src={qrImageSrc}
                    alt="QR preview"
                    sx={{
                      width: 220,
                      height: 220,
                      borderRadius: 0.5,
                      bgcolor: '#fff',
                    }}
                  />
                  <Typography variant="caption" textAlign="center" sx={{ color: 'rgba(17, 24, 39, 0.78)' }}>
                    {qrHint}
                  </Typography>
                </Stack>
              )}
            >
              <IconButton size="small" onClick={onQrClick} sx={{ ...iconButtonSx, order: 1 }}>
                <QrCode2Icon />
              </IconButton>
            </Tooltip>
          ) : null}
          <Box sx={{ order: 3, flex: 1 }}/>
          <Box sx={{ order: 5, flex: 1 }}/>
          <Box
            sx={{
              order: 6,
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              '&:hover .volume-slider-wrap': {
                display: { xs: 'none', sm: 'flex' },
                width: { sm: 116 },
                opacity: { sm: 1 },
                ml: { sm: 0.5 },
              },
            }}
          >
            {mobileVolumeOpen && (
              <Box
                sx={{
                  display: { xs: 'flex', sm: 'none' },
                  position: 'absolute',
                  right: -5,
                  bottom: 44,
                  width: 44,
                  height: 132,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 999,
                  bgcolor: 'rgba(18, 22, 30, 0.88)',
                  border: '1px solid rgba(255,255,255,0.12)',
                  backdropFilter: 'blur(16px)',
                  WebkitBackdropFilter: 'blur(16px)',
                  boxShadow: '0 18px 48px rgba(0,0,0,0.36)',
                }}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <Box
                  component="input"
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(playbackVolume * 100)}
                  onChange={onVolumeChange}
                  sx={{
                    width: 98,
                    height: 28,
                    appearance: 'none',
                    WebkitAppearance: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    transform: 'rotate(-90deg)',
                    '&::-webkit-slider-runnable-track': {
                      height: '2px',
                      borderRadius: 999,
                      background: `linear-gradient(to right,
                        rgba(255,255,255,0.25) 0%,
                        rgba(255,255,255,0.25) ${100 - Math.round(playbackVolume * 100)}%,
                        rgba(255,255,255,1) ${100 - Math.round(playbackVolume * 100)}%,
                        rgba(255,255,255,1) 100%)`,
                    },
                    '&::-moz-range-track': {
                      height: '2px',
                      borderRadius: 999,
                      background: 'rgba(255,255,255,0.25)',
                    },
                    '&::-moz-range-progress': {
                      height: '2px',
                      borderRadius: 999,
                      background: 'rgba(255,255,255,1)',
                    },
                    '&::-webkit-slider-thumb': {
                      WebkitAppearance: 'none',
                      appearance: 'none',
                      width: 14,
                      height: 14,
                      borderRadius: '50%',
                      background: '#fff',
                      border: 0,
                      marginTop: '-6px',
                    },
                    '&::-moz-range-thumb': {
                      width: 14,
                      height: 14,
                      borderRadius: '50%',
                      background: '#fff',
                      border: 0,
                    },
                  }}
                />
              </Box>
            )}
            <Box
              className="volume-slider-wrap"
              sx={{
                display: { xs: 'none', sm: 'flex' },
                width: { sm: 0 },
                opacity: { sm: 0.5 },
                overflow: 'hidden',
                transition: 'width 220ms ease, opacity 220ms ease, margin-left 220ms ease',
              }}
            >
              <Box
                component="input"
                type="range"
                min={0}
                max={100}
                value={Math.round(playbackVolume * 100)}
                onChange={onVolumeChange}
                sx={{
                  width: 112,
                  height: 28,
                  appearance: 'none',
                  WebkitAppearance: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  '&::-webkit-slider-runnable-track': {
                    height: '1px',
                    borderRadius: 999,
                    background: `linear-gradient(to right,
                      rgba(255,255,255,1) 0%,
                      rgba(255,255,255,1) ${Math.round(playbackVolume * 100)}%,
                      rgba(255,255,255,0.2) ${Math.round(playbackVolume * 100)}%,
                      rgba(255,255,255,0.2) 100%)`,
                  },
                  '&::-moz-range-track': {
                    height: '1px',
                    borderRadius: 999,
                    background: 'rgba(255,255,255,0.2)',
                  },
                  '&::-moz-range-progress': {
                    height: '1px',
                    borderRadius: 999,
                    background: 'rgba(255,255,255,1)',
                  },
                  '&::-webkit-slider-thumb': {
                    WebkitAppearance: 'none',
                    appearance: 'none',
                    width: 12,
                    height: 12,
                    borderRadius: '50%',
                    background: '#fff',
                    border: 0,
                    marginTop: '-5.5px',
                  },
                  '&::-moz-range-thumb': {
                    width: 12,
                    height: 12,
                    borderRadius: '50%',
                    background: '#fff',
                    border: 0,
                  },
                }}
              />
            </Box>
            <IconButton
              size="small"
              onClick={() => {
                if (isMobile) {
                  setMobileVolumeOpen((open) => !open);
                  return;
                }
                onMuteToggle();
              }}
              sx={iconButtonSx}
            >
              {isMuted ? <VolumeOffIcon /> : <VolumeUpIcon />}
            </IconButton>
          </Box>
          {shouldShowSpeedDial ? (
            <Box
              sx={{
                order: 7,
                position: 'relative',
                width: { xs: 34, sm: 40 },
                height: { xs: 34, sm: 40 },
                '.MuiFab-root': {
                  width: { xs: 34, sm: 40 },
                  height: { xs: 34, sm: 40 },
                  minHeight: { xs: 34, sm: 40 },
                  bgcolor: 'transparent',
                  color: 'rgba(255,255,255,0.5)',
                  boxShadow: 'none',
                  border: 0,
                  transition: 'opacity 180ms ease, color 180ms ease',
                  '& .MuiSvgIcon-root': {
                    transition: 'filter 180ms ease',
                  },
                  '&:hover': {
                    bgcolor: 'transparent',
                    color: '#fff',
                    '& .MuiSvgIcon-root': {
                      filter: 'drop-shadow(0 0 6px rgba(255, 255, 255, 0.5))',
                    },
                  },
                },
              }}
            >
              <SpeedDial
                ariaLabel="Controls"
                direction="up"
                open={controlsFabOpen}
                onOpen={(_event, reason) => {
                  if (reason === 'toggle') {
                    onControlsFabOpenChange(true);
                  }
                }}
                onClose={(_event, reason) => {
                  if (reason === 'toggle' || reason === 'escapeKeyDown') {
                    onControlsFabOpenChange(false);
                  }
                }}
                icon={<SpeedDialIcon icon={<MoreHorizIcon />} openIcon={<MoreHorizIcon />} />}
                FabProps={{
                  color: 'secondary',
                  onClick: () => onControlsFabOpenChange(!controlsFabOpen),
                }}
                sx={{
                  position: 'absolute',
                  right: 0,
                  bottom: 0,
                  '.MuiSpeedDial-actions': {
                    mb: 1,
                  },
                }}
              >
                {hasQualitySelector ? (
                  <SpeedDialAction
                    icon={<HighQualityIcon />}
                    tooltipTitle="Quality"
                    onClick={(event) => {
                      onQualityMenuOpen(event);
                      onControlsFabOpenChange(false);
                    }}
                  />
                ) : null}
                {hasAudioSelector ? (
                  <SpeedDialAction
                    icon={<AudiotrackIcon />}
                    tooltipTitle="Audio"
                    onClick={(event) => {
                      onAudioMenuOpen(event);
                      onControlsFabOpenChange(false);
                    }}
                  />
                ) : null}
                {speedDialActions.map((action) => (
                  <SpeedDialAction
                    key={action.key}
                    icon={action.icon}
                    tooltipTitle={action.title}
                    onClick={() => onSpeedDialAction(action.key)}
                  />
                ))}
              </SpeedDial>
            </Box>
          ) : null}
          <Tooltip title={participantsVisible ? 'Скрыть участников' : 'Показать участников'} placement="top" arrow>
            <IconButton size="small" onClick={onParticipantsToggle} sx={{ ...iconButtonSx, order: 2, color: participantsVisible ? '#fff' : iconButtonSx.color }}>
              <GroupsRoundedIcon />
            </IconButton>
          </Tooltip>
          {reactionsEnabled && (
            <Box
              onMouseEnter={() => { keepReactionPickerOpen(); setReactionPickerOpen(true); }}
              onMouseLeave={scheduleReactionPickerClose}
              sx={{ order: 4, position: 'relative', width: { xs: 34, sm: 40 }, height: { xs: 34, sm: 40 } }}
            >
              <Tooltip title="Реакция" placement="top" arrow disableHoverListener={reactionPickerOpen}>
                <IconButton size="small" onClick={() => setReactionPickerOpen((open) => !open)} sx={iconButtonSx}><AddReactionRoundedIcon /></IconButton>
              </Tooltip>
              {reactionPickerOpen && (
                <Paper
                  elevation={0}
                  onPointerDown={(event) => event.stopPropagation()}
                  sx={{ position: 'absolute', left: '50%', bottom: 'calc(100% + 8px)', transform: 'translateX(-50%)', px: .75, py: .5, borderRadius: '14px', display: 'flex', gap: .25, bgcolor: 'rgba(18,22,30,.82)', border: '1px solid rgba(255,255,255,.12)', backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)', overflow: 'visible', '&:after': { content: '""', position: 'absolute', left: 0, right: 0, bottom: -8, height: 8 } }}
                >
                  {['👍', '🔥', '❤️', '😂', '💩'].map((reaction) => <IconButton key={reaction} onClick={() => { onReaction(reaction); setReactionPickerOpen(false); }} sx={{ width: 42, height: 42, fontSize: 24 }}>{reaction}</IconButton>)}
                </Paper>
              )}
            </Box>
          )}
            </>
          );
        })()}
        </Stack>
      </Stack>
    </AppBar>
  </Box>
  );
};
