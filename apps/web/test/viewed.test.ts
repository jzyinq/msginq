import { expect, it, vi } from 'vitest';
import { observeViews } from '../src/ui/viewed';

it('view_requires_focus_and_message_visibility', () => {
  let focused = false;
  let visible = false;
  const handlers = new Map<string, () => void>();
  const doc = {
    visibilityState: 'visible',
    hasFocus: () => focused,
    addEventListener: (name: string, fn: () => void) => handlers.set(name, fn),
    removeEventListener: (name: string) => handlers.delete(name),
  };
  const win = {
    innerWidth: 100,
    innerHeight: 100,
    addEventListener: (name: string, fn: () => void) => handlers.set(name, fn),
    removeEventListener: (name: string) => handlers.delete(name),
  };
  const node = {
    dataset: { messageId: 'm', authorId: 'a' },
    getBoundingClientRect: () =>
      visible ? { top: 0, bottom: 20, left: 0, right: 20 } : { top: 200, bottom: 220, left: 0, right: 20 },
  };
  const root = {
    ownerDocument: doc,
    querySelectorAll: () => [node],
    getBoundingClientRect: () => ({ top: 0, bottom: 100, left: 0, right: 100 }),
  };
  (doc as any).defaultView = win;
  let callback!: (entries: { target: typeof node; isIntersecting: boolean }[]) => void;
  const unobserve = vi.fn();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: typeof callback) {
        callback = cb;
      }
      observe() {}
      unobserve = unobserve;
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'MutationObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  try {
    const onView = vi.fn();
    const stop = observeViews(root as unknown as HTMLElement, onView);
    focused = true;
    handlers.get('focus')?.();
    expect(onView).not.toHaveBeenCalled();
    focused = false;
    visible = true;
    callback([{ target: node, isIntersecting: true }]);
    expect(onView).not.toHaveBeenCalled();
    focused = true;
    handlers.get('focus')?.();
    expect(unobserve).toHaveBeenCalledWith(node);
    expect(onView).not.toHaveBeenCalled();
    callback([{ target: node, isIntersecting: true }]);
    expect(onView).toHaveBeenCalledExactlyOnceWith('m', 'a');
    stop();
  } finally {
    vi.unstubAllGlobals();
  }
});
