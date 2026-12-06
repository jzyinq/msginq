export function createFragmentConsumer(fragment: string): () => string {
  return () => {
    const captured = fragment;
    fragment = '';
    return captured;
  };
}

export function takeFragment(location: Pick<Location, 'hash' | 'pathname' | 'search'>, history: Pick<History, 'replaceState'>): string {
  const fragment = location.hash;
  if (fragment) history.replaceState(null, '', location.pathname + location.search);
  return fragment;
}
