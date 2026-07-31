import React from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack } from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import { DialogProvider, DialogType } from 'avrora';
import { lightTheme } from '../theme/watchTheme';

export const AppDialogProvider: React.FC<React.PropsWithChildren> = ({ children }) => (
  <ThemeProvider theme={lightTheme}><DialogProvider
    Render={({ open, onClose, loading, title, text, form, submitEnabled, type }) => {
      const isSubmitFlow = type === DialogType.Form || type === DialogType.Confirm;
      return (
        <Dialog disablePortal open={open} onClose={loading ? undefined : onClose} fullWidth maxWidth="sm" PaperProps={{ sx: { color: '#fff', bgcolor: 'rgba(13,17,24,.7)', backgroundImage: 'radial-gradient(120% 120% at 0% 0%, rgba(255,255,255,.12), rgba(10,13,19,.82))', border: '1px solid rgba(255,255,255,.14)', borderRadius: '18px', boxShadow: '0 28px 90px rgba(0,0,0,.56)', backdropFilter: 'blur(24px)', WebkitBackdropFilter: 'blur(24px)' } }} slotProps={{ backdrop: { sx: { bgcolor: 'rgba(3,5,10,.46)', backdropFilter: 'blur(9px)', WebkitBackdropFilter: 'blur(9px)' } } }}>
          {title ? <DialogTitle>{title}</DialogTitle> : null}
          <DialogContent>
            <Stack spacing={2} sx={{ pt: 1 }}>
              {text}
              {form}
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button type="button" onClick={onClose} disabled={loading}>
              {isSubmitFlow ? 'Cancel' : 'Close'}
            </Button>
            {isSubmitFlow ? (
              <Button type="submit" variant="contained" disabled={!submitEnabled}>
                {loading ? 'Loading...' : 'Confirm'}
              </Button>
            ) : null}
          </DialogActions>
        </Dialog>
      );
    }}
  >
    {children}
  </DialogProvider></ThemeProvider>
);
