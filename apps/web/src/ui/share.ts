/** Phones and tablets only: on a desktop, copying is quicker than the share dialog. */
export const canShareLinks = typeof navigator.share === 'function' && matchMedia('(pointer: coarse)').matches;

export type ShareResult = 'shared' | 'dismissed' | 'expired' | 'failed';

/** Opens the system's share sheet. It must follow a tap closely, or the result is 'expired'. */
export async function shareLink(url: string): Promise<ShareResult> {
  try {
    await navigator.share({ url });
    return 'shared';
  } catch (error) {
    const name = error instanceof DOMException ? error.name : '';
    // InvalidStateError: a share sheet is already open.
    if (name === 'AbortError' || name === 'InvalidStateError') return 'dismissed';
    return name === 'NotAllowedError' ? 'expired' : 'failed';
  }
}
