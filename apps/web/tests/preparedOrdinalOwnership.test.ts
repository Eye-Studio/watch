import assert from 'node:assert/strict';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildPreparedOwnerRoster,
  createPreparedSplitReadyEpoch,
  isPreparedFixedSeedEpoch,
  isPreparedFixedSeedV2Epoch,
  isPreparedMediaOrdinal,
  isPreparedOrdinalBlockEpoch,
  isPreparedReadyEpoch,
  isPreparedSplitFragmentEligible,
  PREPARED_FIXED_SEED_EPOCH_PREFIX,
  PREPARED_FIXED_SEED_V1_EPOCH_PREFIX,
  PREPARED_ORDINAL_BLOCK_EPOCH_PREFIX,
  PREPARED_ORDINAL_BLOCK_SHORT_EPOCH_PREFIX,
  PREPARED_ORDINAL_BLOCK_SIZE,
  PREPARED_ORDINAL_BLOCK_SIZE_SHORT,
  isPreparedParitySuspensionMissReason,
  preparedOrdinalBlockSizeFromEpoch,
  preparedSplitBlocksLocalDirect,
  resolvePreparedOrdinalOrigin,
  resolvePreparedSplitFlagMatrix,
  selectPreparedOrdinalOwner,
} from '../src/media/preparedOrdinalOwnership';

const ROOM = 'roomABCD';
const PATH = '/api/prepared-renditions/roomABCD/pkg_opaque/3/index.m3u8';

describe('prepared split lab Vite flag matrix', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('defaults all limbs off', () => {
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_SPLIT', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK_6', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_PARITY_SUSPENSION', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_FIXED_SEED', undefined);
    expect(resolvePreparedSplitFlagMatrix()).toEqual({
      ordinalSplit: false,
      ordinalBlock: false,
      ordinalBlockShort: false,
      paritySuspension: false,
      fixedSeed: false,
      splitEnabled: false,
      bareAlternatingEpoch: false,
      blockEpoch: false,
      blockSize: null,
    });
  });

  it('ORDINAL_BLOCK alone enables contiguous 12-segment ownership without arming suspension', () => {
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_SPLIT', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK', 'true');
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK_6', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_PARITY_SUSPENSION', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_FIXED_SEED', undefined);
    expect(resolvePreparedSplitFlagMatrix()).toEqual({
      ordinalSplit: false,
      ordinalBlock: true,
      ordinalBlockShort: false,
      paritySuspension: false,
      fixedSeed: false,
      splitEnabled: true,
      bareAlternatingEpoch: false,
      blockEpoch: true,
      blockSize: 12,
    });
  });

  it('ORDINAL_BLOCK_6 alone enables contiguous 6-segment ownership without arming suspension', () => {
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_SPLIT', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK_6', 'true');
    vi.stubEnv('VITE_WATCH_PREPARED_PARITY_SUSPENSION', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_FIXED_SEED', undefined);
    expect(resolvePreparedSplitFlagMatrix()).toEqual({
      ordinalSplit: false,
      ordinalBlock: false,
      ordinalBlockShort: true,
      paritySuspension: false,
      fixedSeed: false,
      splitEnabled: true,
      bareAlternatingEpoch: false,
      blockEpoch: true,
      blockSize: 6,
    });
  });

  it('ORDINAL_SPLIT alone enables bare even/odd without arming suspension', () => {
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_SPLIT', 'true');
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK_6', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_PARITY_SUSPENSION', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_FIXED_SEED', undefined);
    expect(resolvePreparedSplitFlagMatrix()).toEqual({
      ordinalSplit: true,
      ordinalBlock: false,
      ordinalBlockShort: false,
      paritySuspension: false,
      fixedSeed: false,
      splitEnabled: true,
      bareAlternatingEpoch: true,
      blockEpoch: false,
      blockSize: null,
    });
  });

  it('fixed-seed wins epoch shape when co-enabled with ORDINAL_BLOCK', () => {
    expect(resolvePreparedSplitFlagMatrix({
      VITE_WATCH_PREPARED_ORDINAL_BLOCK: 'true',
      VITE_WATCH_PREPARED_FIXED_SEED: 'true',
    })).toMatchObject({
      ordinalBlock: true,
      fixedSeed: true,
      splitEnabled: true,
      bareAlternatingEpoch: false,
      blockEpoch: false,
      blockSize: null,
    });
  });

  it('BLOCK_6 wins block size over BLOCK when co-enabled; fixed-seed still clears blockEpoch', () => {
    expect(resolvePreparedSplitFlagMatrix({
      VITE_WATCH_PREPARED_ORDINAL_BLOCK: 'true',
      VITE_WATCH_PREPARED_ORDINAL_BLOCK_6: 'true',
    })).toMatchObject({
      ordinalBlock: true,
      ordinalBlockShort: true,
      blockEpoch: true,
      blockSize: 6,
      bareAlternatingEpoch: false,
    });
    expect(resolvePreparedSplitFlagMatrix({
      VITE_WATCH_PREPARED_ORDINAL_BLOCK: 'true',
      VITE_WATCH_PREPARED_ORDINAL_BLOCK_6: 'true',
      VITE_WATCH_PREPARED_FIXED_SEED: 'true',
    })).toMatchObject({
      blockEpoch: false,
      blockSize: null,
      fixedSeed: true,
    });
  });

  it('rejects non-exact truthy strings for every limb', () => {
    for (const value of ['1', 'TRUE', 'yes', ''] as const) {
      expect(resolvePreparedSplitFlagMatrix({
        VITE_WATCH_PREPARED_ORDINAL_SPLIT: value,
        VITE_WATCH_PREPARED_ORDINAL_BLOCK: value,
        VITE_WATCH_PREPARED_ORDINAL_BLOCK_6: value,
        VITE_WATCH_PREPARED_PARITY_SUSPENSION: value,
        VITE_WATCH_PREPARED_FIXED_SEED: value,
      }).splitEnabled).toBe(false);
    }
  });
});

