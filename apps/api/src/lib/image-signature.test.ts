import { describe, expect, it } from 'vitest';

import { detectImageType, isAllowedImageType, MAX_IMAGE_BYTES } from './image-signature.js';

/**
 * Magic-byte detection (P5-T4).
 *
 * A declared `Content-Type` is a claim made by the client; the first bytes of the
 * file are the file. This suite pins the detector against the four formats the
 * product accepts and against the two ways a claim lies: a real image under the
 * wrong extension, and a file that is not an image at all.
 */
function bufferOf(...bytes: number[]): Buffer {
  return Buffer.from([...bytes, ...new Array(Math.max(0, 32 - bytes.length)).fill(0)]);
}

describe('image signature detection', () => {
  it('recognises a PNG by its signature', () => {
    expect(detectImageType(bufferOf(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe('png');
  });

  it('recognises a JPEG by its start-of-image marker', () => {
    expect(detectImageType(bufferOf(0xff, 0xd8, 0xff, 0xe0))).toBe('jpeg');
  });

  it('recognises a WebP by its RIFF container', () => {
    // "RIFF" <4-byte size> "WEBP"
    const webp = Buffer.concat([
      Buffer.from('RIFF'),
      Buffer.from([0x00, 0x00, 0x00, 0x00]),
      Buffer.from('WEBP'),
      Buffer.alloc(20),
    ]);
    expect(detectImageType(webp)).toBe('webp');
  });

  it('rejects a file that is not an image, whatever it claims to be', () => {
    expect(detectImageType(Buffer.from('%PDF-1.7\n'))).toBeNull();
    expect(detectImageType(Buffer.from('<html><body>hi</body></html>'))).toBeNull();
    expect(detectImageType(Buffer.alloc(0))).toBeNull();
  });

  it('does not accept HEIC yet, and says so rather than guessing', () => {
    // The ftyp box with a HEIC brand. Accepting it would store a file this build
    // cannot convert or display; conversion arrives with the worker (P8).
    const heic = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypheic'),
      Buffer.alloc(20),
    ]);
    expect(detectImageType(heic)).toBeNull();
  });

  it('only allows the three types this build can actually serve', () => {
    expect(isAllowedImageType('image/png')).toBe(true);
    expect(isAllowedImageType('image/jpeg')).toBe(true);
    expect(isAllowedImageType('image/webp')).toBe(true);

    expect(isAllowedImageType('image/heic')).toBe(false);
    expect(isAllowedImageType('image/gif')).toBe(false);
    expect(isAllowedImageType('application/pdf')).toBe(false);
    // A type with parameters is not the type the allowlist names.
    expect(isAllowedImageType('image/png; charset=binary')).toBe(false);
  });

  it('caps an image at 5 MB', () => {
    expect(MAX_IMAGE_BYTES).toBe(5 * 1024 * 1024);
  });
});
