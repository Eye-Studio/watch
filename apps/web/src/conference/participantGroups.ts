import type { RoomMember } from '../types/watch';

export type ParticipantDevice = RoomMember & { local: boolean };
export type ParticipantGroup = {
  key: string;
  devices: ParticipantDevice[];
  displayName: string;
  avatarUrl: string | null;
};

export const participantIdentityKey = (member: RoomMember) => member.userId
  ? `user:${member.userId}`
  : member.deviceId
    ? `device:${member.deviceId}`
    : `socket:${member.socketId}`;

export const groupParticipants = (members: RoomMember[], socketIds: string[], localSocketId: string | null): ParticipantGroup[] => {
  const wanted = new Set(socketIds);
  if (localSocketId) wanted.add(localSocketId);
  const groups = new Map<string, ParticipantDevice[]>();
  members.filter((member) => wanted.has(member.socketId)).forEach((member) => {
    const key = participantIdentityKey(member);
    const devices = groups.get(key) ?? [];
    devices.push({ ...member, local: member.socketId === localSocketId });
    groups.set(key, devices);
  });
  return [...groups.entries()].map(([key, devices]) => ({
    key,
    devices,
    displayName: devices.find((device) => device.displayName)?.displayName
      || devices.find((device) => device.userName)?.userName
      || `Зритель ${devices[0]?.socketId.slice(-4) ?? ''}`,
    avatarUrl: devices.find((device) => device.avatarUrl)?.avatarUrl ?? null,
  }));
};
