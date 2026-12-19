export function observeViews(root: HTMLElement, onView: (messageId: string, authorId: string) => void): () => void {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  if (!win) return () => {};
  const observed = new Set<HTMLElement>();
  const intersecting = new Set<HTMLElement>();
  const sent = new WeakSet<HTMLElement>();
  const selector = '[data-message-id][data-author-id]';

  const check = (node: HTMLElement): void => {
    if (
      doc.visibilityState !== 'visible' ||
      !doc.hasFocus() ||
      !intersecting.has(node) ||
      sent.has(node) ||
      !node.dataset.messageId ||
      !node.dataset.authorId
    )
      return;
    const rect = node.getBoundingClientRect();
    const bounds = root.getBoundingClientRect();
    if (
      rect.bottom <= Math.max(0, bounds.top) ||
      rect.top >= Math.min(win.innerHeight, bounds.bottom) ||
      rect.right <= Math.max(0, bounds.left) ||
      rect.left >= Math.min(win.innerWidth, bounds.right)
    )
      return;
    sent.add(node);
    onView(node.dataset.messageId, node.dataset.authorId);
  };
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        if (entry.isIntersecting) intersecting.add(node);
        else intersecting.delete(node);
        check(node);
      }
    },
    { root },
  );
  const sync = (): void => {
    const current = new Set(Array.from(root.querySelectorAll<HTMLElement>(selector)));
    for (const node of observed) {
      if (!current.has(node)) {
        observer.unobserve(node);
        observed.delete(node);
        intersecting.delete(node);
      }
    }
    for (const node of current) {
      if (!observed.has(node)) {
        observed.add(node);
        observer.observe(node);
      }
    }
  };
  const recheck = (): void => {
    if (doc.visibilityState !== 'visible' || !doc.hasFocus()) return;
    for (const node of observed) {
      intersecting.delete(node);
      observer.unobserve(node);
      observer.observe(node);
    }
  };
  const mutations = new MutationObserver(sync);
  mutations.observe(root, { childList: true, subtree: true });
  doc.addEventListener('visibilitychange', recheck);
  win.addEventListener('focus', recheck);
  sync();
  return () => {
    mutations.disconnect();
    observer.disconnect();
    doc.removeEventListener('visibilitychange', recheck);
    win.removeEventListener('focus', recheck);
  };
}
