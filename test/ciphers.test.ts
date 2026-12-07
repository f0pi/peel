import { describe, expect, it } from 'vitest';
import { peel } from '../src/core/index';
import { shift } from '../src/core/decoders/ciphers';

const enc = new TextEncoder();
const MESSAGE = 'Meet me by the old bridge after the guards change at midnight and bring the map.';
const CIPHERS = new Set(['ROT13', 'Caesar', 'XOR', 'Vigenère']);

function vigenere(text: string, key: string): string {
  let i = 0;
  return text.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + key.charCodeAt(i++ % key.length) - 65) % 26) + base);
  });
}

describe('Caesar and ROT13', () => {
  it('reports shift 13 as ROT13', async () => {
    const result = await peel(shift('Meet me at noon', 13));
    expect(result.steps[0]?.decoder).toBe('ROT13');
    expect(result.output.text).toBe('Meet me at noon');
  });

  it('recovers any other shift', async () => {
    const result = await peel(shift(MESSAGE, 3));
    expect(result.steps[0]?.decoder).toBe('Caesar');
    expect(result.steps[0]?.reason).toContain('ROT3');
    expect(result.output.text).toBe(MESSAGE);
  });
});

describe('XOR', () => {
  it('finds a single-byte key', async () => {
    const result = await peel(enc.encode(MESSAGE).map((byte) => byte ^ 0x5a));
    expect(result.steps[0]?.decoder).toBe('XOR');
    expect(result.steps[0]?.reason).toContain('0x5a');
    expect(result.output.text).toBe(MESSAGE);
  });

  it('finds it under a base64 wrapper', async () => {
    const xored = enc.encode(MESSAGE).map((byte) => byte ^ 0x9c);
    const result = await peel(btoa(String.fromCharCode(...xored)));
    expect(result.steps.map((step) => step.decoder)).toEqual(['Base64', 'XOR']);
  });
});

describe('Vigenère', () => {
  it.each(['KEY', 'LEMON', 'SECRET'])('recovers the key %s', async (key) => {
    const result = await peel(vigenere(MESSAGE, key));
    expect(result.steps[0]?.decoder).toBe('Vigenère');
    expect(result.steps[0]?.reason).toContain(`"${key}"`);
    expect(result.output.text).toBe(MESSAGE);
  });
});

describe('ciphers stay quiet', () => {
  it('on plain English', async () => {
    for (const text of [MESSAGE, 'The quick brown fox jumps over the lazy dog.', 'fur', 'Hello there, how are you today?']) {
      const result = await peel(text);
      expect(result.steps, text).toHaveLength(0);
    }
  });

  it('on 500 random alphanumeric tokens', async () => {
    let seed = 1;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let fired = 0;
    for (let n = 0; n < 500; n++) {
      const length = 6 + Math.floor(rand() * 30);
      const token = Array.from({ length }, () => alphabet[Math.floor(rand() * alphabet.length)]).join('');
      const result = await peel(token);
      if (result.steps.some((step) => CIPHERS.has(step.decoder))) fired++;
    }
    expect(fired).toBe(0);
  });

  it('on 200 random binary blobs', async () => {
    let fired = 0;
    for (let n = 0; n < 200; n++) {
      const bytes = new Uint8Array(12 + (n % 100));
      for (let i = 0; i < bytes.length; i++) bytes[i] = (Math.imul(n * 131 + i, 2654435761) >>> 13) & 0xff;
      const result = await peel(bytes);
      if (result.steps.some((step) => CIPHERS.has(step.decoder))) fired++;
    }
    expect(fired).toBe(0);
  });
});
