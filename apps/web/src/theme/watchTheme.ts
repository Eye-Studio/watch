import { createTheme } from '@mui/material/styles';

export const lightTheme = createTheme({
  zIndex: {
    modal: 1400,
  },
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
    MuiIconButton: {
      styleOverrides: {
        root: {
          transition: 'color 180ms ease, filter 180ms ease, opacity 180ms ease, background-color 180ms ease',
          '&:not(.Mui-disabled):hover': {
            color: '#fff',
            filter: 'drop-shadow(0 0 7px rgba(255,255,255,.58))',
          },
        },
      },
    },
    MuiButton: {
      styleOverrides: {
        root: {
          minHeight: 38,
          paddingInline: 18,
          borderRadius: 12,
          textTransform: 'none',
          fontWeight: 750,
          letterSpacing: 0,
        },
        text: {
          color: 'rgba(255,255,255,.72)',
          '&:hover': { color: '#fff', backgroundColor: 'rgba(255,255,255,.08)' },
        },
        contained: {
          color: '#fff',
          backgroundColor: 'rgba(255,255,255,.13)',
          backgroundImage: 'linear-gradient(135deg, rgba(255,255,255,.18), rgba(255,255,255,.08))',
          border: '1px solid rgba(255,255,255,.16)',
          boxShadow: '0 8px 24px rgba(0,0,0,.2)',
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          '&:hover': {
            backgroundColor: 'rgba(255,255,255,.2)',
            backgroundImage: 'linear-gradient(135deg, rgba(255,255,255,.24), rgba(255,255,255,.11))',
            boxShadow: '0 10px 28px rgba(0,0,0,.28)',
          },
        },
      },
    },
    MuiDialogTitle: {
      styleOverrides: {
        root: {
          color: '#fff',
          fontWeight: 750,
          padding: '20px 20px 12px',
          '@media (min-width:600px)': { padding: '26px 28px 14px' },
        },
      },
    },
    MuiDialogContent: {
      styleOverrides: {
        root: {
          color: 'rgba(255,255,255,.78)',
          paddingLeft: 20,
          paddingRight: 20,
          '@media (min-width:600px)': { paddingLeft: 28, paddingRight: 28 },
        },
      },
    },
    MuiDialogActions: {
      styleOverrides: {
        root: {
          padding: '14px 20px 20px',
          gap: 10,
          '@media (min-width:600px)': {
            padding: '18px 28px 26px',
          },
        },
      },
    },
    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          color: '#fff',
          backgroundColor: 'rgba(255,255,255,.055)',
          borderRadius: 12,
          '& .MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(255,255,255,.16)' },
          '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(255,255,255,.3)' },
          '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(255,255,255,.64)', borderWidth: 1 },
        },
        input: { color: '#fff' },
      },
    },
    MuiInputLabel: {
      styleOverrides: {
        root: {
          color: 'rgba(255,255,255,.56)',
          '&.Mui-focused': { color: 'rgba(255,255,255,.9)' },
        },
      },
    },
    MuiFormHelperText: {
      styleOverrides: { root: { color: 'rgba(255,255,255,.48)' } },
    },
    MuiFormControlLabel: {
      styleOverrides: { label: { color: 'rgba(255,255,255,.78)' } },
    },
    MuiCheckbox: {
      styleOverrides: { root: { color: 'rgba(255,255,255,.42)', '&.Mui-checked': { color: '#fff' } } },
    },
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
