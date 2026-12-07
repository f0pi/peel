import type { Candidate, DecodeInput, Decoder } from '../types.js';
import { tryText } from '../bytes.js';

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

function binaryToBytes(binary: string): Uint8Array {
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i) & 0xff;
  return out;
}

function stripSpace(text: string): string {
  return text.replace(/\s+/g, '');
}

export function decodeBase64Strict(text: string): Uint8Array | null {
  const clean = stripSpace(text);
  if (clean.length === 0 || clean.length % 4 === 1) return null;
  if (!B64.test(clean)) return null;
  const padded = clean.padEnd(Math.ceil(clean.length / 4) * 4, '=');
  try {
    return binaryToBytes(atob(padded));
  } catch {
    return null;
  }
}

const base64Decoder: Decoder = {
  name: 'Base64',
  applies: (input) => input.text !== null && input.text.trim().length >= 4,
  decode: (input) => {
    const text = input.text as string;
    const clean = stripSpace(text);
    const bytes = decodeBase64Strict(text);
    if (!bytes) return null;
    const padded = clean.endsWith('=');
    return {
      decoder: 'Base64',
      confidence: padded ? 0.99 : 0.9,
      reason: padded ? 'valid alphabet, correct padding' : 'valid alphabet, unpadded',
      bytes,
    };
  },
};

const base64UrlDecoder: Decoder = {
  name: 'Base64url',
  applies: (input) => input.text !== null && /[-_]/.test(input.text),
  decode: (input) => {
    const text = stripSpace(input.text as string);
    if (!B64URL.test(text)) return null;
    const translated = text.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = decodeBase64Strict(translated);
    if (!bytes) return null;
    return {
      decoder: 'Base64url',
      confidence: 0.95,
      reason: 'URL-safe alphabet (- and _)',
      bytes,
    };
  },
};

const B32 = /^[A-Z2-7]+=*$/;
const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function decodeBase32(text: string): Uint8Array | null {
  const clean = stripSpace(text).toUpperCase().replace(/=+$/, '');
  if (clean.length === 0 || !B32.test(clean)) return null;

  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    const index = B32_ALPHABET.indexOf(char);
    if (index < 0) return null;
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

const base32Decoder: Decoder = {
  name: 'Base32',
  applies: (input) => input.text !== null && /^[A-Za-z2-7=\s]+$/.test(input.text),
  decode: (input) => {
    const bytes = decodeBase32(input.text as string);
    if (!bytes || bytes.length === 0) return null;
    return {
      decoder: 'Base32',
      confidence: 0.9,
      reason: 'RFC 4648 alphabet (A-Z, 2-7)',
      bytes,
    };
  },
};

const B58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function decodeBase58(text: string): Uint8Array | null {
  const clean = text.trim();
  if (clean.length === 0 || !B58.test(clean)) return null;

  let value = 0n;
  for (const char of clean) {
    const index = B58_ALPHABET.indexOf(char);
    if (index < 0) return null;
    value = value * 58n + BigInt(index);
  }

  const collected: number[] = [];
  while (value > 0n) {
    collected.unshift(Number(value & 0xffn));
    value >>= 8n;
  }

  let leadingZeros = 0;
  while (leadingZeros < clean.length && clean[leadingZeros] === '1') leadingZeros++;

  const out = new Uint8Array(leadingZeros + collected.length);
  out.set(collected, leadingZeros);
  return out;
}

const base58Decoder: Decoder = {
  name: 'Base58',
  applies: (input) => input.text !== null && input.text.trim().length >= 4 && input.text.length <= 1024,
  decode: (input) => {
    const text = (input.text as string).trim();
    if (/^[0-9a-fA-F]+$/.test(text) && text.length % 2 === 0) return null;
    const bytes = decodeBase58(text);
    if (!bytes || bytes.length === 0) return null;
    return {
      decoder: 'Base58',
      confidence: 0.75,
      reason: 'Bitcoin alphabet (no 0, O, I, l)',
      bytes,
    };
  },
};

const HEX = /^[0-9a-fA-F]+$/;

export function decodeHex(text: string): Uint8Array | null {
  const clean = stripSpace(text).replace(/^0x/i, '');
  if (clean.length === 0 || clean.length % 2 !== 0 || !HEX.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const hexDecoder: Decoder = {
  name: 'hex',
  applies: (input) => input.text !== null && /^[0-9a-fA-F\sx]+$/.test(input.text),
  decode: (input) => {
    const text = input.text as string;
    const clean = stripSpace(text).replace(/^0x/i, '');
    if (!HEX.test(clean)) return null;
    if (clean.length % 2 !== 0) {
      return null;
    }
    const bytes = decodeHex(text);
    if (!bytes || bytes.length === 0) return null;
    return {
      decoder: 'hex',
      confidence: 0.97,
      reason: `${clean.length} hex characters, even length`,
      bytes,
    };
  },
};

const BINARY = /^[01]+$/;

export function decodeBinary(text: string): Uint8Array | null {
  const clean = stripSpace(text);
  if (clean.length === 0 || clean.length % 8 !== 0 || !BINARY.test(clean)) return null;
  const out = new Uint8Array(clean.length / 8);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 8, i * 8 + 8), 2);
  }
  return out;
}

const binaryDecoder: Decoder = {
  name: 'binary',
  applies: (input) => input.text !== null && /^[01\s]+$/.test(input.text) && input.text.trim().length >= 16,
  decode: (input) => {
    const clean = stripSpace(input.text as string);
    const bytes = decodeBinary(clean);
    if (!bytes || bytes.length === 0) return null;
    return {
      decoder: 'binary',
      confidence: 0.95,
      reason: 'groups of eight 0/1 digits',
      bytes,
    };
  },
};

const PEM_BLOCK = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]+?)-----END \1-----/;

const pemDecoder: Decoder = {
  name: 'PEM',
  applies: (input) => input.text !== null && input.text.includes('-----BEGIN '),
  decode: (input) => {
    const match = PEM_BLOCK.exec(input.text as string);
    if (!match) return null;
    const body = (match[2] as string).replace(/^[\w-]+:.*$/gm, '');
    const bytes = decodeBase64Strict(body);
    if (!bytes) return null;
    return {
      decoder: 'PEM',
      confidence: 1,
      reason: `"${match[1]}" armour around base64`,
      bytes,
      certain: true,
    };
  },
};

export const encodingDecoders: readonly Decoder[] = [
  pemDecoder,
  base64Decoder,
  base64UrlDecoder,
  base32Decoder,
  base58Decoder,
  hexDecoder,
  binaryDecoder,
];

export function decodeBase64Url(text: string): Uint8Array | null {
  const clean = stripSpace(text);
  if (!B64URL.test(clean)) return null;
  return decodeBase64Strict(clean.replace(/-/g, '+').replace(/_/g, '/'));
}

export function _internalTextView(bytes: Uint8Array): string | null {
  return tryText(bytes);
}

export type { Candidate, DecodeInput };
