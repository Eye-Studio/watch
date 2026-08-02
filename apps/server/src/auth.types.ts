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
  platform?: 'ios' | 'android' | 'macos' | 'windows' | 'linux' | 'unknown';
  client?: 'app' | 'pwa' | 'chrome' | 'yandex' | 'safari' | 'firefox' | 'edge' | 'browser';
  formFactor?: 'phone' | 'tablet' | 'desktop' | 'tv' | 'projector' | 'car';
  createdAt: number;
  lastSeenAt: number;
}
