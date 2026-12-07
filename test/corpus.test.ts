import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { peel, recognise } from '../src/core/index';

interface Fixture {
  input: string | Uint8Array;
  chain: string[];
  note: string;
}

const FIXTURES = new URL('./fixtures/corpus.jsonl', import.meta.url);
const BASELINE = new URL('./fixtures/baseline.json', import.meta.url);
const GENERATED = 300;

function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const enc = new TextEncoder();
const strict = new TextDecoder('utf-8', { fatal: true });
const asText = (bytes: Uint8Array): string | null => {
  try {
    return strict.decode(bytes);
  } catch {
    return null;
  }
};

const SENTENCES = [
  'Attack at dawn',
  'The package ships on Tuesday morning.',
  'flag{this_is_not_the_real_flag}',
  'Remember to rotate the keys every ninety days.',
  'Hello, world',
  'Meeting moved to room 204 at three o\'clock',
  'café crème and a croissant',
];

function payload(rand: () => number): Uint8Array {
  const kind = rand();
  if (kind < 0.5) return enc.encode(SENTENCES[Math.floor(rand() * SENTENCES.length)] as string);
  if (kind < 0.8) {
    const id = Math.floor(rand() * 100000);
    return enc.encode(JSON.stringify({ id, user: `user${id}`, admin: rand() < 0.5, tags: ['a', 'b'] }));
  }
  const bytes = new Uint8Array(16 + Math.floor(rand() * 48));
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(rand() * 256);
  return bytes;
}

const PROSE = [
  'Meet me by the old bridge after the guards change at midnight and bring the map.',
  'The server keys are stored in the second drawer of the desk in the north office.',
  'We will move the shipment on Friday unless the weather turns bad before then.',
  'Remember that the password for the backup account changes on the first of every month.',
  'If you can read this message then the cipher was not strong enough to stop you.',
];

const shiftLetters = (text: string, by: number) =>
  text.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + by) % 26) + base);
  });

function vigenere(text: string, key: string): string {
  let i = 0;
  return text.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    const by = key.charCodeAt(i++ % key.length) - 65;
    return String.fromCharCode(((c.charCodeAt(0) - base + by) % 26) + base);
  });
}

async function generateCiphered(count: number, seed: number): Promise<Fixture[]> {
  const rand = mulberry32(seed);
  const out: Fixture[] = [];
  while (out.length < count) {
    const text = PROSE[Math.floor(rand() * PROSE.length)] as string;
    const kind = Math.floor(rand() * 3);
    let bytes: Uint8Array;
    const chain: string[] = [];
    if (kind === 0) {
      const by = 1 + Math.floor(rand() * 25);
      bytes = enc.encode(shiftLetters(text, by));
      chain.push(by === 13 ? 'ROT13' : 'Caesar');
    } else if (kind === 1) {
      const key = 1 + Math.floor(rand() * 255);
      bytes = enc.encode(text).map((b) => b ^ key);
      chain.push('XOR');
    } else {
      const key = ['LEMON', 'KEY', 'SECRET', 'CRYPTO', 'ZEBRA'][Math.floor(rand() * 5)] as string;
      bytes = enc.encode(vigenere(text, key));
      chain.push('Vigenère');
    }
    if (rand() < 0.5) {
      const encoder = ENCODERS[Math.floor(rand() * 4)] as Encoder;
      const next = await encoder.encode(bytes);
      if (next !== null) {
        bytes = next;
        chain.unshift(encoder.name);
      }
    }
    out.push({ input: asText(bytes) ?? bytes, chain, note: `cipher #${out.length}` });
  }
  return out;
}

async function compress(bytes: Uint8Array, format: CompressionFormat): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

function base32(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(buffer << (5 - bits)) & 31];
  return out.padEnd(Math.ceil(out.length / 8) * 8, '=');
}

interface Encoder {
  name: string;
  encode(bytes: Uint8Array): Promise<Uint8Array | null> | Uint8Array | null;
}

const ENCODERS: Encoder[] = [
  { name: 'Base64', encode: (b) => enc.encode(base64(b)) },
  {
    name: 'Base64url',
    encode: (b) => {
      const url = base64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      return /[-_]/.test(url) ? enc.encode(url) : null;
    },
  },
  { name: 'Base32', encode: (b) => enc.encode(base32(b)) },
  { name: 'hex', encode: (b) => enc.encode([...b].map((x) => x.toString(16).padStart(2, '0')).join('')) },
  {
    name: 'binary',
    encode: (b) => (b.length > 2048 ? null : enc.encode([...b].map((x) => x.toString(2).padStart(8, '0')).join(' '))),
  },
  {
    name: 'URL encoding',
    encode: (b) => {
      const text = asText(b);
      if (text === null) return null;
      const out = encodeURIComponent(text);
      return out === text ? null : enc.encode(out);
    },
  },
  { name: 'gzip', encode: (b) => compress(b, 'gzip') },
  { name: 'zlib', encode: (b) => compress(b, 'deflate') },
];