describe('prepared split ready epoch', () => {
  it('builds a stable opaque epoch without embedding a raw media URL shape', () => {
    const a = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
    });
    const b = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
    });
    expect(a).toEqual(b);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(isPreparedReadyEpoch(a)).toBe(true);
    expect(isPreparedFixedSeedEpoch(a)).toBe(false);
    expect(a).not.toContain('http');
    expect(a).not.toContain(PATH);
  });

  it('opt-in fixed-seed prefixes the same body so mixed peers cannot mutual-match', () => {
    const alternating = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
    })!;
    const fixed = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      fixedSeed: true,
    })!;
    expect(fixed).toBe(`${PREPARED_FIXED_SEED_EPOCH_PREFIX}${alternating}`);
    expect(isPreparedReadyEpoch(fixed)).toBe(true);
    expect(isPreparedFixedSeedEpoch(fixed)).toBe(true);
    expect(isPreparedFixedSeedV2Epoch(fixed)).toBe(true);
    expect(fixed).not.toEqual(alternating);
    // Legacy v1 remains a valid ready epoch shape but never equals v2.
    const legacyV1 = `${PREPARED_FIXED_SEED_V1_EPOCH_PREFIX}${alternating}`;
    expect(isPreparedReadyEpoch(legacyV1)).toBe(true);
    expect(isPreparedFixedSeedEpoch(legacyV1)).toBe(true);
    expect(isPreparedFixedSeedV2Epoch(legacyV1)).toBe(false);
    expect(legacyV1).not.toEqual(fixed);
  });

  it('opt-in ordinal block prefixes block-v1:12 and stays distinct from bare/fixed-seed', () => {
    const alternating = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
    })!;
    const block = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      ordinalBlock: true,
    })!;
    const fixed = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      fixedSeed: true,
    })!;
    expect(block).toBe(`${PREPARED_ORDINAL_BLOCK_EPOCH_PREFIX}${alternating}`);
    expect(block.startsWith('block-v1:12:')).toBe(true);
    expect(isPreparedReadyEpoch(block)).toBe(true);
    expect(isPreparedOrdinalBlockEpoch(block)).toBe(true);
    expect(preparedOrdinalBlockSizeFromEpoch(block)).toBe(12);
    expect(isPreparedFixedSeedEpoch(block)).toBe(false);
    expect(block).not.toEqual(alternating);
    expect(block).not.toEqual(fixed);
    // fixedSeed wins when both options are requested.
    expect(createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      fixedSeed: true,
      ordinalBlock: true,
    })).toBe(fixed);
  });

  it('opt-in short block prefixes block-v1:6 and stays distinct from 12/bare/fixed-seed', () => {
    const alternating = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
    })!;
    const block12 = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      ordinalBlock: true,
    })!;
    const block6 = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      ordinalBlockShort: true,
    })!;
    const fixed = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      fixedSeed: true,
    })!;
    expect(block6).toBe(`${PREPARED_ORDINAL_BLOCK_SHORT_EPOCH_PREFIX}${alternating}`);
    expect(block6.startsWith('block-v1:6:')).toBe(true);
    expect(isPreparedReadyEpoch(block6)).toBe(true);
    expect(isPreparedOrdinalBlockEpoch(block6)).toBe(true);
    expect(preparedOrdinalBlockSizeFromEpoch(block6)).toBe(6);
    expect(block6).not.toEqual(alternating);
    expect(block6).not.toEqual(block12);
    expect(block6).not.toEqual(fixed);
    // Short wins over 12 when both block options are requested; fixed still wins all.
    expect(createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      ordinalBlock: true,
      ordinalBlockShort: true,
    })).toBe(block6);
    expect(createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      fixedSeed: true,
      ordinalBlock: true,
      ordinalBlockShort: true,
    })).toBe(fixed);
  });

  it('rejects undefined / incomplete prepared scope', () => {
    expect(createPreparedSplitReadyEpoch({
      roomId: '',
      playbackMediaUrl: PATH,
      renditionRevision: 3,
    })).toBeNull();
    expect(createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: '',
      renditionRevision: 3,
    })).toBeNull();
    expect(createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 0,
    })).toBeNull();
    expect(createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: 'https://cdn.example/seg.m4s',
      renditionRevision: 3,
    })).toBeNull();
  });
});

