import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type { RoomQueueItem } from '../types/watch';
import { isAutomaticMediaTitle, shouldPublishMediaTitle } from '../media/mediaTitle';
import { probeMp4Title } from '../media/mp4Title';

interface Options {
  socketRef: { current: Socket | null };
  roomId: string | null;
  sourceType: string | null;
  sourceMediaUrl: string | null;
  sourcePublisherSocketId: string | null;
  currentQueueItemId: string | null;
  queue: RoomQueueItem[];
  canManage: boolean;
  deferPublication: boolean;
}
interface TitleSession {
  url: string;
  requestedRoomId: string | null;
  boundRoomId: string | null;
  controller: AbortController;
  title: string | null;
  published: string | null;
}

/** File metadata is optional enrichment by the explicit opener, not a per-peer download. */
export function useMediaTitle(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const session = useRef<TitleSession | null>(null);
  const [metadata, setMetadata] = useState<{ url: string; title: string } | null>(null);
  const cancel = useCallback(() => {
    session.current?.controller.abort();
    session.current = null;
    setMetadata(null);
  }, []);
  const reconcile = useCallback(() => {
    const active = session.current;
    if (!active || active.controller.signal.aborted) return;
    const snapshot = latest.current;
    if (snapshot.sourceType !== 'url' || snapshot.sourceMediaUrl !== active.url ||
        (active.boundRoomId && snapshot.roomId !== active.boundRoomId)) { cancel(); return; }
    if (!snapshot.roomId || !active.title || snapshot.deferPublication) return;
    if (active.requestedRoomId && snapshot.roomId !== active.requestedRoomId) { cancel(); return; }
    const socket = snapshot.socketRef.current;
    const current = snapshot.queue.find((item) => item.id === snapshot.currentQueueItemId && item.mediaUrl === active.url);
    if (!current || !snapshot.canManage || !socket?.connected) return;
    if (!active.boundRoomId) {
      if (!snapshot.sourcePublisherSocketId) return;
      if (snapshot.sourcePublisherSocketId !== socket.id) { cancel(); return; }
      active.boundRoomId = snapshot.roomId;
    }
    if (!shouldPublishMediaTitle(current, active.title)) return;
    const fingerprint = JSON.stringify([snapshot.roomId, current.id, current.title, active.title]);
    if (active.published === fingerprint) return;
    active.published = fingerprint;
    socket.emit('room:queue_update', { roomId: snapshot.roomId, itemId: current.id, mediaUrl: active.url, title: active.title });
  }, [cancel]);
  const start = useCallback((url: string) => {
    cancel();
    const known = latest.current.queue.find((item) => item.mediaUrl === url);
    if (known && !isAutomaticMediaTitle(known.title, url)) return;
    const active: TitleSession = { url, requestedRoomId: latest.current.roomId, boundRoomId: latest.current.roomId,
      controller: new AbortController(), title: null, published: null };
    session.current = active;
    void probeMp4Title(url, active.controller.signal).then((title) => {
      if (!title || session.current !== active || active.controller.signal.aborted || latest.current.sourceMediaUrl !== url) return;
      active.title = title;
      setMetadata({ url, title });
      reconcile();
    });
  }, [cancel, reconcile]);

  useEffect(() => { reconcile(); }, [options.roomId, options.sourceType, options.sourceMediaUrl,
    options.sourcePublisherSocketId, options.currentQueueItemId, options.queue, options.canManage,
    options.deferPublication, reconcile]);
  useEffect(() => {
    const socket = options.socketRef.current;
    if (!socket) return;
    const onJoined = () => { if (session.current) session.current.published = null; };
    socket.on('room:joined', onJoined);
    return () => { socket.off('room:joined', onJoined); };
  }, [options.socketRef, options.roomId, options.sourceMediaUrl]);
  useEffect(() => cancel, [cancel]);
  return { start, cancel, metadataTitle: metadata?.url === options.sourceMediaUrl ? metadata.title : null };
}
