export type AuthProvider = 'google' | 'yandex' | 'vk';

export interface UserProfile {
  id: string;
  shareId: string;
  displayName: string | null;
  email: string | null;
  avatarUrl: string | null;
  createdAt: number;
}

export interface UserDevice {
  id: string;
  name: string;
  type: 'pwa' | 'ios' | 'android' | 'tv' | 'unknown';
  createdAt: number;
  lastSeenAt: number;
}
