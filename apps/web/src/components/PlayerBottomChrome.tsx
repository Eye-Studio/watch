import {
  AppBar,
  Box,
  ClickAwayListener,
  Grow,
  IconButton,
  Stack,
  Tooltip,
  Typography,
  useMediaQuery,
  Paper,
  Switch,
} from '@mui/material';
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import SkipPreviousRoundedIcon from '@mui/icons-material/SkipPreviousRounded';
import SkipNextRoundedIcon from '@mui/icons-material/SkipNextRounded';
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
  forceHidden?: boolean;
  qrTitle: string;
  qrImageSrc: string | null;
  qrHint: string;
  canTransport: boolean;
  isPlaybackPaused: boolean;
  sliderMaxSeconds: number;
  playbackPositionMs: number;
  playbackBufferedMs: number;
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
  onPreviousItem?: () => void;
  onNextItem?: () => void;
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
  showOtherReactions: boolean;
  onShowOtherReactionsChange: (visible: boolean) => void;
  onReaction: (reaction: string) => void;
  onChromeInteractionStart?: () => void;
  onChromeInteractionEnd?: () => void;
}

export const PlayerBottomChrome: React.FC<PlayerBottomChromeProps> = ({
  visible,
  controlsFabOpen,
  desktopHoverEnabled,
  forceHidden,
  qrTitle,
  qrImageSrc,
  qrHint,
  canTransport,
  isPlaybackPaused,
  sliderMaxSeconds,
  playbackPositionMs,
  playbackBufferedMs,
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
  onPreviousItem,
  onNextItem,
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
  showOtherReactions,
  onShowOtherReactionsChange,
  onReaction,
  onChromeInteractionStart,
  onChromeInteractionEnd,
}) => {
  const isMobile = useMediaQuery('(max-width:600px)');
  const [mobileVolumeOpen, setMobileVolumeOpen] = useState(false);
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const [qrPreviewOpen, setQrPreviewOpen] = useState(false);
  const reactionCloseTimerRef = useRef<number | null>(null);
  const overflowCloseTimerRef = useRef<number | null>(null);
  const keepReactionPickerOpen = () => {
    if (reactionCloseTimerRef.current != null) window.clearTimeout(reactionCloseTimerRef.current);
    reactionCloseTimerRef.current = null;
  };
  const scheduleReactionPickerClose = () => {
    keepReactionPickerOpen();
    reactionCloseTimerRef.current = window.setTimeout(() => setReactionPickerOpen(false), 180);
  };
  const keepOverflowOpen = () => {
    if (overflowCloseTimerRef.current != null) window.clearTimeout(overflowCloseTimerRef.current);
    overflowCloseTimerRef.current = null;
    onControlsFabOpenChange(true);
  };
  const scheduleOverflowClose = () => {
    if (overflowCloseTimerRef.current != null) window.clearTimeout(overflowCloseTimerRef.current);
    overflowCloseTimerRef.current = window.setTimeout(() => onControlsFabOpenChange(false), 180);
  };
  const shouldShowSpeedDial = speedDialActions.length > 0 || hasQualitySelector || hasAudioSelector;
  const iconButtonSx = {
    width: { xs: 34, sm: 40 }, height: { xs: 34, sm: 40 }, color: 'rgba(255,255,255,0.5)', bgcolor: 'transparent', border: 0,
    transition: 'opacity 180ms ease, color 180ms ease', '& .MuiSvgIcon-root': { transition: 'filter 180ms ease' },
    '&:hover': { bgcolor: 'transparent', color: '#fff', '& .MuiSvgIcon-root': { filter: 'drop-shadow(0 0 6px rgba(255,255,255,.5))' } },
  } as const;
  const popupPaperSx = {
    p: .5,
    borderRadius: '14px',
    bgcolor: 'rgba(18,22,30,.82)',
    border: '1px solid rgba(255,255,255,.12)',
    boxShadow: '0 18px 48px rgba(0,0,0,.34)',
    backdropFilter: 'blur(18px)',
    WebkitBackdropFilter: 'blur(18px)',
  } as const;

  return (
  <Box
    sx={{
      position: 'fixed',
      left: 12,
      right: 12,
      bottom: 12,
      zIndex: 1305,
      transform: !forceHidden && (visible || isPlaybackPaused || reactionPickerOpen || qrPreviewOpen) ? 'translateY(0)' : 'translateY(130%)',
      transition: 'transform 220ms ease',
      ...(desktopHoverEnabled
        ? {
            '.desktop-hover-shell:hover &': {
              transform: 'translateY(0)',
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
        <Stack direction="row" spacing={{ xs: .5, sm: 1.5 }} alignItems="center">
          <Stack direction="row" spacing={0} alignItems="center">
          {onPreviousItem && <Tooltip title="Предыдущее видео"><IconButton aria-label="Предыдущее видео" size="small" onClick={onPreviousItem} sx={iconButtonSx}><SkipPreviousRoundedIcon /></IconButton></Tooltip>}
          <IconButton aria-label={isPlaybackPaused ? 'Воспроизвести' : 'Пауза'} size="small" disabled={!canTransport} onClick={onTransportToggle} sx={iconButtonSx}>
            {isPlaybackPaused ? <PlayArrowIcon /> : <PauseIcon />}
          </IconButton>
          {onNextItem && <Tooltip title="Следующее видео"><IconButton aria-label="Следующее видео" size="small" onClick={onNextItem} sx={iconButtonSx}><SkipNextRoundedIcon /></IconButton></Tooltip>}
          </Stack>
          <Typography ref={playbackLabelRef} variant="caption" sx={{ color: 'rgba(255,255,255,.64)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
            {playbackPositionLabel}
          </Typography>
          <Box
            component="input"
            type="range"
            aria-label="Позиция воспроизведения"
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
              '&::-webkit-slider-runnable-track': { height: '1px', borderRadius: 999, background: `linear-gradient(to right, rgba(255,255,255,1) 0%, rgba(255,255,255,1) var(--seek-fill, 0%), rgba(255,255,255,.34) var(--seek-fill, 0%), rgba(255,255,255,.34) var(--buffer-fill, 0%), rgba(255,255,255,.08) var(--buffer-fill, 0%), rgba(255,255,255,.08) 100%)` },
              '&::-moz-range-track': { height: '1px', borderRadius: 999, background: `linear-gradient(to right, rgba(255,255,255,1) 0%, rgba(255,255,255,1) var(--seek-fill, 0%), rgba(255,255,255,.34) var(--seek-fill, 0%), rgba(255,255,255,.34) var(--buffer-fill, 0%), rgba(255,255,255,.08) var(--buffer-fill, 0%), rgba(255,255,255,.08) 100%)` },
              '&::-moz-range-progress': { height: '1px', borderRadius: 999, background: 'transparent' },
              '&::-webkit-slider-thumb': { WebkitAppearance: 'none', appearance: 'none', width: 14, height: 14, borderRadius: '50%', background: '#fff', border: 0, boxShadow: '0 0 0 1px rgba(255,255,255,0.22)', marginTop: '-6.5px' },
              '&::-moz-range-thumb': { width: 14, height: 14, borderRadius: '50%', background: '#fff', border: 0, boxShadow: '0 0 0 1px rgba(255,255,255,0.22)' },
              '&:hover::-webkit-slider-runnable-track': { filter: 'drop-shadow(0 0 5px rgba(255,255,255,.75))' },
              '&:hover::-moz-range-track': { filter: 'drop-shadow(0 0 5px rgba(255,255,255,.75))' },
              '&:hover::-moz-range-progress': { filter: 'drop-shadow(0 0 5px rgba(255,255,255,.75))' },
              '&:hover::-webkit-slider-thumb': { boxShadow: '0 0 10px rgba(255,255,255,.9)' },
              '&:hover::-moz-range-thumb': { boxShadow: '0 0 10px rgba(255,255,255,.9)' },
            }}
            style={{
              ['--seek-fill' as string]: `${sliderMaxSeconds > 0 ? Math.max(0, Math.min(100, (Math.round(playbackPositionMs / 1000) / sliderMaxSeconds) * 100)) : 0}%`,
              ['--buffer-fill' as string]: `${sliderMaxSeconds > 0 ? Math.max(0, Math.min(100, (Math.max(playbackPositionMs, playbackBufferedMs) / 1000 / sliderMaxSeconds) * 100)) : 0}%`,
            }}
          />
          <Typography variant="caption" sx={{ color: 'rgba(255,255,255,.64)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
            {playbackDurationLabel}
          </Typography>
          <IconButton aria-label={isPlayerFullscreen ? 'Выйти из полноэкранного режима' : 'Полноэкранный режим'} size="small" onClick={onFullscreenToggle} sx={iconButtonSx}>
            {isPlayerFullscreen ? <FullscreenExitIcon /> : <FitScreen />}
          </IconButton>
        </Stack>
        <Stack direction="row" gap={0.5} alignItems="center" sx={{ width: '100%' }}>
        {(() => {
          return (
            <>
          {qrImageSrc ? (
            <Tooltip
              arrow
              placement="top"
              open={qrPreviewOpen}
              enterDelay={80}
              leaveDelay={180}
              onOpen={() => {
                setQrPreviewOpen(true);
                onChromeInteractionStart?.();
              }}
              onClose={() => {
                setQrPreviewOpen(false);
                onChromeInteractionEnd?.();
              }}
              slotProps={{
                popper: {
                  modifiers: [
                    { name: 'offset', options: { offset: [0, 48] } },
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
                    maxWidth: 'none',
                    p: 1,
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
                    width: 220,
                    maxWidth: 220,
                    color: '#111827',
                    '@media (max-height: 520px)': {
                      width: 156,
                      maxWidth: 156,
                      gap: 0.5,
                    },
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
                      '@media (max-height: 520px)': {
                        width: 156,
                        height: 156,
                      },
                    }}
                  />
                  <Typography variant="caption" textAlign="center" sx={{ width: '100%', color: 'rgba(17, 24, 39, 0.78)', whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.35 }}>
                    {qrHint}
                  </Typography>
                </Stack>
              )}
            >
              <IconButton aria-label="QR-код комнаты" size="small" onClick={onQrClick} sx={{ ...iconButtonSx, order: 1 }}>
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
                  aria-label="Громкость"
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
                aria-label="Громкость"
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
              aria-label={isMobile ? 'Настроить громкость' : isMuted ? 'Включить звук' : 'Выключить звук'}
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
            <ClickAwayListener onClickAway={() => onControlsFabOpenChange(false)}>
              <Box onMouseEnter={keepOverflowOpen} onMouseLeave={scheduleOverflowClose} sx={{ order: 7, position: 'relative', width: { xs: 34, sm: 40 }, height: { xs: 34, sm: 40 } }}>
                <IconButton size="small" aria-label="Ещё" onClick={() => onControlsFabOpenChange(!controlsFabOpen)} sx={iconButtonSx}>
                  <MoreHorizIcon />
                </IconButton>
                <Box sx={{ position: 'absolute', right: 0, bottom: 'calc(100% + 8px)' }}>
                  <Grow in={controlsFabOpen} mountOnEnter unmountOnExit timeout={180} style={{ transformOrigin: 'right bottom' }}>
                    <Paper elevation={0} sx={popupPaperSx}>
                      <Stack direction="row" spacing={.25}>
                        {hasQualitySelector && <Tooltip title="Качество" placement="top" arrow><IconButton aria-label="Качество" size="small" onClick={(event) => { onQualityMenuOpen(event); onControlsFabOpenChange(false); }} sx={iconButtonSx}><HighQualityIcon /></IconButton></Tooltip>}
                        {hasAudioSelector && <Tooltip title="Аудиодорожка" placement="top" arrow><IconButton aria-label="Аудиодорожка" size="small" onClick={(event) => { onAudioMenuOpen(event); onControlsFabOpenChange(false); }} sx={iconButtonSx}><AudiotrackIcon /></IconButton></Tooltip>}
                        {speedDialActions.map((action) => <Tooltip key={action.key} title={action.title} placement="top" arrow><IconButton aria-label={action.title} size="small" onClick={() => { onSpeedDialAction(action.key); onControlsFabOpenChange(false); }} sx={iconButtonSx}>{action.icon}</IconButton></Tooltip>)}
                      </Stack>
                    </Paper>
                  </Grow>
                </Box>
              </Box>
            </ClickAwayListener>
          ) : null}
          <Tooltip title={participantsVisible ? 'Скрыть участников' : 'Показать участников'} placement="top" arrow>
            <IconButton aria-label={participantsVisible ? 'Скрыть участников' : 'Показать участников'} size="small" onClick={onParticipantsToggle} sx={{ ...iconButtonSx, order: 2, color: participantsVisible ? '#fff' : iconButtonSx.color }}>
              <GroupsRoundedIcon />
            </IconButton>
          </Tooltip>
          {reactionsEnabled && (
            <Box
              onMouseEnter={() => { keepReactionPickerOpen(); setReactionPickerOpen(true); }}
              onMouseLeave={scheduleReactionPickerClose}
              sx={{ order: 4, position: 'relative', width: { xs: 34, sm: 40 }, height: { xs: 34, sm: 40 } }}
            >
              <IconButton size="small" aria-label="Реакции" onClick={() => setReactionPickerOpen((open) => !open)} sx={iconButtonSx}><AddReactionRoundedIcon /></IconButton>
              <Box sx={{ position: 'absolute', left: '50%', bottom: 'calc(100% + 8px)', transform: 'translateX(-50%)', '&:after': { content: '""', position: 'absolute', left: 0, right: 0, bottom: -8, height: 8 } }}>
                <Grow in={reactionPickerOpen} mountOnEnter unmountOnExit timeout={180} style={{ transformOrigin: 'center bottom' }}>
                  <Paper elevation={0} onPointerDown={(event) => event.stopPropagation()} sx={{ ...popupPaperSx, px: .75, display: 'flex', alignItems: 'center', gap: .25 }}>
                    <Stack direction="row" spacing={.25}>
                      {['👍', '🔥', '❤️', '😂', '💩'].map((reaction) => <IconButton aria-label={`Отправить реакцию ${reaction}`} key={reaction} onClick={() => onReaction(reaction)} sx={{ width: 42, height: 42, fontSize: 24 }}>{reaction}</IconButton>)}
                    </Stack>
                    <Box sx={{ width: '1px', height: 30, bgcolor: 'rgba(255,255,255,.12)', mx: .65 }}/>
                    <Tooltip title="Показывать реакции" placement="top" arrow>
                      <Switch size="small" checked={showOtherReactions} onChange={(event) => onShowOtherReactionsChange(event.target.checked)} inputProps={{ 'aria-label': 'Показывать реакции' }} sx={{ ml: .15, mr: .05 }} />
                    </Tooltip>
                  </Paper>
                </Grow>
              </Box>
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
