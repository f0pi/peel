import type { Decoder } from '../types.js';
import { startsWith, toHex } from '../bytes.js';
import { isZlib } from '../score.js';

const GZIP_HEADER = [0x1f, 0x8b];

const MAX_INFLATED = 16 * 1024 * 1024;

async function inflate(bytes: Uint8Array, format: CompressionFormat): Promise<Uint8Array> {
  const stream = new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream(format));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_INFLATED) {
      await reader.cancel();
      throw new Error('inflated output over the size cap');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

const compressionDecoder: Decoder = {
  name: 'compression',
  applies: (input) => {
    if (startsWith(input.bytes, GZIP_HEADER)) return true;
    if (isZlib(input.bytes)) return true;
    return input.text === null && input.bytes.length >= 8;
  },
  async decode(input) {
    const bytes = input.bytes;

    if (startsWith(bytes, GZIP_HEADER)) {
      try {
        const out = await inflate(bytes, 'gzip');
        return {
          decoder: 'gzip',
          confidence: 1,
          reason: 'magic bytes 1f 8b',
          bytes: out,
          certain: true,
        };
      } catch {
        return null;
      }
    }

    if (isZlib(bytes)) {
      try {
        const out = await inflate(bytes, 'deflate');
        return {
          decoder: 'zlib',
          confidence: 0.99,
          reason: `zlib header ${toHex(bytes, 2)}`,
          bytes: out,
          certain: true,
        };
      } catch {
        return null;
      }
    }

    try {
      const out = await inflate(bytes, 'deflate-raw');
      return {
        decoder: 'deflate',
        confidence: 0.6,
        reason: 'no container header, raw inflate succeeded',
        bytes: out,
      };
    } catch {
      return null;
    }
  },
};

export const compressionDecoders: readonly Decoder[] = [compressionDecoder];
