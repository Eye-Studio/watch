import { useCallback, useMemo } from 'react';
import { DialogType, ErrorType, type DialogContextProps } from 'avrora';
import AddLinkIcon from '@mui/icons-material/AddLink';
import ExitToAppIcon from '@mui/icons-material/ExitToApp';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import GroupAddIcon from '@mui/icons-material/GroupAdd';
import LinkIcon from '@mui/icons-material/Link';
import QrCodeScannerIcon from '@mui/icons-material/QrCodeScanner';
import ShareIcon from '@mui/icons-material/Share';
import StopCircleIcon from '@mui/icons-material/StopCircle';
import VideocamIcon from '@mui/icons-material/Videocam';
import {
  ClaimUserDialogForm,
  CreateRoomDialogForm,
  DestroyRoomDialogForm,
  JoinRoomDialogForm,
  OpenUrlDialogForm,
  QrDialogBody,
  ScannerDialogBody,
} from '../components/AppDialogBodies';
import type { SourceType } from '../types/watch';

export interface SpeedDialActionItem {
  key: string;
  icon: React.ReactNode;
  title: string;
}

interface UseRoomActionsOptions {
  dialogPush: DialogContextProps['push'];
  roomId: string | null;
  roomPersistent: boolean;
  showPlayer: boolean;
  isMobileClient: boolean;
  scannerActive: boolean;
  roomInviteLink: string | null;
  inviteLinkFromUrl: string | null;
  closeControlsFab: () => void;
  getInviteTokenFromUrl: () => string;
  setCopiedMessage: (value: string | null) => void;
  setErrorText: (value: string | null) => void;
  setStatus: (value: string) => void;
  joinByInviteToken: (token: string) => void;
  createRoomForSource: (
    nextSourceType: SourceType,
    mediaUrl?: string,
    durationMs?: number,
    options?: { persistent?: boolean; deleteCode?: string },
  ) => void;
  handlePlayUrl: (url: string) => void;
  handleExitRoom: () => void;
  startCamera: () => Promise<void>;
  openLocalFilePicker: () => void;
  scannerLoading: boolean;
  scannerStatusText: string;
  scannerLastDecodedText: string | null;
  scannerRegionRef: React.RefObject<HTMLDivElement | null>;
  startScanner: (mode: 'join' | 'claim', onResolved?: () => void) => Promise<void>;
  stopScanner: () => void;
  qrTitle: string;
  qrImageSrc: string | null;
  qrHint: string;
  qrLink: string | null;
  socketEmitCloseRoom: (roomId: string, deleteCode?: string) => void;
  socketEmitClaimWaiter: (waiterToken: string, roomId: string) => void;
}

