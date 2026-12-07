import { tryText } from './bytes.js';
import { englishness } from './english.js';
import { hasControlBytes, recogniseBinary } from './binary.js';

interface Magic {
  name: string;
  bytes: readonly number[];
}

const MAGICS: readonly Magic[] = [
  { name: 'gzip', bytes: [0x1f, 0x8b] },
  { name: 'ZIP', bytes: [0x50, 0x4b, 0x03, 0x04] },
  { name: 'PNG', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { name: 'JPEG', bytes: [0xff, 0xd8, 0xff] },
  { name: 'PDF', bytes: [0x25, 0x50, 0x44, 0x46] },
  { name: 'ELF', bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { name: 'GIF', bytes: [0x47, 0x49, 0x46, 0x38] },
  { name: 'BMP', bytes: [0x42, 0x4d] },
  { name: 'SQLite', bytes: [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66] },
  { name: '7-Zip', bytes: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] },
  { name: 'RAR', bytes: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07] },
  { name: 'WebAssembly', bytes: [0x00, 0x61, 0x73, 0x6d] },
];

export function isZlib(bytes: Uint8Array): boolean {
  if (bytes.length < 2) return false;
  const header = ((bytes[0] as number) << 8) | (bytes[1] as number);
  return (bytes[0] as number) === 0x78 && header % 31 === 0;
}

export function magicOf(bytes: Uint8Array): string | null {
  for (const magic of MAGICS) {
    if (bytes.length < magic.bytes.length) continue;
    let match = true;
    for (let i = 0; i < magic.bytes.length; i++) {
      if (bytes[i] !== magic.bytes[i]) {
        match = false;
        break;
      }
    }
    if (match) return magic.name;
  }
  if (isZlib(bytes)) return 'zlib';
  return null;
}

function encodingSignature(text: string): number {
  if (/^[01]{8}(\s+[01]{8})+$/.test(text.trim())) return -14;
  if (/^[0-9a-fA-F]{2}(\s+[0-9a-fA-F]{2}){3,}$/.test(text.trim())) return -18;
  if (/\s/.test(text)) return 0;
  const length = text.length;
  if (length >= 8 && /^[0-9a-fA-F]+$/.test(text)) return -18;
  if (length >= 16 && length % 8 === 0 && /^[A-Z2-7]+={1,6}$/.test(text)) return -18;
  if (/^[A-Z]?[a-z]+$/.test(text)) return 0;
  if (length >= 8 && /^[A-Za-z0-9+/]+={0,2}$/.test(text)) return -18;
  if (length >= 16 && /^[01]+$/.test(text)) return -14;
  if (length >= 12 && /^[A-Za-z0-9_-]+$/.test(text)) return -12;
  return 0;
}

export function looksEncoded(text: string): boolean {
  return encodingSignature(text) < 0;
}

const COMMON_WORDS = ['the', 'and', 'that', 'with', 'from', 'this', 'have', 'not', 'for', 'you', 'are', 'was'];

function languageScore(text: string): number {
  const letters = (text.match(/[A-Za-z]/g) ?? []).length;
  if (letters === 0) return 0;

  let score = 0;
  if (letters / text.length > 0.5) score += 3;

  const lower = text.toLowerCase();
  let hits = 0;
  for (const word of COMMON_WORDS) {
    if (lower.includes(word)) hits++;
  }
  score += Math.min(6, hits * 2);

  if (letters > 20) {
    const vowels = (lower.match(/[aeiou]/g) ?? []).length;
    const ratio = vowels / letters;
    if (ratio > 0.28 && ratio < 0.55) score += 3;
  }
  return score;
}

function parsesAsJson(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function looksLikeMarkup(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('<')) return false;
  return /<\/?[a-zA-Z][\s\S]*>/.test(trimmed);
}

export function scoreText(text: string): number {
  if (text.length === 0) return 0;

  let printable = 0;
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (code === 9 || code === 10 || code === 13) {
      printable++;
    } else if (code >= 32 && code < 127) {
      printable++;
    } else if (code >= 160) {
      printable++;
    }
  }

  const ratio = printable / [...text].length;
  if (ratio < 0.85) return Math.round(ratio * 40);

  let score = 45 + 30 * ratio;
  if (parsesAsJson(text)) score += 22;
  else if (looksLikeMarkup(text)) score += 12;

  score += languageScore(text);
  score += Math.round(Math.max(0, Math.min(1, englishness(text))) * 8);
  score += encodingSignature(text);

  if (text.trim().length < 4) score -= 10;

  return Math.max(0, Math.min(100, Math.round(score)));
}

export function scoreBytes(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;

  if (magicOf(bytes) !== null) return 96;

  const text = tryText(bytes);
  if ((text === null || hasControlBytes(text)) && recogniseBinary(bytes) !== null) return 90;
  if (text === null) return 8;

  return scoreText(text);
}