describe('prepared owner roster', () => {
  it('requires exactly two distinct sorted socket identities', () => {
    expect(buildPreparedOwnerRoster(['b', 'a'])).toEqual(['a', 'b']);
    expect(buildPreparedOwnerRoster(['a', 'a', 'b'])).toEqual(['a', 'b']);
    expect(buildPreparedOwnerRoster(['a'])).toBeNull();
    expect(buildPreparedOwnerRoster(['a', 'b', 'c'])).toBeNull();
    expect(buildPreparedOwnerRoster([])).toBeNull();
    expect(buildPreparedOwnerRoster(['', 'a'])).toEqual(null);
  });
});

describe('prepared ordinal parity ownership', () => {
  const roster = buildPreparedOwnerRoster(['seed-z', 'viewer-a'])!;

  it('assigns even/odd media ordinals symmetrically from stable slots by default', () => {
    expect(roster).toEqual(['seed-z', 'viewer-a']);
    // Lexicographic slots: seed-z → even, viewer-a → odd.
    expect(selectPreparedOrdinalOwner(roster, 0)).toBe('seed-z');
    expect(selectPreparedOrdinalOwner(roster, 1)).toBe('viewer-a');
    expect(selectPreparedOrdinalOwner(roster, 2)).toBe('seed-z');
    expect(selectPreparedOrdinalOwner(roster, 3)).toBe('viewer-a');
  });

  it('block-v1:12 assigns contiguous groups with owner symmetry and boundary flip at 11→12', () => {
    const blockEpoch = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      ordinalBlock: true,
    })!;
    expect(PREPARED_ORDINAL_BLOCK_SIZE).toBe(12);
    // Group 0 (0..11) → slot0; group 1 (12..23) → slot1.
    expect(selectPreparedOrdinalOwner(roster, 0, blockEpoch)).toBe('seed-z');
    expect(selectPreparedOrdinalOwner(roster, 11, blockEpoch)).toBe('seed-z');
    expect(selectPreparedOrdinalOwner(roster, 12, blockEpoch)).toBe('viewer-a');
    expect(selectPreparedOrdinalOwner(roster, 23, blockEpoch)).toBe('viewer-a');
    expect(selectPreparedOrdinalOwner(roster, 24, blockEpoch)).toBe('seed-z');

    const signedIn = [...roster];
    const owners = new Set<string>();
    for (const ordinal of [11, 12] as const) {
      const onViewer = resolvePreparedOrdinalOrigin({
        localId: 'viewer-a',
        signedInSocketIds: signedIn,
        ordinal,
        readyEpoch: blockEpoch,
        readyPeerIds: ['seed-z'],
        mediaEligible: true,
      });
      const onSeed = resolvePreparedOrdinalOrigin({
        localId: 'seed-z',
        signedInSocketIds: signedIn,
        ordinal,
        readyEpoch: blockEpoch,
        readyPeerIds: ['viewer-a'],
        mediaEligible: true,
      });
      expect(onViewer).not.toBeNull();
      expect(onSeed).not.toBeNull();
      // Both sides name the same sole CDN owner — no dual authorization.
      expect(onViewer!.owner).toBe(onSeed!.owner);
      expect(onViewer!.owner).toBe(selectPreparedOrdinalOwner(roster, ordinal, blockEpoch));
      const localCdn = [onViewer!, onSeed!].filter((plan) => plan.role === 'local');
      expect(localCdn).toHaveLength(1);
      owners.add(onViewer!.owner);
    }
    // Boundary ordinals belong to disjoint peers.
    expect(owners.size).toBe(2);
    expect(selectPreparedOrdinalOwner(roster, 11, blockEpoch))
      .not.toBe(selectPreparedOrdinalOwner(roster, 12, blockEpoch));
  });

  it('block ownership keeps a full 12-segment group on one peer before flipping', () => {
    const blockEpoch = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      ordinalBlock: true,
    })!;
    const group0 = Array.from({ length: 12 }, (_, i) => selectPreparedOrdinalOwner(roster, i, blockEpoch));
    const group1 = Array.from({ length: 12 }, (_, i) => selectPreparedOrdinalOwner(roster, i + 12, blockEpoch));
    expect(new Set(group0)).toEqual(new Set(['seed-z']));
    expect(new Set(group1)).toEqual(new Set(['viewer-a']));
  });

  it('block-v1:6 assigns contiguous groups with owner symmetry and boundary flip at 5→6', () => {
    const blockEpoch = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      ordinalBlockShort: true,
    })!;
    expect(PREPARED_ORDINAL_BLOCK_SIZE_SHORT).toBe(6);
    expect(preparedOrdinalBlockSizeFromEpoch(blockEpoch)).toBe(6);
    // Group 0 (0..5) → slot0; group 1 (6..11) → slot1.
    expect(selectPreparedOrdinalOwner(roster, 0, blockEpoch)).toBe('seed-z');
    expect(selectPreparedOrdinalOwner(roster, 5, blockEpoch)).toBe('seed-z');
    expect(selectPreparedOrdinalOwner(roster, 6, blockEpoch)).toBe('viewer-a');
    expect(selectPreparedOrdinalOwner(roster, 11, blockEpoch)).toBe('viewer-a');
    expect(selectPreparedOrdinalOwner(roster, 12, blockEpoch)).toBe('seed-z');

    const signedIn = [...roster];
    const owners = new Set<string>();
    for (const ordinal of [5, 6] as const) {
      const onViewer = resolvePreparedOrdinalOrigin({
        localId: 'viewer-a',
        signedInSocketIds: signedIn,
        ordinal,
        readyEpoch: blockEpoch,
        readyPeerIds: ['seed-z'],
        mediaEligible: true,
      });
      const onSeed = resolvePreparedOrdinalOrigin({
        localId: 'seed-z',
        signedInSocketIds: signedIn,
        ordinal,
        readyEpoch: blockEpoch,
        readyPeerIds: ['viewer-a'],
        mediaEligible: true,
      });
      expect(onViewer).not.toBeNull();
      expect(onSeed).not.toBeNull();
      // Both sides name the same sole CDN owner — no dual authorization.
      expect(onViewer!.owner).toBe(onSeed!.owner);
      expect(onViewer!.owner).toBe(selectPreparedOrdinalOwner(roster, ordinal, blockEpoch));
      const localCdn = [onViewer!, onSeed!].filter((plan) => plan.role === 'local');
      expect(localCdn).toHaveLength(1);
      owners.add(onViewer!.owner);
    }
    expect(owners.size).toBe(2);
    expect(selectPreparedOrdinalOwner(roster, 5, blockEpoch))
      .not.toBe(selectPreparedOrdinalOwner(roster, 6, blockEpoch));

    const group0 = Array.from({ length: 6 }, (_, i) => selectPreparedOrdinalOwner(roster, i, blockEpoch));
    const group1 = Array.from({ length: 6 }, (_, i) => selectPreparedOrdinalOwner(roster, i + 6, blockEpoch));
    expect(new Set(group0)).toEqual(new Set(['seed-z']));
    expect(new Set(group1)).toEqual(new Set(['viewer-a']));
  });

  it('fixed-seed v2 without preferredOwner still binds both ordinals to lexical slot0', () => {
    const fixedEpoch = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      fixedSeed: true,
    })!;
    expect(selectPreparedOrdinalOwner(roster, 0, fixedEpoch)).toBe('seed-z');
    expect(selectPreparedOrdinalOwner(roster, 1, fixedEpoch)).toBe('seed-z');
    expect(selectPreparedOrdinalOwner(roster, 2, fixedEpoch)).toBe('seed-z');
    expect(selectPreparedOrdinalOwner(roster, 3, fixedEpoch)).toBe('seed-z');

    const signedIn = [...roster];
    for (const ordinal of [0, 1] as const) {
      const onViewer = resolvePreparedOrdinalOrigin({
        localId: 'viewer-a',
        signedInSocketIds: signedIn,
        ordinal,
        readyEpoch: fixedEpoch,
        readyPeerIds: ['seed-z'],
        mediaEligible: true,
      });
      const onSeed = resolvePreparedOrdinalOrigin({
        localId: 'seed-z',
        signedInSocketIds: signedIn,
        ordinal,
        readyEpoch: fixedEpoch,
        readyPeerIds: ['viewer-a'],
        mediaEligible: true,
      });
      expect(onViewer).toMatchObject({ owner: 'seed-z', role: 'remote', roster });
      expect(onSeed).toMatchObject({ owner: 'seed-z', role: 'local', roster });
    }
  });

  it('fixed-seed v2 prefers classic seed over reverse-lexical slot0 on both sides', () => {
    // Entrant socket sorts first; classic organizer seed sorts second.
    const organizer = 'zzz-host';
    const entrant = 'aaa-guest';
    const reverseRoster = buildPreparedOwnerRoster([organizer, entrant])!;
    expect(reverseRoster).toEqual([entrant, organizer]);
    const fixedEpoch = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      fixedSeed: true,
    })!;
    expect(selectPreparedOrdinalOwner(reverseRoster, 0, fixedEpoch)).toBe(entrant);
    expect(selectPreparedOrdinalOwner(reverseRoster, 0, fixedEpoch, organizer)).toBe(organizer);
    expect(selectPreparedOrdinalOwner(reverseRoster, 1, fixedEpoch, organizer)).toBe(organizer);

    const signedIn = [organizer, entrant];
    for (const ordinal of [0, 1, 2, 3] as const) {
      const onHost = resolvePreparedOrdinalOrigin({
        localId: organizer,
        signedInSocketIds: signedIn,
        ordinal,
        readyEpoch: fixedEpoch,
        readyPeerIds: [entrant],
        mediaEligible: true,
        preferredOwnerId: organizer,
      });
      const onGuest = resolvePreparedOrdinalOrigin({
        localId: entrant,
        signedInSocketIds: signedIn,
        ordinal,
        readyEpoch: fixedEpoch,
        readyPeerIds: [organizer],
        mediaEligible: true,
        preferredOwnerId: organizer,
      });
      expect(onHost).toMatchObject({ owner: organizer, role: 'local', roster: reverseRoster });
      expect(onGuest).toMatchObject({ owner: organizer, role: 'remote', roster: reverseRoster });
    }
  });

  it('fixed-seed v2 falls back to lexical slot0 after preferred owner departs', () => {
    const organizer = 'zzz-host';
    const entrant = 'aaa-guest';
    const remaining = 'mmm-stay';
    // After organizer leaves, roster is entrant + remaining; preferred is absent.
    const afterDeparture = buildPreparedOwnerRoster([entrant, remaining])!;
    expect(afterDeparture).toEqual([entrant, remaining]);
    const fixedEpoch = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
      fixedSeed: true,
    })!;
    expect(selectPreparedOrdinalOwner(afterDeparture, 0, fixedEpoch, organizer)).toBe(entrant);
    expect(selectPreparedOrdinalOwner(afterDeparture, 1, fixedEpoch, organizer)).toBe(entrant);

    const onEntrant = resolvePreparedOrdinalOrigin({
      localId: entrant,
      signedInSocketIds: [entrant, remaining],
      ordinal: 0,
      readyEpoch: fixedEpoch,
      readyPeerIds: [remaining],
      mediaEligible: true,
      preferredOwnerId: organizer,
    });
    const onRemaining = resolvePreparedOrdinalOrigin({
      localId: remaining,
      signedInSocketIds: [entrant, remaining],
      ordinal: 1,
      readyEpoch: fixedEpoch,
      readyPeerIds: [entrant],
      mediaEligible: true,
      preferredOwnerId: organizer,
    });
    expect(onEntrant).toMatchObject({ owner: entrant, role: 'local', roster: afterDeparture });
    expect(onRemaining).toMatchObject({ owner: entrant, role: 'remote', roster: afterDeparture });
  });

  it('legacy fixed-seed-v1 ignores preferredOwnerId (Android lexical contract)', () => {
    const organizer = 'zzz-host';
    const entrant = 'aaa-guest';
    const reverseRoster = buildPreparedOwnerRoster([organizer, entrant])!;
    const body = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
    })!;
    const legacyV1 = `${PREPARED_FIXED_SEED_V1_EPOCH_PREFIX}${body}`;
    expect(selectPreparedOrdinalOwner(reverseRoster, 0, legacyV1, organizer)).toBe(entrant);
    expect(resolvePreparedOrdinalOrigin({
      localId: organizer,
      signedInSocketIds: [organizer, entrant],
      ordinal: 0,
      readyEpoch: legacyV1,
      readyPeerIds: [entrant],
      mediaEligible: true,
      preferredOwnerId: organizer,
    })).toMatchObject({ owner: entrant, role: 'remote' });
  });

  it('mirrors local/remote roles for the same roster on both sides', () => {
    const epoch = createPreparedSplitReadyEpoch({
      roomId: ROOM,
      playbackMediaUrl: PATH,
      renditionRevision: 3,
    })!;
    const signedIn = [...roster];
    const evenOnViewer = resolvePreparedOrdinalOrigin({
      localId: 'viewer-a',
      signedInSocketIds: signedIn,
      ordinal: 0,
      readyEpoch: epoch,
      readyPeerIds: ['seed-z'],
      mediaEligible: true,
    });
    const evenOnSeed = resolvePreparedOrdinalOrigin({
      localId: 'seed-z',
      signedInSocketIds: signedIn,
      ordinal: 0,
      readyEpoch: epoch,
      readyPeerIds: ['viewer-a'],
      mediaEligible: true,
    });
    expect(evenOnViewer).toMatchObject({ owner: 'seed-z', role: 'remote' });
    expect(evenOnSeed).toMatchObject({ owner: 'seed-z', role: 'local' });

    const oddOnViewer = resolvePreparedOrdinalOrigin({
      localId: 'viewer-a',
      signedInSocketIds: signedIn,
      ordinal: 1,
      readyEpoch: epoch,
      readyPeerIds: ['seed-z'],
      mediaEligible: true,
    });
    const oddOnSeed = resolvePreparedOrdinalOrigin({
      localId: 'seed-z',
      signedInSocketIds: signedIn,
      ordinal: 1,
      readyEpoch: epoch,
      readyPeerIds: ['viewer-a'],
      mediaEligible: true,
    });
    expect(oddOnViewer).toMatchObject({ owner: 'viewer-a', role: 'local' });
    expect(oddOnSeed).toMatchObject({ owner: 'viewer-a', role: 'remote' });
  });

  it('rejects non-media ordinals used for init / bootstrap paths', () => {
    expect(isPreparedMediaOrdinal(-1)).toBe(false);
    expect(isPreparedMediaOrdinal(1.5)).toBe(false);
    assert.throws(() => selectPreparedOrdinalOwner(roster, -1), /non-negative media ordinal/);
    expect(isPreparedSplitFragmentEligible({
      ordinal: 0,
      isInitializationSegment: true,
      samePackageMediaFragment: true,
    })).toBe(false);
    expect(isPreparedSplitFragmentEligible({
      ordinal: 0,
      live: true,
      samePackageMediaFragment: true,
    })).toBe(false);
    expect(isPreparedSplitFragmentEligible({
      ordinal: 0,
      samePackageMediaFragment: false,
    })).toBe(false);
    expect(isPreparedSplitFragmentEligible({
      ordinal: 4,
      samePackageMediaFragment: true,
    })).toBe(true);
  });
});

