import { describe, expect, it, vi } from 'vitest';
import { createFragmentConsumer, takeFragment } from '../src/ui/fragment';

describe('fragment consumer', () => {
  it('hands off the captured fragment only once and clears its retained value', () => {
    const consume = createFragmentConsumer('#invite-secret');
    expect(consume()).toBe('#invite-secret');
    expect(consume()).toBe('');
  });
});

describe('takeFragment', () => {
  it('removes a fragment synchronously while preserving path and query', () => {
    const replaceState = vi.fn();
    expect(takeFragment({ hash: '#v1.secret', pathname: '/room', search: '?x=1' }, { replaceState })).toBe('#v1.secret');
    expect(replaceState).toHaveBeenCalledWith(null, '', '/room?x=1');
  });
  it('leaves a URL without a fragment alone', () => {
    const replaceState = vi.fn();
    expect(takeFragment({ hash: '', pathname: '/', search: '' }, { replaceState })).toBe('');
    expect(replaceState).not.toHaveBeenCalled();
  });
});
