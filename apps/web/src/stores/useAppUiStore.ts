import { create } from 'zustand';

interface AppUiState {
  errorText: string | null;
  copiedMessage: string | null;
  joinDialogOpen: boolean;
  createRoomDialogOpen: boolean;
  urlDialogOpen: boolean;
  claimDialogOpen: boolean;
  destroyRoomDialogOpen: boolean;
  qrDialogOpen: boolean;
  controlsFabOpen: boolean;
  bottomChromeVisible: boolean;
  qualityMenuAnchor: HTMLElement | null;
  audioMenuAnchor: HTMLElement | null;
  setErrorText: (value: string | null) => void;
  setCopiedMessage: (value: string | null) => void;
  clearCopiedMessage: () => void;
  clearErrorText: () => void;
  setJoinDialogOpen: (open: boolean) => void;
  setCreateRoomDialogOpen: (open: boolean) => void;
  setUrlDialogOpen: (open: boolean) => void;
  setClaimDialogOpen: (open: boolean) => void;
  setDestroyRoomDialogOpen: (open: boolean) => void;
  setQrDialogOpen: (open: boolean) => void;
  setControlsFabOpen: (open: boolean) => void;
  setBottomChromeVisible: (visible: boolean) => void;
  setQualityMenuAnchor: (anchor: HTMLElement | null) => void;
  setAudioMenuAnchor: (anchor: HTMLElement | null) => void;
  closeQualityMenu: () => void;
  closeAudioMenu: () => void;
}

export const useAppUiStore = create<AppUiState>((set) => ({
  errorText: null,
  copiedMessage: null,
  joinDialogOpen: false,
  createRoomDialogOpen: false,
  urlDialogOpen: false,
  claimDialogOpen: false,
  destroyRoomDialogOpen: false,
  qrDialogOpen: false,
  controlsFabOpen: false,
  bottomChromeVisible: false,
  qualityMenuAnchor: null,
  audioMenuAnchor: null,
  setErrorText: (value) => set({ errorText: value }),
  setCopiedMessage: (value) => set({ copiedMessage: value }),
  clearCopiedMessage: () => set({ copiedMessage: null }),
  clearErrorText: () => set({ errorText: null }),
  setJoinDialogOpen: (joinDialogOpen) => set({ joinDialogOpen }),
  setCreateRoomDialogOpen: (createRoomDialogOpen) => set({ createRoomDialogOpen }),
  setUrlDialogOpen: (urlDialogOpen) => set({ urlDialogOpen }),
  setClaimDialogOpen: (claimDialogOpen) => set({ claimDialogOpen }),
  setDestroyRoomDialogOpen: (destroyRoomDialogOpen) => set({ destroyRoomDialogOpen }),
  setQrDialogOpen: (qrDialogOpen) => set({ qrDialogOpen }),
  setControlsFabOpen: (controlsFabOpen) => set({ controlsFabOpen }),
  setBottomChromeVisible: (bottomChromeVisible) => set({ bottomChromeVisible }),
  setQualityMenuAnchor: (qualityMenuAnchor) => set({ qualityMenuAnchor }),
  setAudioMenuAnchor: (audioMenuAnchor) => set({ audioMenuAnchor }),
  closeQualityMenu: () => set({ qualityMenuAnchor: null }),
  closeAudioMenu: () => set({ audioMenuAnchor: null }),
}));
