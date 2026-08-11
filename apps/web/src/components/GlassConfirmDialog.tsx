import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';

export type ConfirmationRequest = {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void | Promise<void>;
};

export const GlassConfirmDialog = ({ request, onClose }: { request: ConfirmationRequest | null; onClose: () => void }) => (
  <Dialog
    open={Boolean(request)}
    onClose={onClose}
    fullWidth
    maxWidth="xs"
    PaperProps={{ sx: { borderRadius: '18px', color: '#fff', bgcolor: 'rgba(13,17,24,.76)', backgroundImage: 'radial-gradient(120% 120% at 0% 0%, rgba(255,255,255,.12), rgba(10,13,19,.86))', border: '1px solid rgba(255,255,255,.14)', boxShadow: '0 28px 90px rgba(0,0,0,.56)', backdropFilter: 'blur(24px)', WebkitBackdropFilter: 'blur(24px)' } }}
    slotProps={{ backdrop: { sx: { bgcolor: 'rgba(3,5,10,.5)', backdropFilter: 'blur(9px)', WebkitBackdropFilter: 'blur(9px)' } } }}
  >
    <DialogTitle fontWeight={850}>{request?.title}</DialogTitle>
    <DialogContent><Typography color="rgba(255,255,255,.68)">{request?.message}</Typography></DialogContent>
    <DialogActions sx={{ px: 3, pb: 2.5, gap: 1 }}>
      <Button onClick={onClose} sx={{ color: 'rgba(255,255,255,.68)' }}>Отмена</Button>
      <Button color="error" variant="contained" onClick={() => { const action = request?.onConfirm; onClose(); if (action) void action(); }}>{request?.confirmLabel}</Button>
    </DialogActions>
  </Dialog>
);
