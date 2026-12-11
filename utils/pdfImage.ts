/**
 * pdf-lib can embed only JPEG and PNG, but onboarding documents are stored compressed as WEBP
 * (see imageCompression.ts), and phones may produce HEIC/AVIF. Such images used to be dropped
 * from generated PDFs ("DOCUMENT NOT ATTACHED"). This converts anything the browser can decode
 * into JPEG bytes so it can be embedded.
 */

export const isJpegBytes = (b: Uint8Array): boolean =>
  b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

export const isPngBytes = (b: Uint8Array): boolean =>
  b.length > 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

/** Returns JPEG/PNG bytes unchanged; re-encodes any other decodable image as JPEG. Null if undecodable. */
export async function toPdfCompatibleImageBytes(bytes: Uint8Array | null): Promise<Uint8Array | null> {
  if (!bytes || bytes.length === 0) return null;
  if (isJpegBytes(bytes) || isPngBytes(bytes)) return bytes;
  if (typeof document === 'undefined') return null;

  const blob = new Blob([bytes as BlobPart]);
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image could not be decoded'));
      el.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx || !canvas.width || !canvas.height) return null;
    ctx.fillStyle = '#ffffff'; // flatten transparency onto white for JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);
    const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    return jpeg ? new Uint8Array(await jpeg.arrayBuffer()) : null;
  } catch {
    return null; // not an image (e.g. a PDF attachment)
  } finally {
    URL.revokeObjectURL(url);
  }
}