describe('prepared split readiness gates', () => {
  const roster = ['alpha', 'beta'] as const;
  const epoch = createPreparedSplitReadyEpoch({
    roomId: ROOM,
    playbackMediaUrl: PATH,
    renditionRevision: 3,
  })!;
  const otherEpoch = createPreparedSplitReadyEpoch({
    roomId: ROOM,
    playbackMediaUrl: PATH,
    renditionRevision: 4,
  })!;

  it('activates only with exactly two roster identities and matching readiness', () => {
    const plan = resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 2,
      readyEpoch: epoch,
      readyPeerIds: ['beta'],
      mediaEligible: true,
    });
    expect(plan).toMatchObject({ owner: 'alpha', role: 'local', roster: ['alpha', 'beta'] });
  });

  it('falls back when readiness is mismatched, missing, or legacy-undefined', () => {
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 0,
      readyEpoch: epoch,
      readyPeerIds: [],
      mediaEligible: true,
    })).toBeNull();
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 0,
      readyEpoch: null,
      readyPeerIds: ['beta'],
      mediaEligible: true,
    })).toBeNull();
    // Peer still advertising a different epoch → transport yields no ready peers.
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 0,
      readyEpoch: otherEpoch,
      readyPeerIds: [],
      mediaEligible: true,
    })).toBeNull();
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 0,
      readyEpoch: epoch,
      readyPeerIds: ['beta'],
      mediaEligible: false,
    })).toBeNull();
  });

  it('exact epoch equality protects mixed fixed-seed vs alternating negotiation', () => {
    const fixedEpoch = `${PREPARED_FIXED_SEED_EPOCH_PREFIX}${epoch}`;
    const legacyV1 = `${PREPARED_FIXED_SEED_V1_EPOCH_PREFIX}${epoch}`;
    // Local fixed-seed looking for peers on the fixed epoch: alternating peer is absent.
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 0,
      readyEpoch: fixedEpoch,
      readyPeerIds: [],
      mediaEligible: true,
    })).toBeNull();
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 1,
      readyEpoch: fixedEpoch,
      readyPeerIds: [],
      mediaEligible: true,
    })).toBeNull();
    // Mutual fixed-seed still activates for both ordinals on slot0.
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 0,
      readyEpoch: fixedEpoch,
      readyPeerIds: ['beta'],
      mediaEligible: true,
    })).toMatchObject({ owner: 'alpha', role: 'local' });
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 1,
      readyEpoch: fixedEpoch,
      readyPeerIds: ['beta'],
      mediaEligible: true,
    })).toMatchObject({ owner: 'alpha', role: 'local' });
    // v2 local vs Android lab v1 peer: exact inequality → no ready peers → null (no unilateral election).
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 0,
      readyEpoch: fixedEpoch,
      readyPeerIds: [], // availablePreparedSplitPeers requires ==
      mediaEligible: true,
      preferredOwnerId: 'beta',
    })).toBeNull();
    expect(legacyV1).not.toEqual(fixedEpoch);
    // Default alternating path unchanged when both advertise the bare epoch.
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 1,
      readyEpoch: epoch,
      readyPeerIds: ['beta'],
      mediaEligible: true,
    })).toMatchObject({ owner: 'beta', role: 'remote' });
  });

  it('exact epoch equality isolates block-v1:12 from bare and fixed-seed/v1 peers', () => {
    const blockEpoch = `${PREPARED_ORDINAL_BLOCK_EPOCH_PREFIX}${epoch}`;
    const fixedEpoch = `${PREPARED_FIXED_SEED_EPOCH_PREFIX}${epoch}`;
    const legacyV1 = `${PREPARED_FIXED_SEED_V1_EPOCH_PREFIX}${epoch}`;
    expect(blockEpoch).not.toEqual(epoch);
    expect(blockEpoch).not.toEqual(fixedEpoch);
    expect(blockEpoch).not.toEqual(legacyV1);
    // Block local vs bare/fixed/v1 peer: transport yields no matching ready peers → null.
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 0,
      readyEpoch: blockEpoch,
      readyPeerIds: [],
      mediaEligible: true,
    })).toBeNull();
    // Mutual block still activates contiguous ownership.
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 11,
      readyEpoch: blockEpoch,
      readyPeerIds: ['beta'],
      mediaEligible: true,
    })).toMatchObject({ owner: 'alpha', role: 'local' });
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 12,
      readyEpoch: blockEpoch,
      readyPeerIds: ['beta'],
      mediaEligible: true,
    })).toMatchObject({ owner: 'beta', role: 'remote' });
    // Wrong block version/size prefix is not a ready epoch → no ownership.
    expect(isPreparedReadyEpoch(`block-v1:8:${epoch}`)).toBe(false);
    expect(isPreparedReadyEpoch(`block-v2:12:${epoch}`)).toBe(false);
  });

  it('exact epoch equality isolates block-v1:6 from block-v1:12 and bare/fixed-seed peers', () => {
    const block6 = `${PREPARED_ORDINAL_BLOCK_SHORT_EPOCH_PREFIX}${epoch}`;
    const block12 = `${PREPARED_ORDINAL_BLOCK_EPOCH_PREFIX}${epoch}`;
    const fixedEpoch = `${PREPARED_FIXED_SEED_EPOCH_PREFIX}${epoch}`;
    expect(block6).not.toEqual(epoch);
    expect(block6).not.toEqual(block12);
    expect(block6).not.toEqual(fixedEpoch);
    expect(preparedOrdinalBlockSizeFromEpoch(block6)).toBe(6);
    expect(preparedOrdinalBlockSizeFromEpoch(block12)).toBe(12);
    // 6-local vs 12/bare peer: no matching ready peers → null (no unilateral election).
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 0,
      readyEpoch: block6,
      readyPeerIds: [],
      mediaEligible: true,
    })).toBeNull();
    // Mutual short block still activates contiguous ownership at the 5→6 boundary.
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 5,
      readyEpoch: block6,
      readyPeerIds: ['beta'],
      mediaEligible: true,
    })).toMatchObject({ owner: 'alpha', role: 'local' });
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 6,
      readyEpoch: block6,
      readyPeerIds: ['beta'],
      mediaEligible: true,
    })).toMatchObject({ owner: 'beta', role: 'remote' });
  });

  it('falls back on roster size changes and foreign ready peers (reconnect / rollover)', () => {
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: ['alpha'],
      ordinal: 0,
      readyEpoch: epoch,
      readyPeerIds: ['beta'],
      mediaEligible: true,
    })).toBeNull();
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: ['alpha', 'beta', 'gamma'],
      ordinal: 0,
      readyEpoch: epoch,
      readyPeerIds: ['beta'],
      mediaEligible: true,
    })).toBeNull();
    expect(resolvePreparedOrdinalOrigin({
      localId: 'alpha',
      signedInSocketIds: roster,
      ordinal: 0,
      readyEpoch: epoch,
      readyPeerIds: ['beta', 'gamma'],
      mediaEligible: true,
    })).toBeNull();
  });
});

