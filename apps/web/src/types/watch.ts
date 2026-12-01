export type DeviceType = 'phone' | 'tablet' | 'desktop' | 'tv' | 'projector' | 'car';
export type SourceType = 'none' | 'url' | 'webrtc_file' | 'webrtc_camera';

export interface RoomMember {
  deviceId: string;
  socketId: string;
  deviceType: DeviceType;
  userName?: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  shareId?: string;
  userId?: string;
  role?: 'owner' | 'admin' | 'member';
}

export interface RoomQueueItem {
  id: string;
  sourceType: SourceType;
  mediaUrl?: string;
  durationMs?: number;
  title?: string;
  addedAt: number;
}

/** Room source projection. mediaUrl is canonical identity; optional prepared fields are playback-only. */
export interface RoomSourceProjection {
  sourceType: SourceType;
  mediaUrl?: string;
  durationMs?: number;
  publisherSocketId?: string;
  /** Root-relative same-origin protected package path (playback-only). */
  playbackMediaUrl?: string;
  /** Positive safe integer package revision (playback-only). */
  renditionRevision?: number;
}

export interface JoinedRoomPayload {
  room: {
    roomId: string;
    persistent?: boolean;
    source: RoomSourceProjection;
    playback?: {
      positionMs: number;
      paused: boolean;
      anchorStartedAtMs?: number | null;
      anchorPositionMs?: number | null;
    };
    members: RoomMember[];
    queue?: RoomQueueItem[];
    currentQueueItemId?: string | null;
    owner?: { shareId: string; displayName: string | null; avatarUrl?: string | null } | null;
  };
  inviteLink?: string;
}

export interface RoomCreatedPayload {
  roomId: string;
  inviteToken: string;
  inviteLink: string;
}

export interface WaiterRegisteredPayload {
  waiterToken: string;
  claimLink: string;
}

export interface RoomUserJoinedPayload {
  roomId: string;
  deviceId: string;
  socketId: string;
  deviceType: DeviceType;
  userName?: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  shareId?: string;
}

export interface RoomUserLeftPayload {
  roomId: string;
  deviceId: string;
  socketId: string;
}

export interface RoomMembersChangedPayload {
  roomId: string;
  members: RoomMember[];
}

export interface RoomQueueChangedPayload {
  roomId: string;
  queue: RoomQueueItem[];
  currentQueueItemId: string | null;
  source: RoomSourceProjection;
  playback: NonNullable<JoinedRoomPayload['room']['playback']>;
}

export interface SignalData {
  type: 'offer' | 'answer' | 'candidate';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export interface SignalPayload {
  from: string;
  data: SignalData;
}

export interface MediaStateChangedPayload {
  roomId: string;
  action?: 'play' | 'pause' | 'seek' | 'sync';
  source: RoomSourceProjection;
  playback: {
    positionMs: number;
    paused: boolean;
    anchorStartedAtMs?: number | null;
    anchorPositionMs?: number | null;
  };
}

export interface MediaControlRequestedPayload {
  roomId: string;
  action: 'play' | 'pause' | 'seek';
  positionMs: number;
}

export interface AdminRoomRecord {
  roomId: string;
  inviteLink: string | null;
  persistent: boolean;
  sourceType: SourceType;
  mediaUrl: string | null;
  onlineMembers: number;
  storedMembers: number;
  playbackPaused: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface QualityOption {
  level: number;
  label: string;
}

export interface AudioTrackOption {
  index: number;
  label: string;
}
