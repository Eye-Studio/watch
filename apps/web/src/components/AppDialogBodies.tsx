import React, { useEffect } from 'react';
import {
  Box,
  Checkbox,
  FormControlLabel,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { type Controlled, type FormErrorDump } from 'avrora';
import { SCANNER_REGION_ID } from '../utils/watch';
import { WatchLoader } from './WatchLoader';

type FormProps<T extends Record<string, unknown>> = Controlled<T> & FormErrorDump;

const getFieldError = (errors: FormErrorDump['errors'], name: string) => errors?.find((item) => item.name === name)?.string;

export const CreateRoomDialogForm: React.FC<FormProps<{ persistent?: boolean; deleteCode?: string }>> = ({
  value,
  onChange,
}) => {
  const persistent = value.persistent ?? true;
  const deleteCode = typeof value.deleteCode === 'string' ? value.deleteCode : '';

  return (
    <Stack spacing={1.5}>
      <FormControlLabel
        control={(
          <Checkbox
            checked={persistent}
            onChange={(event) => onChange({ ...value, persistent: event.target.checked })}
          />
        )}
        label="Keep room alive when everyone leaves"
      />
      <TextField
        fullWidth
        size="small"
        label="Delete code"
        value={deleteCode}
        onChange={(event) => onChange({ ...value, deleteCode: event.target.value })}
        disabled={!persistent}
        helperText={persistent ? 'Anyone with this code can destroy the room.' : 'Classic temporary rooms are removed automatically.'}
      />
    </Stack>
  );
};

export const JoinRoomDialogForm: React.FC<FormProps<{ token?: string }>> = ({ value, onChange, errors }) => (
  <TextField
    autoFocus
    fullWidth
    size="small"
    label="Invite token"
    value={typeof value.token === 'string' ? value.token : ''}
    onChange={(event) => onChange({ ...value, token: event.target.value })}
    error={Boolean(getFieldError(errors, 'token'))}
    helperText={getFieldError(errors, 'token')}
  />
);

export const OpenUrlDialogForm: React.FC<FormProps<{ url?: string }>> = ({ value, onChange, errors }) => (
  <TextField
    autoFocus
    fullWidth
    size="small"
    label="Video URL (mp4/m3u/m3u8/mpd)"
    value={typeof value.url === 'string' ? value.url : ''}
    onChange={(event) => onChange({ ...value, url: event.target.value })}
    error={Boolean(getFieldError(errors, 'url'))}
    helperText={getFieldError(errors, 'url')}
  />
);

export const DestroyRoomDialogForm: React.FC<FormProps<{ deleteCode?: string }>> = ({ value, onChange, errors }) => (
  <TextField
    autoFocus
    fullWidth
    size="small"
    label="Delete code"
    value={typeof value.deleteCode === 'string' ? value.deleteCode : ''}
    onChange={(event) => onChange({ ...value, deleteCode: event.target.value })}
    error={Boolean(getFieldError(errors, 'deleteCode'))}
    helperText={getFieldError(errors, 'deleteCode') ?? 'Enter the delete code to destroy the room for everyone.'}
  />
);

export const ClaimUserDialogForm: React.FC<FormProps<{ waiterToken?: string }>> = ({ value, onChange, errors }) => (
  <TextField
    autoFocus
    fullWidth
    size="small"
    label="Waiter token"
    value={typeof value.waiterToken === 'string' ? value.waiterToken : ''}
    onChange={(event) => onChange({ ...value, waiterToken: event.target.value })}
    error={Boolean(getFieldError(errors, 'waiterToken'))}
    helperText={getFieldError(errors, 'waiterToken')}
  />
);

interface QrDialogBodyProps {
  title: string;
  imageSrc: string | null;
  hint: string;
  link: string | null;
  onCopy: (text: string | null) => void | Promise<void>;
}

export const QrDialogBody: React.FC<QrDialogBodyProps> = ({
  title,
  imageSrc,
  hint,
  link,
  onCopy,
}) => (
  <Stack spacing={2} alignItems="center">
    <Typography variant="body2" textAlign="center" sx={{ color: 'rgba(255,255,255,.72)' }}>
      {hint}
    </Typography>
    {imageSrc ? (
      <Box
        component="img"
        src={imageSrc}
        alt={title}
        sx={{
          width: 'min(40vh, 40vw)',
          height: 'min(40vh, 40vw)',
          maxWidth: '100%',
          borderRadius: 0.5,
          bgcolor: '#fff',
          p: 0.5,
        }}
      />
    ) : null}
    {link ? (
      <Typography
        component="button"
        type="button"
        onClick={() => void onCopy(link)}
        sx={{
          border: 0,
          background: 'transparent',
          color: '#8fc7ff',
          cursor: 'pointer',
          font: 'inherit',
          p: 0,
        }}
      >
        Copy link
      </Typography>
    ) : null}
  </Stack>
);

interface ScannerDialogBodyProps {
  mode: 'join' | 'claim';
  scannerLoading: boolean;
  scannerStatusText: string;
  scannerLastDecodedText: string | null;
  scannerRegionRef: React.RefObject<HTMLDivElement | null>;
  startScanner: (mode: 'join' | 'claim', onResolved?: () => void) => Promise<void>;
  stopScanner: () => void;
  onClose: () => void;
}

export const ScannerDialogBody: React.FC<ScannerDialogBodyProps> = ({
  mode,
  scannerLoading,
  scannerStatusText,
  scannerLastDecodedText,
  scannerRegionRef,
  startScanner,
  stopScanner,
  onClose
}) => {
  useEffect(() => {
    void startScanner(mode, onClose);
    return () => {
      stopScanner();
    };
  }, [mode, onClose, startScanner, stopScanner]);

  return (
    <Stack spacing={2}>
      <Typography variant="body2" sx={{ color: 'rgba(255,255,255,.72)' }}>
        Point the camera at a room or waiter QR code.
      </Typography>
      <Paper
        variant="outlined"
        sx={{
          p: 2,
          borderStyle: 'dashed',
          color: '#fff',
          borderColor: 'rgba(255,255,255,.18)',
          bgcolor: 'rgba(255,255,255,.06)',
        }}
      >
        <Stack spacing={1.5} alignItems="center">
          <Box
            ref={scannerRegionRef}
            id={SCANNER_REGION_ID}
            sx={{
              width: '100%',
              maxWidth: 320,
              minHeight: 260,
              borderRadius: 1,
              overflow: 'hidden',
              bgcolor: '#000',
            }}
          />
          {scannerLoading ? <WatchLoader label="Starting scanner..." logoSize={48} compact /> : null}
          <Typography variant="body2" textAlign="center">
            {scannerStatusText}
          </Typography>
          {scannerLastDecodedText ? (
            <Typography variant="caption" textAlign="center" sx={{ opacity: 0.72, wordBreak: 'break-all' }}>
              {scannerLastDecodedText}
            </Typography>
          ) : null}
        </Stack>
      </Paper>
    </Stack>
  );
};