describe('prepared split Direct bypass gate', () => {
  it('never blocks legacy/mismatch null plans (ordinary Direct recovery)', () => {
    expect(preparedSplitBlocksLocalDirect({ role: null, remoteRequestCouldBeAdmitted: true })).toBe(false);
    expect(preparedSplitBlocksLocalDirect({ role: null, remoteRequestCouldBeAdmitted: false })).toBe(false);
  });

  it('blocks parallel Direct for local owners and for live remote plans after a finished miss', () => {
    expect(preparedSplitBlocksLocalDirect({ role: 'local', remoteRequestCouldBeAdmitted: false })).toBe(true);
    expect(preparedSplitBlocksLocalDirect({ role: 'local', remoteRequestCouldBeAdmitted: true })).toBe(true);
    // Fixed-seed sole-CDN: remote miss must not open follower Direct while mutual ready.
    expect(preparedSplitBlocksLocalDirect({ role: 'remote', remoteRequestCouldBeAdmitted: false })).toBe(true);
    expect(preparedSplitBlocksLocalDirect({ role: 'remote', remoteRequestCouldBeAdmitted: true })).toBe(true);
  });

  it('authority uncertainty always blocks Direct bypass', () => {
    expect(preparedSplitBlocksLocalDirect({
      role: null,
      remoteRequestCouldBeAdmitted: false,
      authorityUncertain: true,
    })).toBe(true);
  });

  it('recognizes only explicit parity-suspension miss text for Direct recovery', () => {
    expect(isPreparedParitySuspensionMissReason('Prepared parity suspended')).toBe(true);
    expect(isPreparedParitySuspensionMissReason('Prepared remote owner timed out')).toBe(false);
    expect(isPreparedParitySuspensionMissReason('peer miss after lease retire')).toBe(false);
    expect(isPreparedParitySuspensionMissReason('Cooperative cache miss')).toBe(false);
  });
});
