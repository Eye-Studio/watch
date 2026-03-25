import React from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack } from '@mui/material';
import { DialogProvider, DialogType } from 'avrora';

export const AppDialogProvider: React.FC<React.PropsWithChildren> = ({ children }) => (
  <DialogProvider
    Render={({ open, onClose, loading, title, text, form, submitEnabled, type }) => {
      const isSubmitFlow = type === DialogType.Form || type === DialogType.Confirm;
      return (
        <Dialog disablePortal open={open} onClose={loading ? undefined : onClose} fullWidth maxWidth="sm">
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
  </DialogProvider>
);
