import type { Decoder } from '../types.js';
import { encodeText } from '../bytes.js';
import { ENGLISH_FREQUENCIES, englishness, letterCount } from '../english.js';
import { looksEncoded } from '../score.js';

const MIN_ENGLISH = 0.5;
const MIN_GAIN = 0.6;

function shift(text: string, by: number): string {
  return text.replace(/[a-zA-Z]/g, (char) => {
    const base = char <= 'Z' ? 65 : 97;
    return String.fromCharCode(((char.charCodeAt(0) - base + by) % 26) + base);
  });
}

const caesarDecoder: Decoder = {
  name: 'Caesar',
  applies: (input) => input.text !== null && letterCount(input.text) >= 6 && !looksEncoded(input.text),
  decode: (input) => {
    const text = input.text as string;
    const before = englishness(text);

    let bestShift = 0;
    let best = -Infinity;
    for (let by = 1; by < 26; by++) {
      const value = englishness(shift(text, by));
      if (value > best || (value === best && by === 13)) {
        best = value;
        bestShift = by;
      }
    }
    if (best < MIN_ENGLISH || best - before < MIN_GAIN) return null;

    const rot13 = bestShift === 13;
    return {
      decoder: rot13 ? 'ROT13' : 'Caesar',
      confidence: rot13 ? 0.8 : 0.7,
      reason: rot13
        ? 'letters shifted by 13 and the result reads as English'
        : `letters shifted back by ${26 - bestShift} (ROT${26 - bestShift}) and the result reads as English`,
      bytes: encodeText(shift(text, bestShift)),
    };
  },
};

const XOR_MAX = 64 * 1024;

function isPrintable(byte: number): boolean {
  return (byte >= 32 && byte < 127) || byte === 9 || byte === 10 || byte === 13;
}

function looksLikeProse(text: string): boolean {
  const letters = text.toLowerCase().match(/[a-z]/g) ?? [];
  return letters.length >= text.length * 0.6 && new Set(letters).size >= 6 && /\s/.test(text);
}

const xorDecoder: Decoder = {
  name: 'XOR',
  applies: (input) =>
    input.bytes.length >= 12 &&
    input.bytes.length <= XOR_MAX &&
    (input.text === null || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(input.text)),
  decode: (input) => {
    const bytes = input.bytes;
    const before = input.text === null ? -1 : englishness(input.text);

    let bestKey = 0;
    let best = -Infinity;
    const out = new Uint8Array(bytes.length);
    for (let key = 1; key < 256; key++) {
      let printable = true;
      for (let i = 0; i < bytes.length; i++) {
        const value = (bytes[i] as number) ^ key;
        if (!isPrintable(value)) {
          printable = false;
          break;
        }
        out[i] = value;
      }
      if (!printable) continue;
      const candidate = String.fromCharCode(...out);
      if (!looksLikeProse(candidate)) continue;
      const value = englishness(candidate);
      if (value > best) {
        best = value;
        bestKey = key;
      }
    }
    if (bestKey === 0 || best < MIN_ENGLISH || best - before < MIN_GAIN) return null;

    return {
      decoder: 'XOR',
      confidence: 0.7,
      reason: `single-byte key 0x${bestKey.toString(16).padStart(2, '0')} gives English`,
      bytes: bytes.map((byte) => byte ^ bestKey),
    };
  },
};

function bestColumnShift(column: readonly number[]): number {
  let bestShift = 0;
  let bestChi = Infinity;
  for (let by = 0; by < 26; by++) {
    const counts = new Array<number>(26).fill(0);
    for (const letter of column) counts[(letter - by + 26) % 26]++;
    let chi = 0;
    for (let i = 0; i < 26; i++) {
      const expected = (ENGLISH_FREQUENCIES[i] as number) * column.length;
      chi += ((counts[i] as number) - expected) ** 2 / expected;
    }
    if (chi < bestChi) {
      bestChi = chi;
      bestShift = by;
    }
  }
  return bestShift;
}

function decrypt(text: string, shifts: readonly number[]): string {
  let position = 0;
  return text.replace(/[a-zA-Z]/g, (char) => {
    const base = char <= 'Z' ? 65 : 97;
    const by = shifts[position++ % shifts.length] as number;
    return String.fromCharCode(((char.charCodeAt(0) - base - by + 26) % 26) + base);
  });
}

function shortestPeriod(key: string): string {
  for (let length = 1; length < key.length; length++) {
    if (key.length % length === 0 && key.slice(0, length).repeat(key.length / length) === key) {
      return key.slice(0, length);
    }
  }
  return key;
}

const vigenereDecoder: Decoder = {
  name: 'Vigenère',
  applies: (input) => input.text !== null && letterCount(input.text) >= 40 && !looksEncoded(input.text),
  decode: (input) => {
    const full = input.text as string;
    const text = full.slice(0, 800);
    const letters = [...text.toLowerCase()].filter((char) => char >= 'a' && char <= 'z').map((char) => char.charCodeAt(0) - 97);

    let key = '';
    let bestValue = -Infinity;
    for (let length = 2; length <= 12 && letters.length >= length * 5; length++) {
      const shifts: number[] = [];
      for (let offset = 0; offset < length; offset++) {
        shifts.push(bestColumnShift(letters.filter((_, index) => index % length === offset)));
      }
      let value = englishness(decrypt(text, shifts));
      for (let pass = 0; pass < 2; pass++) {
        for (let offset = 0; offset < length; offset++) {
          for (let by = 0; by < 26; by++) {
            const original = shifts[offset] as number;
            if (by === original) continue;
            shifts[offset] = by;
            const trial = englishness(decrypt(text, shifts));
            if (trial > value) value = trial;
            else shifts[offset] = original;
          }
        }
      }
      const adjusted = value - 0.03 * length;
      if (adjusted > bestValue) {
        bestValue = adjusted;
        key = shortestPeriod(shifts.map((by) => String.fromCharCode(65 + by)).join(''));
      }
    }
    if (key.length < 2) return null;

    const decoded = decrypt(full, [...key].map((char) => char.charCodeAt(0) - 65));
    if (englishness(decoded) < MIN_ENGLISH || englishness(decoded) - englishness(full) < MIN_GAIN) return null;

    return {
      decoder: 'Vigenère',
      confidence: 0.7,
      reason: `key "${key}" recovered from letter statistics`,
      bytes: encodeText(decoded),
    };
  },
};

export const cipherDecoders: readonly Decoder[] = [caesarDecoder, xorDecoder, vigenereDecoder];
export { shift };
