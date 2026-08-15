import { describe, expect, it } from 'vitest';
import { negotiationOwner } from '../src/conference/model';

describe('negotiationOwner', () => {
  it('selects exactly one owner for mixed-case Socket.IO ids', () => {
    expect(negotiationOwner('AbC-123', 'abc-123')).toBe(true);
    expect(negotiationOwner('abc-123', 'AbC-123')).toBe(false);
  });

  it('uses raw code-unit punctuation ordering shared by Kotlin and Swift', () => {
    expect(negotiationOwner('-peer', '_peer')).toBe(true);
    expect(negotiationOwner('_peer', '-peer')).toBe(false);
    expect(negotiationOwner('0peer', '_peer')).toBe(true);
    expect(negotiationOwner('_peer', '0peer')).toBe(false);
  });

  it('never assigns ownership to equal ids', () => {
    expect(negotiationOwner('same-id', 'same-id')).toBe(false);
  });
});
