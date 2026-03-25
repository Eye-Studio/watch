import {
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useAppUiStore } from '../stores/useAppUiStore';
import { SCANNER_REGION_ID } from '../utils/watch';

interface AppDialogsProps {
  scannerDialogOpen: boolean;
  createRoomPersistent: boolean;
  createRoomDeleteCode: string;
  joinTokenInput: string;
  urlToPlay: string;
  destroyRoomDeleteCode: string;
  claimTokenInput: string;
  qrTitle: string;
  qrImageSrc: string | null;
  qrHint: string;
  qrLink: string | null;
  scannerMode: 'join' | 'claim';
  scannerLoading: boolean;
  scannerStatusText: string;
  scannerLastDecodedText: string | null;
  scannerRegionRef: React.RefObject<HTMLDivElement | null>;
  closeControlsFab: () => void;
  setScannerDialogOpen: (open: boolean) => void;
  setCreateRoomPersistent: (value: boolean) => void;
  setCreateRoomDeleteCode: (value: string) => void;
  setJoinTokenInput: (value: string) => void;
  setUrlToPlay: (value: string) => void;
  setDestroyRoomDeleteCode: (value: string) => void;
  setClaimTokenInput: (value: string) => void;
  handleCreateRoomFromDialog: () => void;
  handleJoinFromDialog: () => void;
  handleOpenUrlFromDialog: () => void;
  handleDestroyRoomFromDialog: () => void;
  handleClaimFromDialog: () => void;
  copyText: (text: string | null) => Promise<void>;
  stopScanner: () => void;
  startScanner: (mode: 'join' | 'claim') => Promise<void>;
}

