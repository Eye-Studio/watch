export type MobileRoomViewMode = 'video' | 'participants';

export type MobileRoomViewPreferences = {
  mode: MobileRoomViewMode;
  movieMuted: boolean;
  movieOverlayHidden: boolean;
};

export const MOBILE_ROOM_VIEW_KEY = 'watch:mobile-room-view:v1';

export const defaultMobileRoomViewPreferences: MobileRoomViewPreferences = {
  mode: 'video',
  movieMuted: false,
  movieOverlayHidden: false,
};

export const parseMobileRoomViewPreferences = (raw: string | null): MobileRoomViewPreferences => {
  if (!raw) return defaultMobileRoomViewPreferences;
  try {
    const value = JSON.parse(raw) as Partial<MobileRoomViewPreferences>;
    return {
      mode: value.mode === 'participants' ? 'participants' : 'video',
      movieMuted: value.movieMuted === true,
      movieOverlayHidden: value.movieOverlayHidden === true,
    };
  } catch {
    return defaultMobileRoomViewPreferences;
  }
};

export const isStandalonePwa = () => {
  if (typeof window === 'undefined') return false;
  const navigatorWithStandalone = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia?.('(display-mode: standalone)').matches === true || navigatorWithStandalone.standalone === true;
};
