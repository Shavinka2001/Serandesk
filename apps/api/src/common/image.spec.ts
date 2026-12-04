import { describe, expect, it } from 'vitest';
import { makePng } from '../../test/images.js';
import { sniffImage } from './image.js';

function jpegHeader(width: number, height: number, progressive = false): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const sof = Buffer.alloc(19);
  sof[0] = 0xff;
  sof[1] = progressive ? 0xc2 : 0xc0;
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, Buffer.from([0xff]), sof]);
}

function webpHeader(kind: 'VP8 ' | 'VP8L' | 'VP8X', width: number, height: number): Buffer {
  const out = Buffer.alloc(40);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(32, 4);
  out.write('WEBP', 8, 'latin1');
  out.write(kind, 12, 'latin1');
  if (kind === 'VP8 ') {
    out[23] = 0x9d;
    out[24] = 0x01;
    out[25] = 0x2a;
    out.writeUInt16LE(width, 26);
    out.writeUInt16LE(height, 28);
  } else if (kind === 'VP8L') {
    out[20] = 0x2f;
    out.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 21);
  } else {
    out.writeUIntLE(width - 1, 24, 3);
    out.writeUIntLE(height - 1, 27, 3);
  }
  return out;
}

describe('sniffImage', () => {
  it('reads a PNG', () => {
    expect(sniffImage(makePng(320, 120))).toEqual({ type: 'image/png', width: 320, height: 120 });
  });

  it('reads a baseline and a progressive JPEG, past the fill bytes', () => {
    expect(sniffImage(jpegHeader(800, 600))).toEqual({ type: 'image/jpeg', width: 800, height: 600 });
    expect(sniffImage(jpegHeader(64, 48, true))).toEqual({ type: 'image/jpeg', width: 64, height: 48 });
  });

  it.each(['VP8 ', 'VP8L', 'VP8X'] as const)('reads a %s WebP', (kind) => {
    expect(sniffImage(webpHeader(kind, 512, 256))).toEqual({ type: 'image/webp', width: 512, height: 256 });
  });

  it.each([
    ['an SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ['a GIF', Buffer.from('GIF89a\x10\x00\x10\x00', 'latin1')],
    ['text', Buffer.from('hello')],
    ['nothing', Buffer.alloc(0)],
    ['a PNG cut short', makePng(10, 10).subarray(0, 20)],
    ['a JPEG with no frame', Buffer.from([0xff, 0xd8, 0xff, 0xd9])],
    ['a JPEG cut short', jpegHeader(10, 10).subarray(0, 25)],
    ['a RIFF that is not WebP', Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVE'), Buffer.alloc(30)])],
  ])('refuses %s', (_label, bytes) => {
    expect(sniffImage(bytes)).toBeNull();
  });

  it('refuses a zero-sized image', () => {
    expect(sniffImage(webpHeader('VP8 ', 0, 10))).toBeNull();
  });
});
