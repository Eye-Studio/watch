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
  Popover,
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
import AccountCircleRoundedIcon from '@mui/icons-material/AccountCircleRounded';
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
  playbackLabel: string;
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
  onProfileClick: () => void;
  profileAvatarUrl?: string | null;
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
  playbackLabel,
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
  onProfileClick,
  profileAvatarUrl,
  onParticipantsToggle,
  participantsVisible,
  reactionsEnabled,
  onReaction,
}) => {
  const isMobile = useMediaQuery('(max-width:600px)');
  const [mobileVolumeOpen, setMobileVolumeOpen] = useState(false);
  const [reactionAnchor, setReactionAnchor] = useState<HTMLElement | null>(null);
  const reactionCloseTimerRef = useRef<number | null>(null);
  const keepReactionPickerOpen = () => {
    if (reactionCloseTimerRef.current != null) window.clearTimeout(reactionCloseTimerRef.current);
    reactionCloseTimerRef.current = null;
  };
  const scheduleReactionPickerClose = () => {
    keepReactionPickerOpen();
    reactionCloseTimerRef.current = window.setTimeout(() => setReactionAnchor(null), 180);
  };
  const hasMobileOverflowActions = isMobile && (hasQualitySelector || hasAudioSelector);
  const shouldShowSpeedDial = speedDialActions.length > 0 || hasMobileOverflowActions;

  return (
  <Box
    sx={{
      position: 'fixed',
      left: { xs: 12, sm: 20, md: 28 },
      right: { xs: 12, sm: 20, md: 28 },
      bottom: 16,
      zIndex: 1305,
      transform: visible ? 'translateY(4px)' : 'translateY(130%)',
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
        borderRadius: 999,
        bgcolor: 'rgba(18, 22, 30, 0.52)',
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        backgroundImage: 'none',
        overflow: 'visible',
      }}
    >
      <Stack direction="row" gap={{ xs: 0.5, sm: 2 }} alignItems="center">
        {(() => {
          const iconButtonSx = {
            width: { xs: 34, sm: 40 },
            height: { xs: 34, sm: 40 },
            color: 'rgba(255,255,255,0.5)',
            bgcolor: 'transparent',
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
          } as const;

          return (
            <>
          {qrImageSrc ? (
            <Tooltip
              arrow
              placement="top"
              componentsProps={{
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
              <IconButton size="small" onClick={onQrClick} sx={iconButtonSx}>
                <QrCode2Icon />
              </IconButton>
            </Tooltip>
          ) : null}
          <IconButton
            size="small"
            disabled={!canTransport}
            onClick={onTransportToggle}
            sx={iconButtonSx}
          >
            {isPlaybackPaused ? <PlayArrowIcon /> : <PauseIcon />}
          </IconButton>
          <Box
            flex={1}
            gap={1.5}
            display="flex"
            alignItems="center"
            sx={{
              flexGrow: 1,
              minWidth: { xs: 54, sm: 120 },
            }}
          >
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
                width: '100%',
                height: 32,
                appearance: 'none',
                WebkitAppearance: 'none',
                background: 'transparent',
                cursor: canTransport ? 'pointer' : 'not-allowed',
                '&::-webkit-slider-runnable-track': {
                  height: '1px',
                  borderRadius: 999,
                  background: `linear-gradient(to right,
                    rgba(255,255,255,1) 0%,
                    rgba(255,255,255,1) var(--seek-fill, 0%),
                    rgba(255,255,255,0.2) var(--seek-fill, 0%),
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
                  width: 14,
                  height: 14,
                  borderRadius: '50%',
                  background: '#fff',
                  border: 0,
                  boxShadow: '0 0 0 1px rgba(255,255,255,0.22)',
                  marginTop: '-6.5px',
                },
                '&::-moz-range-thumb': {
                  width: 14,
                  height: 14,
                  borderRadius: '50%',
                  background: '#fff',
                  border: 0,
                  boxShadow: '0 0 0 1px rgba(255,255,255,0.22)',
                },
              }}
              style={{
                ['--seek-fill' as string]: `${sliderMaxSeconds > 0
                  ? Math.max(0, Math.min(100, (Math.round(playbackPositionMs / 1000) / sliderMaxSeconds) * 100))
                  : 0}%`,
              }}
            />
          </Box>
          <Typography
            ref={playbackLabelRef}
            variant="body2"
            sx={{
              display: { xs: 'none', sm: 'block' },
              minWidth: 128,
              textAlign: 'center',
              color: 'rgba(255,255,255,0.5)',
              transition: 'opacity 180ms ease, color 180ms ease',
              '.desktop-hover-shell:hover &': {
                color: '#fff',
              },
            }}
          >
            {playbackLabel}
          </Typography>
          <Box
            sx={{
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
          {hasQualitySelector && (
            <IconButton
              size="small"
              onClick={onQualityMenuOpen}
              sx={{ ...iconButtonSx, display: { xs: 'none', sm: 'inline-flex' } }}
            >
              <HighQualityIcon />
            </IconButton>
          )}
          {hasAudioSelector && (
            <IconButton
              size="small"
              onClick={onAudioMenuOpen}
              sx={{ ...iconButtonSx, display: { xs: 'none', sm: 'inline-flex' } }}
            >
              <AudiotrackIcon />
            </IconButton>
          )}
          <IconButton
            size="small"
            onClick={onFullscreenToggle}
            sx={iconButtonSx}
          >
            {isPlayerFullscreen ? <FullscreenExitIcon /> : <FitScreen />}
          </IconButton>
          {shouldShowSpeedDial ? (
            <Box
              sx={{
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
                {isMobile && hasQualitySelector ? (
                  <SpeedDialAction
                    icon={<HighQualityIcon />}
                    tooltipTitle="Quality"
                    onClick={(event) => {
                      onQualityMenuOpen(event);
                      onControlsFabOpenChange(false);
                    }}
                  />
                ) : null}
                {isMobile && hasAudioSelector ? (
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
          <Tooltip title="Профиль" placement="top" arrow>
            <IconButton size="small" onClick={onProfileClick} sx={iconButtonSx}>
              {profileAvatarUrl ? <Box component="img" src={profileAvatarUrl} alt="" sx={{ width: 28, height: 28, borderRadius: '50%', objectFit: 'cover' }} /> : <AccountCircleRoundedIcon />}
            </IconButton>
          </Tooltip>
          <Tooltip title={participantsVisible ? 'Скрыть участников' : 'Показать участников'} placement="top" arrow>
            <IconButton size="small" onClick={onParticipantsToggle} sx={{ ...iconButtonSx, color: participantsVisible ? '#fff' : iconButtonSx.color }}>
              <GroupsRoundedIcon />
            </IconButton>
          </Tooltip>
          {reactionsEnabled && <>
            <Tooltip title="Реакция" placement="top" arrow>
              <IconButton size="small" onMouseEnter={(event) => { keepReactionPickerOpen(); setReactionAnchor(event.currentTarget); }} onMouseLeave={scheduleReactionPickerClose} onClick={(event) => setReactionAnchor(event.currentTarget)} sx={iconButtonSx}><AddReactionRoundedIcon /></IconButton>
            </Tooltip>
            <Popover open={Boolean(reactionAnchor)} anchorEl={reactionAnchor} onClose={() => setReactionAnchor(null)} disableRestoreFocus anchorOrigin={{ vertical: 'top', horizontal: 'center' }} transformOrigin={{ vertical: 'bottom', horizontal: 'center' }} slotProps={{ paper: { onMouseEnter: keepReactionPickerOpen, onMouseLeave: scheduleReactionPickerClose, sx: { mb: 1, px: .75, py: .5, borderRadius: '14px', display: 'flex', gap: .25 } } }}>
              {['👍', '🔥', '❤️', '😂', '💩'].map((reaction) => <IconButton key={reaction} onClick={() => { onReaction(reaction); setReactionAnchor(null); }} sx={{ width: 42, height: 42, fontSize: 24 }}>{reaction}</IconButton>)}
            </Popover>
          </>}
            </>
          );
        })()}
      </Stack>
    </AppBar>
  </Box>
  );
};