export const AppDialogs: React.FC<AppDialogsProps> = ({
  scannerDialogOpen,
  createRoomPersistent,
  createRoomDeleteCode,
  joinTokenInput,
  urlToPlay,
  destroyRoomDeleteCode,
  claimTokenInput,
  qrTitle,
  qrImageSrc,
  qrHint,
  qrLink,
  scannerMode,
  scannerLoading,
  scannerStatusText,
  scannerLastDecodedText,
  scannerRegionRef,
  closeControlsFab,
  setScannerDialogOpen,
  setCreateRoomPersistent,
  setCreateRoomDeleteCode,
  setJoinTokenInput,
  setUrlToPlay,
  setDestroyRoomDeleteCode,
  setClaimTokenInput,
  handleCreateRoomFromDialog,
  handleJoinFromDialog,
  handleOpenUrlFromDialog,
  handleDestroyRoomFromDialog,
  handleClaimFromDialog,
  copyText,
  stopScanner,
  startScanner,
}) => {
  const {
    createRoomDialogOpen,
    joinDialogOpen,
    urlDialogOpen,
    destroyRoomDialogOpen,
    claimDialogOpen,
    qrDialogOpen,
    setCreateRoomDialogOpen,
    setJoinDialogOpen,
    setUrlDialogOpen,
    setDestroyRoomDialogOpen,
    setClaimDialogOpen,
    setQrDialogOpen,
  } = useAppUiStore();

  return (
    <>
    <Dialog
      open={createRoomDialogOpen}
      onClose={() => {
        setCreateRoomDialogOpen(false);
        closeControlsFab();
      }}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle>Create room</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5} sx={{ pt: 1 }}>
          <FormControlLabel
            control={(
              <Checkbox
                checked={createRoomPersistent}
                onChange={(event) => setCreateRoomPersistent(event.target.checked)}
              />
            )}
            label="Keep room alive when everyone leaves"
          />
          <TextField
            margin="dense"
            fullWidth
            size="small"
            label="Delete code"
            value={createRoomDeleteCode}
            onChange={(event) => setCreateRoomDeleteCode(event.target.value)}
            disabled={!createRoomPersistent}
            helperText={createRoomPersistent ? 'Anyone with this code can destroy the room.' : 'Classic temporary rooms are removed automatically.'}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button
          onClick={() => {
            setCreateRoomDialogOpen(false);
            closeControlsFab();
          }}
        >
          Cancel
        </Button>
        <Button variant="contained" onClick={handleCreateRoomFromDialog}>
          Create
        </Button>
      </DialogActions>
    </Dialog>

    <Dialog
      open={joinDialogOpen}
      onClose={() => {
        setJoinDialogOpen(false);
        closeControlsFab();
      }}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle>Join room</DialogTitle>
      <DialogContent>
        <TextField
          autoFocus
          margin="dense"
          fullWidth
          size="small"
          label="Invite token"
          value={joinTokenInput}
          onChange={(event) => setJoinTokenInput(event.target.value)}
        />
      </DialogContent>
      <DialogActions>
        <Button
          onClick={() => {
            setJoinDialogOpen(false);
            closeControlsFab();
          }}
        >
          Cancel
        </Button>
        <Button variant="contained" onClick={handleJoinFromDialog}>
          Join
        </Button>
      </DialogActions>
    </Dialog>

    <Dialog
      open={urlDialogOpen}
      onClose={() => {
        setUrlDialogOpen(false);
        closeControlsFab();
      }}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle>Open URL</DialogTitle>
      <DialogContent>
        <TextField
          autoFocus
          margin="dense"
          fullWidth
          size="small"
          label="Video URL (mp4/m3u/m3u8)"
          value={urlToPlay}
          onChange={(event) => setUrlToPlay(event.target.value)}
        />
      </DialogContent>
      <DialogActions>
        <Button
          onClick={() => {
            setUrlDialogOpen(false);
            closeControlsFab();
          }}
        >
          Cancel
        </Button>
        <Button variant="contained" onClick={handleOpenUrlFromDialog}>
          Open
        </Button>
      </DialogActions>
    </Dialog>

    <Dialog
      open={destroyRoomDialogOpen}
      onClose={() => {
        setDestroyRoomDialogOpen(false);
        closeControlsFab();
      }}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle>Destroy room</DialogTitle>
      <DialogContent>
        <TextField
          autoFocus
          margin="dense"
          fullWidth
          size="small"
          label="Delete code"
          value={destroyRoomDeleteCode}
          onChange={(event) => setDestroyRoomDeleteCode(event.target.value)}
          helperText="Enter the delete code to destroy the room for everyone."
        />
      </DialogContent>
      <DialogActions>
        <Button
          onClick={() => {
            setDestroyRoomDialogOpen(false);
            closeControlsFab();
          }}
        >
          Cancel
        </Button>
        <Button variant="contained" color="error" onClick={handleDestroyRoomFromDialog}>
          Destroy
        </Button>
      </DialogActions>
    </Dialog>

    <Dialog
      open={claimDialogOpen}
      onClose={() => {
        setClaimDialogOpen(false);
        closeControlsFab();
      }}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle>Claim user</DialogTitle>
      <DialogContent>
        <TextField
          autoFocus
          margin="dense"
          fullWidth
          size="small"
          label="Waiter token"
          value={claimTokenInput}
          onChange={(event) => setClaimTokenInput(event.target.value)}
        />
      </DialogContent>
      <DialogActions>
        <Button
          onClick={() => {
            setClaimDialogOpen(false);
            closeControlsFab();
          }}
        >
          Cancel
        </Button>
        <Button variant="contained" onClick={handleClaimFromDialog}>
          Claim
        </Button>
      </DialogActions>
    </Dialog>

    <Dialog
      open={qrDialogOpen}
      onClose={() => {
        setQrDialogOpen(false);
        closeControlsFab();
      }}
      fullWidth
      maxWidth="sm"
      PaperProps={{
        sx: {
          bgcolor: '#ffffff',
          color: '#111827',
          borderRadius: 1,
        },
      }}
    >
      <DialogTitle sx={{ textAlign: 'center', color: 'inherit' }}>{qrTitle}</DialogTitle>
      <DialogContent>
        <Stack spacing={1} alignItems="center">
          {qrImageSrc && (
            <Box
              component="img"
              src={qrImageSrc}
              alt="QR code"
              sx={{
                width: { xs: 280, md: 420 },
                height: 'auto',
                borderRadius: 0.5,
                bgcolor: '#fff',
                p: 0.5,
              }}
            />
          )}
          <Typography variant="body2" textAlign="center" sx={{ color: 'rgba(17, 24, 39, 0.72)' }}>
            {qrHint}
          </Typography>
          <Button
            variant="outlined"
            onClick={() => void copyText(qrLink)}
            sx={{ color: '#111827', borderColor: 'rgba(17, 24, 39, 0.2)' }}
          >
            Copy link
          </Button>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button
          onClick={() => {
            setQrDialogOpen(false);
            closeControlsFab();
          }}
          sx={{ color: '#111827' }}
        >
          Close
        </Button>
      </DialogActions>
    </Dialog>

    <Dialog
      open={scannerDialogOpen}
      onClose={() => {
        stopScanner();
        setScannerDialogOpen(false);
        closeControlsFab();
      }}
      TransitionProps={{
        onEntered: () => {
          void startScanner(scannerMode);
        },
      }}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle>
        {scannerMode === 'claim' ? 'Scan waiter QR' : 'Scan invite QR'}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }} alignItems="center">
          <Box
            id={SCANNER_REGION_ID}
            ref={scannerRegionRef}
            sx={{
              width: '100%',
              maxWidth: 420,
              minHeight: 320,
              borderRadius: 2,
              overflow: 'hidden',
              bgcolor: '#000',
              '& video': {
                width: '100% !important',
                height: 'auto !important',
                display: 'block',
                borderRadius: 2,
              },
              '& canvas': {
                display: 'none !important',
              },
              '& img': {
                display: 'none !important',
              },
            }}
          />
          {scannerLoading && (
            <Stack direction="row" spacing={1} alignItems="center">
              <CircularProgress size={16} />
              <Typography variant="caption" color="text.secondary">
                Starting scanner...
              </Typography>
            </Stack>
          )}
          <Stack
            spacing={1}
            sx={{
              width: '100%',
              maxWidth: 420,
              px: 0.5,
            }}
          >
            <Typography variant="overline" color="text.secondary">
              Scanner status
            </Typography>
            <Typography variant="body2">
              {scannerStatusText}
            </Typography>
            <Typography variant="overline" color="text.secondary">
              Last decoded text
            </Typography>
            <Paper
              variant="outlined"
              sx={{
                p: 1.25,
                bgcolor: 'rgba(255,255,255,0.04)',
                borderColor: 'rgba(255,255,255,0.12)',
                overflowWrap: 'anywhere',
              }}
            >
              <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                {scannerLastDecodedText ?? 'Nothing decoded yet.'}
              </Typography>
            </Paper>
          </Stack>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button
          onClick={() => {
            stopScanner();
            setScannerDialogOpen(false);
            closeControlsFab();
          }}
        >
          Close
        </Button>
      </DialogActions>
    </Dialog>
    </>
  );
};
