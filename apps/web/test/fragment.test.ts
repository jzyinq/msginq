import { describe, expect, it, vi } from 'vitest';
import { takeFragment } from '../src/ui/fragment';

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
