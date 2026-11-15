import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type { RoomQueueItem } from '../types/watch';
import { EpisodeCatalog } from '../media/episodeCatalog';
import { isAutomaticMediaTitle } from '../media/mediaTitle';
import { discoverEpisodeSeason, parseEpisodeSeason, SeasonQueueImport, type SeasonEpisode } from '../media/episodeSeason';

const episodeCatalog = new EpisodeCatalog();

interface SeasonSnapshot {
  roomId: string | null;
  sourceType: string | null;
  sourceMediaUrl: string | null;
  sourcePublisherSocketId: string | null;
  currentQueueItemId: string | null;
  queue: RoomQueueItem[];
  canManage: boolean;
}
interface Options extends SeasonSnapshot { socketRef: { current: Socket | null } }
interface Session {
  url: string;
  requestedRoomId: string | null;
  boundRoomId: string | null;
  abort: AbortController;
  episodes: SeasonEpisode[] | null;
  importer: SeasonQueueImport | null;
}

export function useEpisodeSeason(options: Options) {
  const [busy, setBusy] = useState(false);
  const latest = useRef(options);
  latest.current = options;
  const session = useRef<Session | null>(null);
  const cancel = useCallback(() => {
    session.current?.abort.abort();
    session.current = null;
    setBusy(false);
  }, []);
  const reconcile = useCallback(() => {
    const active = session.current;
    if (!active || active.abort.signal.aborted) return;
    const snapshot = latest.current;
    const socket = snapshot.socketRef.current;
    const belongs = snapshot.sourceType === 'url' && (snapshot.sourceMediaUrl === active.url ||
      active.episodes?.some((episode) => episode.mediaUrl === snapshot.sourceMediaUrl));
    if (!belongs || (active.boundRoomId && snapshot.roomId !== active.boundRoomId)) { cancel(); return; }
    if (!snapshot.roomId) return;
    if (active.requestedRoomId && snapshot.roomId !== active.requestedRoomId) { cancel(); return; }
    // A newly created room must belong to this explicit opener, not an unrelated join.
    if (!snapshot.queue.some((item) => item.id === snapshot.currentQueueItemId && item.mediaUrl === snapshot.sourceMediaUrl)) return;
    if (!active.boundRoomId && !snapshot.sourcePublisherSocketId) return;
    if (!active.boundRoomId && snapshot.sourcePublisherSocketId !== socket?.id) { cancel(); return; }
    active.boundRoomId = snapshot.roomId;
    if (!active.importer || !snapshot.canManage || !socket?.connected) return;
    const mutation = active.importer.next(snapshot.roomId, snapshot.queue);
    if (mutation) socket.emit(mutation.event, mutation.payload);
    if (active.importer.complete) setBusy(false);
  }, [cancel]);
  const start = useCallback((url: string) => {
    cancel();
    if (!parseEpisodeSeason(url)) return;
    setBusy(true);
    const active: Session = { url, requestedRoomId: latest.current.roomId, boundRoomId: latest.current.roomId,
      abort: new AbortController(), episodes: null, importer: null };
    session.current = active;
    void discoverEpisodeSeason(url, active.abort.signal).then((episodes) => {
      if (session.current !== active || active.abort.signal.aborted) return;
      if (!episodes) { setBusy(false); return; }
      active.episodes = episodes;
      // Import immediately so optional catalog latency cannot delay the next episode.
      active.importer = new SeasonQueueImport(episodes);
      reconcile();
      // Later names update this same importer without releasing its pending operation.
      const known = latest.current.queue;
      const candidates = episodes.map((episode, index) => ({ id: `episode-${index}`, sourceType: 'url' as const,
        mediaUrl: episode.mediaUrl, title: known.find((item) => item.mediaUrl === episode.mediaUrl)?.title ?? episode.title, addedAt: 0 }));
      void episodeCatalog.titles(candidates).catch(() => []).then((patches) => {
        if (session.current !== active || active.abort.signal.aborted) return;
        const titles = new Map(patches.map((patch) => [patch.mediaUrl, patch.title]));
        const named = episodes.map((episode) => {
          const current = latest.current.queue.find((item) => item.mediaUrl === episode.mediaUrl);
          const explicit = current && !isAutomaticMediaTitle(current.title, current.mediaUrl) ? current.title : null;
          return { ...episode, title: explicit || titles.get(episode.mediaUrl) || episode.title };
        });
        active.episodes = named;
        active.importer?.updateEpisodes(named);
        setBusy(true);
        reconcile();
      });
    });
  }, [cancel, reconcile]);

  useEffect(() => { reconcile(); }, [options.roomId, options.sourceType, options.sourceMediaUrl,
    options.sourcePublisherSocketId, options.currentQueueItemId, options.queue, options.canManage, reconcile]);
  useEffect(() => {
    const socket = options.socketRef.current;
    if (!socket) return;
    // Fresh canonical join snapshot allows reconciliation of a mutation lost on disconnect.
    const onJoined = () => { session.current?.importer?.resetWaiting(); };
    socket.on('room:joined', onJoined);
    return () => { socket.off('room:joined', onJoined); };
  }, [options.socketRef, options.roomId, options.sourceMediaUrl]);
  useEffect(() => cancel, [cancel]);
  return { start, cancel, busy };
}
