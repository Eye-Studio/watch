import { createTheme } from '@mui/material/styles';

export const lightTheme = createTheme({
  palette: {
    mode: 'dark',
    background: {
      default: '#000000',
      paper: '#0a0a0a',
    },
  },
  shape: {
    borderRadius: 14,
  },
  components: {
    MuiDialog: {
      defaultProps: {
        slotProps: {
          backdrop: { sx: { bgcolor: 'rgba(3,5,10,.46)', backdropFilter: 'blur(9px)', WebkitBackdropFilter: 'blur(9px)' } },
        },
      },
      styleOverrides: {
        paper: {
          color: '#fff',
          backgroundColor: 'rgba(13,17,24,.7)',
          backgroundImage: 'radial-gradient(120% 120% at 0% 0%, rgba(255,255,255,.12), rgba(10,13,19,.82))',
          border: '1px solid rgba(255,255,255,.14)',
          borderRadius: 18,
          boxShadow: '0 28px 90px rgba(0,0,0,.56)',
          backdropFilter: 'blur(24px)',
          WebkitBackdropFilter: 'blur(24px)',
        },
      },
    },
    MuiPopover: {
      styleOverrides: {
        paper: {
          color: '#fff',
          backgroundColor: 'rgba(13,17,24,.72)',
          backgroundImage: 'none',
          border: '1px solid rgba(255,255,255,.12)',
          boxShadow: '0 18px 55px rgba(0,0,0,.45)',
          backdropFilter: 'blur(20px)',
          WebkitBackdropFilter: 'blur(20px)',
        },
      },
    },
  },
});
