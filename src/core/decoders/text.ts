import type { Decoder } from '../types.js';
import { encodeText, tryText } from '../bytes.js';

function percentDecodeToBytes(text: string): Uint8Array {
  const out: number[] = [];
  const encoder = new TextEncoder();

  let i = 0;
  while (i < text.length) {
    const char = text[i] as string;
    const pair = text.slice(i + 1, i + 3);
    if (char === '%' && /^[0-9a-fA-F]{2}$/.test(pair)) {
      out.push(parseInt(pair, 16));
      i += 3;
      continue;
    }
    const code = text.codePointAt(i) as number;
    const chunk = String.fromCodePoint(code);
    for (const byte of encoder.encode(chunk)) out.push(byte);
    i += chunk.length;
  }
  return new Uint8Array(out);
}

const urlDecoder: Decoder = {
  name: 'URL encoding',
  applies: (input) => input.text !== null && /%[0-9a-fA-F]{2}/.test(input.text),
  decode: (input) => {
    const text = input.text as string;
    const count = (text.match(/%[0-9a-fA-F]{2}/g) ?? []).length;
    const bytes = percentDecodeToBytes(text);
    if (bytes.length === encodeText(text).length) return null;
    return {
      decoder: 'URL encoding',
      confidence: count > 4 ? 0.95 : 0.8,
      reason: `${count} percent-escaped byte${count === 1 ? '' : 's'}`,
      bytes,
      certain: tryText(bytes) !== null,
    };
  },
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  copy: '\u00a9',
  reg: '\u00ae',
  hellip: '\u2026',
  mdash: '\u2014',
  ndash: '\u2013',
  laquo: '\u00ab',
  raquo: '\u00bb',
  euro: '\u20ac',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith('#')) {
      const code = parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const htmlDecoder: Decoder = {
  name: 'HTML entities',
  applies: (input) => input.text !== null && /&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/.test(input.text),
  decode: (input) => {
    const text = input.text as string;
    const decoded = decodeEntities(text);
    if (decoded === text) return null;
    const count = (text.match(/&[^;]+;/g) ?? []).length;
    return {
      decoder: 'HTML entities',
      confidence: 0.95,
      reason: `${count} entity reference${count === 1 ? '' : 's'}`,
      bytes: encodeText(decoded),
      certain: true,
    };
  },
};

const ESCAPE = /\\(?:u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|x([0-9a-fA-F]{2}))/g;

function decodeEscapes(text: string): string {
  return text.replace(ESCAPE, (_whole, brace?: string, short?: string, long?: string, hex?: string) => {
    const value = brace ?? short ?? long ?? hex;
    if (!value) return _whole;
    const code = parseInt(value, 16);
    if (!Number.isFinite(code) || code > 0x10ffff) return _whole;
    try {
      return String.fromCodePoint(code);
    } catch {
      return _whole;
    }
  });
}

const unicodeDecoder: Decoder = {
  name: 'Unicode escapes',
  applies: (input) => input.text !== null && /\\(?:u[0-9a-fA-F{]|U[0-9a-fA-F]|x[0-9a-fA-F]{2})/.test(input.text),
  decode: (input) => {
    const text = input.text as string;
    const decoded = decodeEscapes(text);
    if (decoded === text) return null;
    const count = (text.match(ESCAPE) ?? []).length;
    return {
      decoder: 'Unicode escapes',
      confidence: 0.95,
      reason: `${count} backslash escape${count === 1 ? '' : 's'}`,
      bytes: encodeText(decoded),
      certain: true,
    };
  },
};

const QP = /=[0-9a-fA-F]{2}/;

export function decodeQuotedPrintable(text: string): Uint8Array {
  const joined = text.replace(/=\r?\n/g, '');
  const out: number[] = [];
  const encoder = new TextEncoder();

  let i = 0;
  while (i < joined.length) {
    const char = joined[i] as string;
    const pair = joined.slice(i + 1, i + 3);
    if (char === '=' && /^[0-9a-fA-F]{2}$/.test(pair)) {
      out.push(parseInt(pair, 16));
      i += 3;
      continue;
    }
    const code = joined.codePointAt(i) as number;
    const chunk = String.fromCodePoint(code);
    for (const byte of encoder.encode(chunk)) out.push(byte);
    i += chunk.length;
  }
  return new Uint8Array(out);
}

const quotedPrintableDecoder: Decoder = {
  name: 'quoted-printable',
  applies: (input) => input.text !== null && (QP.test(input.text) || /=\r?\n/.test(input.text)),
  decode: (input) => {
    const text = input.text as string;
    const bytes = decodeQuotedPrintable(text);
    if (bytes.length === encodeText(text).length + 0 && input.bytes.length === bytes.length) {
      let escaped = 0;
      for (const match of text.matchAll(/=[0-9a-fA-F]{2}/g)) escaped += match[0].length;
      if (escaped === 0) return null;
    }
    const count = (text.match(/=[0-9a-fA-F]{2}/g) ?? []).length;
    return {
      decoder: 'quoted-printable',
      confidence: 0.9,
      reason: `${count} =XX escape${count === 1 ? '' : 's'}`,
      bytes,
      certain: tryText(bytes) !== null && (count >= 2 || (count >= 1 && /=\r?\n/.test(text))),
    };
  },
};

function rot13(text: string): string {
  return text.replace(/[a-zA-Z]/g, (char) => {
    const base = char <= 'Z' ? 65 : 97;
    return String.fromCharCode(((char.charCodeAt(0) - base + 13) % 26) + base);
  });
}

export const textDecoders: readonly Decoder[] = [
  urlDecoder,
  htmlDecoder,
  unicodeDecoder,
  quotedPrintableDecoder,
];

export { decodeEntities, decodeEscapes, rot13, percentDecodeToBytes };
export type { Decoder };