export const useRoomActions = ({
  dialogPush,
  roomId,
  roomPersistent,
  showPlayer,
  isMobileClient,
  scannerActive,
  roomInviteLink,
  inviteLinkFromUrl,
  closeControlsFab,
  getInviteTokenFromUrl,
  setCopiedMessage,
  setErrorText,
  setStatus,
  joinByInviteToken,
  createRoomForSource,
  handlePlayUrl,
  handleExitRoom,
  startCamera,
  openLocalFilePicker,
  scannerLoading,
  scannerStatusText,
  scannerLastDecodedText,
  scannerRegionRef,
  startScanner,
  stopScanner,
  qrTitle,
  qrImageSrc,
  qrHint,
  qrLink,
  socketEmitCloseRoom,
  socketEmitClaimWaiter,
}: UseRoomActionsOptions) => {
  const copyText = useCallback(async (text: string | null) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMessage(`ссылка ${text} скопирована`);
    } catch {
      setErrorText('Cannot copy link');
    }
  }, [setCopiedMessage, setErrorText]);

  const shareRoomLink = useCallback(async () => {
    const shareUrl = roomInviteLink ?? inviteLinkFromUrl;
    if (!shareUrl) return;

    try {
      if (navigator.share) {
        await navigator.share({
          title: 'Watch room',
          text: 'Join my room',
          url: shareUrl,
        });
        return;
      }
    } catch (error) {
      if (
        error instanceof DOMException &&
        (error.name === 'AbortError' || error.name === 'NotAllowedError')
      ) {
        return;
      }
    }

    await copyText(shareUrl);
  }, [copyText, inviteLinkFromUrl, roomInviteLink]);

  const handleCreateRoomAction = useCallback(() => {
    closeControlsFab();
    dialogPush({
      type: DialogType.Form,
      title: 'Create room',
      initialData: { persistent: true, deleteCode: '' },
      form: CreateRoomDialogForm,
      handler: async (data) => {
        createRoomForSource('none', undefined, undefined, {
          persistent: Boolean(data.persistent ?? true),
          deleteCode: data.persistent ? String(data.deleteCode ?? '').trim() || undefined : undefined,
        });
      },
    });
  }, [closeControlsFab, createRoomForSource, dialogPush]);

  const handleJoinRoomAction = useCallback(() => {
    closeControlsFab();
    dialogPush({
      type: DialogType.Form,
      title: 'Join room',
      initialData: { token: getInviteTokenFromUrl() || '' },
      form: JoinRoomDialogForm,
      errors: [{
        name: 'token',
        type: ErrorType.Data,
        condition: (data) => !String(data.token ?? '').trim(),
        string: 'Invite token is required',
      }],
      handler: async (data) => {
        joinByInviteToken(String(data.token ?? '').trim());
      },
    });
  }, [closeControlsFab, dialogPush, getInviteTokenFromUrl, joinByInviteToken]);

  const handleOpenUrlAction = useCallback(() => {
    closeControlsFab();
    dialogPush({
      type: DialogType.Form,
      title: 'Open URL',
      initialData: { url: '' },
      form: OpenUrlDialogForm,
      errors: [{
        name: 'url',
        type: ErrorType.Data,
        condition: (data) => !String(data.url ?? '').trim(),
        string: 'Video URL is required',
      }],
      handler: async (data) => {
        const nextUrl = String(data.url ?? '').trim();
        if (!nextUrl) return;
        handlePlayUrl(nextUrl);
      },
    });
  }, [closeControlsFab, dialogPush, handlePlayUrl]);

  const handleStartCameraAction = useCallback(() => {
    closeControlsFab();
    void startCamera();
  }, [closeControlsFab, startCamera]);

  const handleOpenFileAction = useCallback(() => {
    closeControlsFab();
    openLocalFilePicker();
  }, [closeControlsFab, openLocalFilePicker]);

  const handleShareRoomAction = useCallback(() => {
    closeControlsFab();
    void shareRoomLink();
  }, [closeControlsFab, shareRoomLink]);

  const handleClaimUserAction = useCallback(() => {
    if (!roomId) return;
    closeControlsFab();
    dialogPush({
      type: DialogType.Form,
      title: 'Claim user',
      initialData: { waiterToken: '' },
      form: ClaimUserDialogForm,
      errors: [{
        name: 'waiterToken',
        type: ErrorType.Data,
        condition: (data) => !String(data.waiterToken ?? '').trim(),
        string: 'Waiter token is required',
      }],
      handler: async (data) => {
        socketEmitClaimWaiter(String(data.waiterToken ?? '').trim(), roomId);
        setStatus('Claiming waiter...');
      },
    });
  }, [closeControlsFab, dialogPush, roomId, setStatus, socketEmitClaimWaiter]);

  const handleJoinQrAction = useCallback(() => {
    closeControlsFab();
    dialogPush({
      type: DialogType.Alert,
      title: 'Join by QR',
      text: ({ onClose }) => (
        <ScannerDialogBody
          mode="join"
          scannerLoading={scannerLoading}
          scannerStatusText={scannerStatusText}
          scannerLastDecodedText={scannerLastDecodedText}
          scannerRegionRef={scannerRegionRef}
          startScanner={startScanner}
          stopScanner={stopScanner}
          onClose={onClose}
        />
      ),
    });
  }, [closeControlsFab, dialogPush, scannerLastDecodedText, scannerLoading, scannerRegionRef, scannerStatusText, startScanner, stopScanner]);

  const handleClaimQrAction = useCallback(() => {
    closeControlsFab();
    dialogPush({
      type: DialogType.Alert,
      title: 'Add by QR',
      text: ({ onClose }) => (
        <ScannerDialogBody
          mode="claim"
          scannerLoading={scannerLoading}
          scannerStatusText={scannerStatusText}
          scannerLastDecodedText={scannerLastDecodedText}
          scannerRegionRef={scannerRegionRef}
          startScanner={startScanner}
          stopScanner={stopScanner}
          onClose={onClose}
        />
      ),
    });
  }, [closeControlsFab, dialogPush, scannerLastDecodedText, scannerLoading, scannerRegionRef, scannerStatusText, startScanner, stopScanner]);

  const handleStopScannerAction = useCallback(() => {
    closeControlsFab();
    stopScanner();
  }, [closeControlsFab, stopScanner]);

  const handleDestroyRoomAction = useCallback(() => {
    if (!roomId) return;
    closeControlsFab();
    if (roomPersistent) {
      dialogPush({
        type: DialogType.Form,
        title: 'Destroy room',
        initialData: { deleteCode: '' },
        form: DestroyRoomDialogForm,
        handler: async (data) => {
          socketEmitCloseRoom(roomId, String(data.deleteCode ?? '').trim() || undefined);
          setStatus('Destroying room...');
        },
      });
      return;
    }
    socketEmitCloseRoom(roomId);
    setStatus('Closing room...');
  }, [closeControlsFab, dialogPush, roomId, roomPersistent, setStatus, socketEmitCloseRoom]);

  const handleExitRoomAction = useCallback(() => {
    closeControlsFab();
    handleExitRoom();
  }, [closeControlsFab, handleExitRoom]);

  const handleShowQrDialog = useCallback(() => {
    dialogPush({
      type: DialogType.Alert,
      title: qrTitle,
      text: (
        <QrDialogBody
          title={qrTitle}
          imageSrc={qrImageSrc}
          hint={qrHint}
          link={qrLink}
          onCopy={copyText}
        />
      ),
    });
  }, [copyText, dialogPush, qrHint, qrImageSrc, qrLink, qrTitle]);

  const speedDialActions = useMemo(() => {
    const actions: SpeedDialActionItem[] = [];

    if (!roomId) {
      actions.push(
        { key: 'create-room', icon: <AddLinkIcon />, title: 'Create room' },
        { key: 'join-room', icon: <GroupAddIcon />, title: 'Join room' },
      );
    }

    if ((!showPlayer && !roomId) || roomPersistent) {
      actions.push(
        { key: 'open-url', icon: <LinkIcon />, title: 'Open URL' },
        { key: 'start-camera', icon: <VideocamIcon />, title: 'Start camera stream' },
        { key: 'open-file', icon: <FolderOpenIcon />, title: 'Open local file' },
      );
    }

    if (roomId) {
      actions.push(
        { key: 'share-room', icon: <ShareIcon />, title: 'Share room' },
        { key: 'claim-user', icon: <AddLinkIcon />, title: 'Claim user' },
      );
    }

    if (isMobileClient && !scannerActive && !roomId) {
      actions.push({ key: 'join-qr', icon: <QrCodeScannerIcon />, title: 'Join by QR' });
    }

    if (isMobileClient && !scannerActive && roomId) {
      actions.push({ key: 'claim-qr', icon: <QrCodeScannerIcon />, title: 'Add by QR' });
    }

    if (isMobileClient && scannerActive) {
      actions.push({ key: 'stop-scanner', icon: <StopCircleIcon />, title: 'Stop scanner' });
    }

    if (roomId) {
      if (roomPersistent) {
        actions.push({ key: 'destroy-room', icon: <StopCircleIcon />, title: 'Destroy room' });
      }
      actions.push({ key: 'exit-room', icon: <ExitToAppIcon />, title: 'Exit' });
    }

    return actions;
  }, [
    isMobileClient,
    roomId,
    roomPersistent,
    scannerActive,
    showPlayer,
  ]);

  const handleSpeedDialAction = useCallback((key: string) => {
    switch (key) {
      case 'create-room':
        handleCreateRoomAction();
        break;
      case 'join-room':
        handleJoinRoomAction();
        break;
      case 'open-url':
        handleOpenUrlAction();
        break;
      case 'start-camera':
        handleStartCameraAction();
        break;
      case 'open-file':
        handleOpenFileAction();
        break;
      case 'share-room':
        handleShareRoomAction();
        break;
      case 'claim-user':
        handleClaimUserAction();
        break;
      case 'join-qr':
        handleJoinQrAction();
        break;
      case 'claim-qr':
        handleClaimQrAction();
        break;
      case 'stop-scanner':
        handleStopScannerAction();
        break;
      case 'destroy-room':
        handleDestroyRoomAction();
        break;
      case 'exit-room':
        handleExitRoomAction();
        break;
      default:
        break;
    }
  }, [
    handleClaimQrAction,
    handleClaimUserAction,
    handleCreateRoomAction,
    handleDestroyRoomAction,
    handleExitRoomAction,
    handleJoinQrAction,
    handleJoinRoomAction,
    handleOpenFileAction,
    handleOpenUrlAction,
    handleShareRoomAction,
    handleStartCameraAction,
    handleStopScannerAction,
  ]);

  return {
    copyText,
    handleShowQrDialog,
    handleSpeedDialAction,
    speedDialActions,
  };
};
