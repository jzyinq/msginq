import { describe, expect, it } from 'vitest';
import { createAudienceAssignments } from '../src/room/audience';

describe('room audience assignments', () => {
  it('retains the original audience per author and message despite roster changes', () => {
    const assignments = createAudienceAssignments();
    expect(assignments.assign('author-a', 'id', ['one'])).toEqual({ recipients: ['one'], order: 1 });
    expect(assignments.assign('author-a', 'id', ['two'])).toEqual({ recipients: ['one'], order: 1 });
    expect(assignments.assign('author-b', 'id', ['two'])).toEqual({ recipients: ['two'], order: 2 });
  });

  it('rejects new assignments at room capacity while replaying old ones', () => {
    const assignments = createAudienceAssignments();
    for (let i = 0; i < 4096; i++) {
      assignments.assign('author', `message-${i}`, ['first']);
    }
    expect(() => assignments.assign('other', 'new', ['second'])).toThrow('audience-capacity');
    expect(assignments.assign('author', 'message-0', ['second'])).toEqual({ recipients: ['first'], order: 1 });
  });
});
