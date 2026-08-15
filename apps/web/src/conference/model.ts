export type VideoQuality = 'off' | 'thumbnail' | 'medium' | 'full';
export type MediaKind = 'audio' | 'video';
export type ConferenceTransport = 'connecting' | 'stun' | 'turn';

export type ConferenceConnectionState = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'failed' | 'closed';

export interface ConferencePeerState {
  peerId: string;
  visible: boolean;
  connection: ConferenceConnectionState;
  transport: ConferenceTransport;
  receive: {
    audio: { wanted: boolean; active: boolean };
    video: { wanted: VideoQuality; active: boolean };
  };
  send: {
    audio: { requested: boolean; enabled: boolean; active: boolean };
    video: { requested: VideoQuality; enabled: VideoQuality; active: boolean };
  };
}

export const createConferencePeerState = (peerId: string): ConferencePeerState => ({
  peerId,
  visible: false,
  connection: 'idle',
  transport: 'connecting',
  receive: {
    audio: { wanted: false, active: false },
    video: { wanted: 'off', active: false },
  },
  send: {
    audio: { requested: false, enabled: false, active: false },
    video: { requested: 'off', enabled: 'off', active: false },
  },
});

export const peerNeedsConnection = (peer: ConferencePeerState) =>
  peer.receive.audio.wanted
  || peer.receive.video.wanted !== 'off'
  || peer.send.audio.requested
  || peer.send.video.requested !== 'off';

// Kotlin and Swift both compare Socket.IO ids by their raw Unicode/code-unit
// ordering. localeCompare() applies locale collation (case and punctuation can
// move), which can make both peers believe the other side owns negotiation.
export const negotiationOwner = (localId: string, peerId: string) => localId < peerId;
