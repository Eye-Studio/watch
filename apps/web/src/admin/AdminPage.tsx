import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import { SvgLogo } from '../components/SvgLogo';
import { lightTheme } from '../theme/watchTheme';
import type { AdminRoomRecord } from '../types/watch';
import { appBackdropGradient } from '../utils/watch';
import { useState } from 'react';
import { GlassConfirmDialog, type ConfirmationRequest } from '../components/GlassConfirmDialog';

const describeAdminRoomState = (room: AdminRoomRecord) => {
  if (room.sourceType === 'none') return 'Empty';
  if (room.sourceType === 'url') {
    return room.playbackPaused ? 'URL paused' : 'URL playing';
  }
  return room.playbackPaused ? 'Stream paused' : 'Streaming';
};

interface AdminPageProps {
  rooms: AdminRoomRecord[];
  loading: boolean;
  error: string | null;
  authDialogOpen: boolean;
  authHeader: string | null;
  login: string;
  password: string;
  onLoginChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onRefresh: () => void;
  onKillRoom: (roomId: string) => void;
  onLogin: () => void;
}

export const AdminPage: React.FC<AdminPageProps> = ({
  rooms,
  loading,
  error,
  authDialogOpen,
  authHeader,
  login,
  password,
  onLoginChange,
  onPasswordChange,
  onRefresh,
  onKillRoom,
  onLogin,
}) => {
  const [confirmation, setConfirmation] = useState<ConfirmationRequest | null>(null);
  return (
  <ThemeProvider theme={lightTheme}>
    <Box sx={{ minHeight: '100vh', background: appBackdropGradient, px: { xs: 2, md: 4 }, py: { xs: 3, md: 5 } }}>
      <Stack spacing={3}>
        <Stack direction="row" spacing={1.5} alignItems="center">
          <SvgLogo invert size={52} />
          <Box>
            <Typography variant="h4" fontWeight={800} sx={{ color: '#fff' }}>
              Watch Admin
            </Typography>
            <Typography variant="body2" sx={{ color: 'rgba(255,255,255,0.64)' }}>
              Rooms overview and force close
            </Typography>
          </Box>
        </Stack>
        <Paper
          sx={{
            bgcolor: 'rgba(10, 14, 20, 0.8)',
            color: '#f3f6fb',
            borderRadius: 2,
            overflow: 'hidden',
            border: '1px solid rgba(255,255,255,0.08)',
            backdropFilter: 'blur(18px)',
            WebkitBackdropFilter: 'blur(18px)',
            boxShadow: '0 30px 70px rgba(0,0,0,0.38)',
          }}
        >
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ p: 2 }}>
            <Typography variant="h6" fontWeight={700} sx={{ color: '#f8fbff' }}>
              Rooms
            </Typography>
            <Button
              variant="outlined"
              disabled={loading || !authHeader}
              onClick={onRefresh}
              sx={{
                color: '#cfe6ff',
                borderColor: 'rgba(135, 193, 255, 0.34)',
                bgcolor: 'rgba(89, 153, 219, 0.14)',
                '&:hover': {
                  borderColor: 'rgba(135, 193, 255, 0.48)',
                  bgcolor: 'rgba(89, 153, 219, 0.2)',
                },
              }}
            >
              Refresh
            </Button>
          </Stack>
          {error && (
            <Alert severity="error" sx={{ mx: 2, mb: 2, bgcolor: 'rgba(255,255,255,0.96)' }}>
              {error}
            </Alert>
          )}
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell sx={{ color: 'rgba(232, 240, 250, 0.72)', borderColor: 'rgba(255,255,255,0.08)' }}>Room link</TableCell>
                  <TableCell sx={{ color: 'rgba(232, 240, 250, 0.72)', borderColor: 'rgba(255,255,255,0.08)' }}>State</TableCell>
                  <TableCell sx={{ color: 'rgba(232, 240, 250, 0.72)', borderColor: 'rgba(255,255,255,0.08)' }}>Type</TableCell>
                  <TableCell sx={{ color: 'rgba(232, 240, 250, 0.72)', borderColor: 'rgba(255,255,255,0.08)' }}>Video URL</TableCell>
                  <TableCell align="right" sx={{ color: 'rgba(232, 240, 250, 0.72)', borderColor: 'rgba(255,255,255,0.08)' }}>Online</TableCell>
                  <TableCell align="right" sx={{ color: 'rgba(232, 240, 250, 0.72)', borderColor: 'rgba(255,255,255,0.08)' }}>Stored members</TableCell>
                  <TableCell align="right" sx={{ color: 'rgba(232, 240, 250, 0.72)', borderColor: 'rgba(255,255,255,0.08)' }}>Kill</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rooms.map((room) => (
                  <TableRow
                    key={room.roomId}
                    hover
                    sx={{
                      '&:hover': {
                        bgcolor: 'rgba(255,255,255,0.04)',
                      },
                    }}
                  >
                    <TableCell sx={{ maxWidth: 280, color: '#f3f6fb', borderColor: 'rgba(255,255,255,0.06)' }}>
                      {room.inviteLink ? (
                        <Tooltip
                          arrow
                          placement="right"
                          slotProps={{
                            tooltip: {
                              sx: {
                                bgcolor: 'rgba(10, 14, 20, 0.96)',
                                border: '1px solid rgba(255,255,255,0.08)',
                                boxShadow: '0 18px 42px rgba(0,0,0,0.34)',
                                p: 1.25,
                                maxWidth: 'none',
                              },
                            },
                            arrow: {
                              sx: {
                                color: 'rgba(10, 14, 20, 0.96)',
                              },
                            },
                          }}
                          title={(
                            <Stack spacing={1} alignItems="center">
                              <Box
                                component="img"
                                src={`/api/qr?url=${encodeURIComponent(room.inviteLink)}&size=220`}
                                alt="Room QR"
                                sx={{
                                  width: 180,
                                  height: 180,
                                  display: 'block',
                                  borderRadius: 1,
                                  bgcolor: '#fff',
                                  p: 0.75,
                                }}
                              />
                              <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.72)' }}>
                                Scan to join this room
                              </Typography>
                            </Stack>
                          )}
                        >
                          <Box
                            component="a"
                            href={room.inviteLink}
                            target="_blank"
                            rel="noreferrer"
                            sx={{
                              display: 'inline-block',
                              color: '#9fd0ff',
                              textDecoration: 'none',
                              wordBreak: 'break-all',
                              '&:hover': {
                                color: '#c7e6ff',
                                textDecoration: 'underline',
                              },
                            }}
                          >
                            {room.inviteLink}
                          </Box>
                        </Tooltip>
                      ) : room.roomId}
                    </TableCell>
                    <TableCell sx={{ color: '#f3f6fb', borderColor: 'rgba(255,255,255,0.06)' }}>{describeAdminRoomState(room)}</TableCell>
                    <TableCell sx={{ color: '#f3f6fb', borderColor: 'rgba(255,255,255,0.06)' }}>{room.persistent ? 'Persistent' : 'Classic'}</TableCell>
                    <TableCell sx={{ maxWidth: 320, wordBreak: 'break-all', color: 'rgba(243,246,251,0.82)', borderColor: 'rgba(255,255,255,0.06)' }}>{room.mediaUrl ?? '—'}</TableCell>
                    <TableCell align="right" sx={{ color: '#f3f6fb', borderColor: 'rgba(255,255,255,0.06)' }}>{room.onlineMembers}</TableCell>
                    <TableCell align="right" sx={{ color: '#f3f6fb', borderColor: 'rgba(255,255,255,0.06)' }}>{room.storedMembers}</TableCell>
                    <TableCell align="right" sx={{ borderColor: 'rgba(255,255,255,0.06)' }}>
                      <Button
                        size="small"
                        color="error"
                        variant="contained"
                        disabled={loading}
                        onClick={() => setConfirmation({ title: 'Закрыть комнату?', message: `Комната ${room.roomId} будет принудительно закрыта для всех участников.`, confirmLabel: 'Закрыть', onConfirm: () => onKillRoom(room.roomId) })}
                      >
                        Kill
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {!rooms.length && !loading && (
                  <TableRow>
                    <TableCell colSpan={7} align="center" sx={{ color: 'rgba(243,246,251,0.72)', borderColor: 'rgba(255,255,255,0.06)' }}>
                      No rooms
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </Paper>
      </Stack>
      <Dialog open={authDialogOpen} fullWidth maxWidth="xs">
        <DialogTitle>Admin login</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5} sx={{ pt: 1 }}>
            <TextField autoFocus label="Login" value={login} onChange={(event) => onLoginChange(event.target.value)} size="small" />
            <TextField label="Password" type="password" value={password} onChange={(event) => onPasswordChange(event.target.value)} size="small" />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button variant="contained" onClick={onLogin}>
            Sign in
          </Button>
        </DialogActions>
      </Dialog>
      <GlassConfirmDialog request={confirmation} onClose={() => setConfirmation(null)}/>
    </Box>
  </ThemeProvider>
  );
};
