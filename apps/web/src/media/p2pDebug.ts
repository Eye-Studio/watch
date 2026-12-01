const STORAGE_KEY = 'watch:p2p-debug-log';
const MAX_ENTRIES = 250;
const PERSIST_DELAY_MS = 750;

export type P2pDebugEntry = {
  at: string;
  event: string;
  details?: Record<string, unknown>;
};

let entries: P2pDebugEntry[] | null = null;
let persistTimer: number | null = null;

const loadEntries = () => {
  if (entries) return entries;
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]') as unknown;
    entries = Array.isArray(stored) ? stored.slice(-MAX_ENTRIES) as P2pDebugEntry[] : [];
  } catch {
    entries = [];
  }
  return entries;
};

const schedulePersist = () => {
  if (persistTimer !== null) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(loadEntries())); } catch { /* best effort */ }
  }, PERSIST_DELAY_MS);
};

export const p2pLog = (event: string, details?: Record<string, unknown>) => {
  const entry: P2pDebugEntry = { at: new Date().toISOString(), event, ...(details ? { details } : {}) };
  console.info(`[P2PHLS] ${event}`, details ? JSON.stringify(details) : '');
  const buffer = loadEntries();
  buffer.push(entry);
  if (buffer.length > MAX_ENTRIES) buffer.splice(0, buffer.length - MAX_ENTRIES);
  schedulePersist();
};
