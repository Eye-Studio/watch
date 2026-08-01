import type { ConferenceTransport } from './model';

export const selectedIceTransport = async (pc: RTCPeerConnection): Promise<ConferenceTransport | null> => {
  const stats = await pc.getStats();
  let selectedPairId: string | undefined;
  let fallbackPairId: string | undefined;
  stats.forEach((report) => {
    if (report.type === 'transport' && report.selectedCandidatePairId) selectedPairId = report.selectedCandidatePairId;
    if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.nominated) fallbackPairId = report.id;
  });
  const pair = stats.get(selectedPairId ?? fallbackPairId ?? '');
  if (!pair) return null;
  const local = stats.get(pair.localCandidateId);
  const remote = stats.get(pair.remoteCandidateId);
  if (!local || !remote) return null;
  return local.candidateType === 'relay' || remote.candidateType === 'relay' ? 'turn' : 'stun';
};
