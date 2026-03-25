import {
  Box,
  Fab,
  SpeedDial,
  SpeedDialAction,
  SpeedDialIcon,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import QrCode2Icon from '@mui/icons-material/QrCode2';
import StopCircleIcon from '@mui/icons-material/StopCircle';
import VideocamIcon from '@mui/icons-material/Videocam';
import type { ReactNode } from 'react';

interface QrSideFabProps {
  visible: boolean;
  desktopHoverEnabled?: boolean;
  qrTitle: string;
  qrImageSrc: string | null;
  qrHint: string;
  onClick: () => void;
  margin?: boolean;
}

export const QrSideFab: React.FC<QrSideFabProps> = ({
  visible,
  desktopHoverEnabled,
  qrTitle,
  qrImageSrc,
  qrHint,
  onClick,
  margin,
}) => {
  if (!qrImageSrc) return null;

  return (
    <Tooltip
      arrow
      placement="top-start"
      componentsProps={{
        tooltip: {
          sx: {
            bgcolor: '#ffffff',
            color: '#111827',
            boxShadow: '0 20px 48px rgba(0,0,0,0.28)',
            borderRadius: 1,
          },
        },
        arrow: {
          sx: {
            color: '#ffffff',
          },
        },
      }}
      title={
        <Stack
          spacing={1}
          sx={{
            p: 0.25,
            maxWidth: 280,
            color: '#111827',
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
            }}
          />
          <Typography variant="caption" textAlign="center" sx={{ color: 'rgba(17, 24, 39, 0.78)' }}>
            {qrHint}
          </Typography>
        </Stack>
      }
    >
      <Fab
        color="primary"
        onClick={onClick}
        onPointerDown={(event) => event.stopPropagation()}
        sx={{
          position: 'fixed',
          left: margin ? -74 : 16,
          bottom: margin ? 2 : 16,
          zIndex: 1306,
          transform: visible ? 'translateX(0)' : 'translateX(-155%)',
          transition: 'transform 220ms ease',
          ...(desktopHoverEnabled
            ? {
                '.desktop-hover-shell:hover &': {
                  transform: 'translateX(0)',
                },
              }
            : null),
        }}
      >
        <QrCode2Icon />
      </Fab>
    </Tooltip>
  );
};

interface SpeedDialActionItem {
  key: string;
  icon: ReactNode;
  title: string;
}

interface ControlsSpeedDialProps {
  visible: boolean;
  open: boolean;
  desktopHoverEnabled?: boolean;
  margin?: boolean;
  onOpenChange: (open: boolean) => void;
  actions: SpeedDialActionItem[];
  onAction: (key: string) => void;
}

export const ControlsSpeedDial: React.FC<ControlsSpeedDialProps> = ({
  visible,
  open,
  desktopHoverEnabled,
  margin,
  onOpenChange,
  actions,
  onAction,
}) => (
  <Box
    sx={{
      position: 'fixed',
      right: margin ? -74 : 16,
      bottom: margin ? 2 : 16,
      zIndex: 1306,
      transform: visible ? 'translateX(0)' : 'translateX(155%)',
      transition: 'transform 220ms ease',
      ...(desktopHoverEnabled
        ? {
            '.desktop-hover-shell:hover &': {
              transform: 'translateX(0)',
            },
          }
        : null),
    }}
    onPointerDown={(event) => event.stopPropagation()}
  >
    <SpeedDial
      ariaLabel="Controls"
      sx={{ zIndex: 1305 }}
      icon={<SpeedDialIcon icon={<VideocamIcon />} openIcon={<StopCircleIcon />} />}
      direction="up"
      open={open}
      onOpen={(_event, reason) => {
        if (reason === 'toggle') {
          onOpenChange(true);
        }
      }}
      onClose={(_event, reason) => {
        if (reason === 'toggle' || reason === 'escapeKeyDown') {
          onOpenChange(false);
        }
      }}
      FabProps={{
        color: 'secondary',
        onClick: () => onOpenChange(!open),
      }}
    >
      {actions.map((action) => (
        <SpeedDialAction
          key={action.key}
          icon={action.icon}
          tooltipTitle={action.title}
          onClick={() => onAction(action.key)}
        />
      ))}
    </SpeedDial>
  </Box>
);
