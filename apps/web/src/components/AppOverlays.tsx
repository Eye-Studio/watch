import { Alert, Backdrop, Menu, MenuItem, Snackbar } from '@mui/material';
import { useAppUiStore } from '../stores/useAppUiStore';

interface QualityOption {
  level: number;
  label: string;
}

interface AudioTrackOption {
  index: number;
  label: string;
}

interface AppOverlaysProps {
  selectedQualityLevel: number;
  qualityOptions: QualityOption[];
  selectedAudioTrackIndex: number;
  audioTrackOptions: AudioTrackOption[];
  scannerError: string | null;
  onSelectQualityLevel: (level: number) => void;
  onSelectAudioTrack: (index: number) => void;
  clearScannerError: () => void;
}

export const AppOverlays: React.FC<AppOverlaysProps> = ({
  selectedQualityLevel,
  qualityOptions,
  selectedAudioTrackIndex,
  audioTrackOptions,
  scannerError,
  onSelectQualityLevel,
  onSelectAudioTrack,
  clearScannerError,
}) => {
  const {
    controlsFabOpen,
    qualityMenuAnchor,
    audioMenuAnchor,
    copiedMessage,
    errorText,
    closeQualityMenu,
    closeAudioMenu,
    clearCopiedMessage,
    clearErrorText,
  } = useAppUiStore();

  return (
    <>
    <Backdrop
      open={controlsFabOpen}
      sx={{
        zIndex: 1200,
        pointerEvents: 'none',
        backgroundColor: 'rgba(15, 23, 42, 0.42)',
        backdropFilter: 'blur(9px)',
        WebkitBackdropFilter: 'blur(9px)',
        transition: 'opacity 260ms ease',
      }}
    />
    <Menu anchorEl={qualityMenuAnchor} open={Boolean(qualityMenuAnchor)} onClose={closeQualityMenu}>
      <MenuItem selected={selectedQualityLevel === -1} onClick={() => onSelectQualityLevel(-1)}>
        Auto
      </MenuItem>
      {qualityOptions.map((option) => (
        <MenuItem
          key={`quality-${option.level}`}
          selected={selectedQualityLevel === option.level}
          onClick={() => onSelectQualityLevel(option.level)}
        >
          {option.label}
        </MenuItem>
      ))}
    </Menu>
    <Menu anchorEl={audioMenuAnchor} open={Boolean(audioMenuAnchor)} onClose={closeAudioMenu}>
      {audioTrackOptions.map((option) => (
        <MenuItem
          key={`audio-${option.index}`}
          selected={selectedAudioTrackIndex === option.index}
          onClick={() => onSelectAudioTrack(option.index)}
        >
          {option.label}
        </MenuItem>
      ))}
    </Menu>
    <Snackbar
      open={Boolean(copiedMessage)}
      autoHideDuration={3000}
      onClose={clearCopiedMessage}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
    >
      <Alert onClose={clearCopiedMessage} severity="success" variant="filled" sx={{ width: '100%' }}>
        {copiedMessage}
      </Alert>
    </Snackbar>
    <Snackbar
      open={Boolean(scannerError)}
      autoHideDuration={4000}
      onClose={clearScannerError}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
    >
      <Alert onClose={clearScannerError} severity="warning" variant="filled" sx={{ width: '100%' }}>
        {scannerError}
      </Alert>
    </Snackbar>
    <Snackbar
      open={Boolean(errorText)}
      autoHideDuration={4500}
      onClose={clearErrorText}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
    >
      <Alert onClose={clearErrorText} severity="error" variant="filled" sx={{ width: '100%' }}>
        {errorText}
      </Alert>
    </Snackbar>
    </>
  );
};
