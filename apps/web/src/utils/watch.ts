import type { DeviceType } from '../types/watch';

export const SCANNER_REGION_ID = 'mobile-qr-scanner-region';

export const webrtcLog = (...args: unknown[]) => {
  console.log('[WebRTC]', new Date().toISOString().slice(11, 23), ...args);
};

export const getDeviceId = () => {
  const key = 'watch.deviceId';
  const existing = localStorage.getItem(key);
  if (existing) return existing;
  const created = `dev-${crypto.randomUUID()}`;
  localStorage.setItem(key, created);
  return created;
};

export const guessDeviceType = (): DeviceType => {
  const ua = navigator.userAgent.toLowerCase();
  const isMobile = /android|iphone|ipad|ipod|mobile/i.test(ua);
  return isMobile ? 'phone' : 'tv';
};

export const isSafariBrowser = () => {
  const ua = navigator.userAgent;
  return /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|EdgiOS|FxiOS|OPiOS|Android/i.test(ua);
};

export const formatPlaybackClock = (ms: number, withHours: boolean) => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (withHours) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  const mm = Math.floor(totalSeconds / 60);
  return `${String(mm).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

export const normalizeDurationMs = (durationMs?: number | null) => {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs)) return 0;
  if (durationMs <= 0) return 0;
  return Math.round(durationMs);
};

export const formatQualityLabel = (height?: number, bitrate?: number, fallback = 'Level') => {
  const parts: string[] = [];
  if (typeof height === 'number' && Number.isFinite(height) && height > 0) {
    parts.push(`${Math.round(height)}p`);
  }
  if (typeof bitrate === 'number' && Number.isFinite(bitrate) && bitrate > 0) {
    parts.push(`${Math.round(bitrate / 1000)} kbps`);
  }
  return parts.length ? parts.join(' · ') : fallback;
};

export const appBackdropGradient =
  'radial-gradient(60% 55% at 50% 45%, #64788c1a, #283c5a0f 25%, #0d0f1200 60%), radial-gradient(75% 75% at 50% 50%, #ffffff0f, #0d0f1200 55%), radial-gradient(120% 120% at 50% 50%, #0e0f1000, #0000008c 70%, #000000c7), linear-gradient(180deg, #0e1116, #0b0d10)';