async function generate(count: number, seed: number): Promise<Fixture[]> {
  const rand = mulberry32(seed);
  const out: Fixture[] = [];
  while (out.length < count) {
    let bytes = payload(rand);
    const applied: string[] = [];
    const layers = 1 + Math.floor(rand() * 4);
    for (let i = 0; i < layers; i++) {
      const encoder = ENCODERS[Math.floor(rand() * ENCODERS.length)] as Encoder;
      const next = await encoder.encode(bytes);
      if (next === null) continue;
      bytes = next;
      applied.push(encoder.name);
    }
    if (applied.length === 0) continue;
    const text = asText(bytes);
    out.push({ input: text ?? bytes, chain: applied.reverse(), note: `generated #${out.length}` });
  }
  return out;
}

function loadFixtures(): Fixture[] {
  return readFileSync(FIXTURES, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Fixture);
}

interface Metrics {
  cases: number;
  exact: number;
  precision: number;
  recall: number;
  negativesClean: number;
}

const round = (value: number) => Math.round(value * 10000) / 10000;

it('fixture corpus holds its baseline', async () => {
  const fixtures = [...loadFixtures(), ...(await generate(GENERATED, 42)), ...(await generateCiphered(90, 7))];

  let taken = 0;
  let expected = 0;
  let correct = 0;
  let exact = 0;
  let negatives = 0;
  let negativesClean = 0;
  const wrong = new Map<string, number>();
  const missed = new Map<string, number>();
  const failures: string[] = [];

  for (const fixture of fixtures) {
    const result = await peel(fixture.input);
    const steps = result.steps.map((step) => step.decoder);
    if (steps.length > 0 && recognise(result.output.bytes) !== null) steps.pop();

    let prefix = 0;
    while (prefix < steps.length && prefix < fixture.chain.length && steps[prefix] === fixture.chain[prefix]) prefix++;

    taken += steps.length;
    expected += fixture.chain.length;
    correct += prefix;
    const isExact = prefix === steps.length && prefix === fixture.chain.length;
    if (isExact) exact++;
    if (fixture.chain.length === 0) {
      negatives++;
      if (steps.length === 0) negativesClean++;
    }

    for (const name of steps.slice(prefix)) wrong.set(name, (wrong.get(name) ?? 0) + 1);
    const firstMissed = fixture.chain[prefix];
    if (firstMissed && steps[prefix] !== firstMissed) missed.set(firstMissed, (missed.get(firstMissed) ?? 0) + 1);

    if (!isExact) {
      const shown = typeof fixture.input === 'string' ? JSON.stringify(fixture.input.slice(0, 40)) : `<${fixture.input.length} bytes>`;
      failures.push(`${fixture.note.padEnd(28)} ${shown}\n    expected [${fixture.chain.join(' > ')}]  got [${steps.join(' > ')}]`);
    }
  }

  const metrics: Metrics = {
    cases: fixtures.length,
    exact: round(exact / fixtures.length),
    precision: round(taken === 0 ? 1 : correct / taken),
    recall: round(expected === 0 ? 1 : correct / expected),
    negativesClean: round(negatives === 0 ? 1 : negativesClean / negatives),
  };

  const decoders = [...new Set([...wrong.keys(), ...missed.keys()])].sort();
  console.log(
    [
      `corpus: ${metrics.cases} cases (${negatives} negatives)`,
      `  exact chain     ${(metrics.exact * 100).toFixed(1)}%`,
      `  step precision  ${(metrics.precision * 100).toFixed(1)}%`,
      `  step recall     ${(metrics.recall * 100).toFixed(1)}%`,
      `  negatives clean ${(metrics.negativesClean * 100).toFixed(1)}%`,
      '  per decoder:     wrong steps taken / expected layers missed',
      ...decoders.map((name) => `    ${name.padEnd(18)} ${String(wrong.get(name) ?? 0).padStart(4)} / ${missed.get(name) ?? 0}`),
      `failures (${failures.length}):`,
      ...failures.slice(0, 25).map((line) => `  ${line}`),
    ].join('\n')
  );

  if (process.env.UPDATE_BASELINE || !existsSync(BASELINE)) {
    if (!process.env.UPDATE_BASELINE) throw new Error('no baseline yet: run with UPDATE_BASELINE=1 to record one');
    writeFileSync(BASELINE, `${JSON.stringify(metrics, null, 2)}\n`);
    return;
  }

  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as Metrics;
  expect(metrics.cases, 'corpus size changed: re-record the baseline').toBe(baseline.cases);
  for (const key of ['exact', 'precision', 'recall', 'negativesClean'] as const) {
    expect(metrics[key], `${key} dropped below the baseline`).toBeGreaterThanOrEqual(baseline[key]);
  }
}, 120_000);
