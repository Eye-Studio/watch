import type { MediaKind } from './model';

export const inboundRtpBytes = async (receiver: RTCRtpReceiver, kind: MediaKind) => {
  const reports = await receiver.getStats();
  let bytes = 0;
  reports.forEach((report) => {
    if (report.type !== 'inbound-rtp' || report.isRemote) return;
    const reportKind = report.kind ?? report.mediaType;
    if (reportKind === kind) bytes += report.bytesReceived ?? 0;
  });
  return bytes;
};
