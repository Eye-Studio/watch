const STORAGE_KEY = 'watch:p2p-debug-log';
const MAX_ENTRIES = 250;

export type P2pDebugEntry = {
  at: string;
  event: string;
  details?: Record<string, unknown>;
};

export const p2pLog = (event: string, details?: Record<string, unknown>) => {
  const entry: P2pDebugEntry = { at: new Date().toISOString(), event, ...(details ? { details } : {}) };
  console.info(`[P2PHLS] ${event}`, details ?? '');
  try {
    const existing = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]') as unknown;
    const entries = Array.isArray(existing) ? existing.slice(-(MAX_ENTRIES - 1)) as P2pDebugEntry[] : [];
    entries.push(entry);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Diagnostics must never interfere with playback when storage is unavailable.
  }
};
