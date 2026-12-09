/**
 * Image type detection by **content**, not by claim (P5-T4).
 *
 * A `Content-Type` header and a file extension are both supplied by the client;
 * neither is evidence. The first bytes of a file are, and they are what decides
 * whether this product stores something it can later serve as an image
 * (edgeCases Q68).
 *
 * The allowlist is deliberately short — PNG, JPEG, WebP — because those are the
 * three formats the browser can display without a conversion step. HEIC (every
 * iPhone photo) and GIF are therefore rejected for now: accepting a file this
 * build cannot convert would mean storing images nobody can see, and the
 * conversion pipeline arrives with the worker in P8 (edges Q66/Q69).
 */

/** The largest image the product accepts (edgeCases Q65: 5 MB × 5 images). */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * How many images one request may carry (edgeCases Q65).
 *
 * The "5 MB × 5 images" budget only bounds storage if both factors are enforced;
 * the byte cap alone leaves the count unbounded.
 */
export const MAX_ATTACHMENTS_PER_REQUEST = 5;

/** The MIME types this build can serve as-is. */
const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export type AllowedImageType = (typeof ALLOWED_IMAGE_TYPES)[number];
export type DetectedImageType = 'png' | 'jpeg' | 'webp';

/** Whether a declared content type is one the product accepts. */
export function isAllowedImageType(contentType: string): contentType is AllowedImageType {
  return (ALLOWED_IMAGE_TYPES as readonly string[]).includes(contentType);
}

/**
 * The real type of a file, from its first bytes.
 *
 * Returns `null` for anything that is not one of the allowed images — including
 * SVG (which is a script container), HEIC, and a file whose extension lies.
 */
export function detectImageType(bytes: Uint8Array): DetectedImageType | null {
  if (bytes.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }

  return null;
}

/** The MIME type that matches a detected type, for storage. */
export function mimeOf(type: DetectedImageType): AllowedImageType {
  switch (type) {
    case 'png':
      return 'image/png';
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
  }
}
