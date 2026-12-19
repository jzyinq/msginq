/** The server refuses larger images. */
export const maxUploadBytes = 4 * 1024 * 1024;
// The chat shows images at most 320 px tall and the viewer fits the screen;
// 2048 px covers that on high-density displays at a fraction of the bytes.
const maxSide = 2048;
const qualities = [0.8, 0.7, 0.6, 0.5];

export function imageFiles(data: DataTransfer | null): File[] {
  return Array.from(data?.files ?? []).filter((file) => /^image\/(?:png|jpeg|gif|webp|avif|bmp)$/u.test(file.type));
}

function encode(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * Redraws an image so that its metadata, such as GPS position, never leaves
 * the device, and shrinks it to fit the upload limit. Small GIFs are sent as
 * they are, to keep their animation.
 */
export async function prepareImage(file: Blob): Promise<Blob> {
  if (file.type === 'image/gif' && file.size <= maxUploadBytes) return file;
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas is unavailable');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of qualities) {
      let blob = await encode(canvas, 'image/webp', quality);
      // Some browsers cannot write WebP and fall back to PNG.
      if (blob && blob.type !== 'image/webp') blob = await encode(canvas, 'image/jpeg', quality);
      if (blob && blob.size <= maxUploadBytes) return blob;
    }
  } finally {
    bitmap.close();
  }
  throw new Error('image is too large');
}

/** What to tell the person when an upload fails. */
export function uploadProblem(error: unknown): string {
  const reason = typeof error === 'object' && error !== null && 'reason' in error ? String(error.reason) : '';
  switch (reason) {
    case 'image-room-full':
      return 'This room has reached its image limit.';
    case 'image-storage-full':
      return 'The server has no room for more images. Try again later.';
    case 'image-too-large':
      return 'That image is too large, even after shrinking.';
    case 'image-type':
      return 'That file is not an image the chat can show.';
    default:
      return error instanceof Error && error.message === 'image is too large'
        ? 'That image is too large, even after shrinking.'
        : "Couldn't upload the image. Try again.";
  }
}
