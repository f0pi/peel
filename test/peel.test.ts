import { describe, expect, it } from 'vitest';
import { peel } from '../src/core/index';

const encoder = new TextEncoder();

function toBase64(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? encoder.encode(input) : input;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function gzip(input: string): Promise<Uint8Array> {
  const stream = new Blob([encoder.encode(input)]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

describe('the four-layer example', () => {
  it('peels base64 → gzip → JSON', async () => {
    const payload = JSON.stringify({ name: 'value' });
    const chained = toBase64(await gzip(payload));

    const result = await peel(chained);

    expect(result.steps.map((step) => step.decoder)).toEqual(['Base64', 'gzip', 'JSON']);
    expect(result.output.format).toBe('JSON');
    expect(result.output.value).toEqual({ name: 'value' });
  });

  it('peels the string from the README', async () => {
    const sample = 'H4sIAAAAAAAC/6tWykvMTVWyUlAqS8wpTVWqBQAylVXcEQAAAA==';
    const result = await peel(sample);

    const decoders = result.steps.map((step) => step.decoder);
    expect(decoders[0]).toBe('Base64');
    expect(decoders[1]).toBe('gzip');
    expect(result.output.text).toBeTruthy();
  });

  it('peels percent-encoding → base64 → gzip → JSON', async () => {
    let encoded = '';
    for (let n = 0; n < 60; n++) {
      const base64 = toBase64(await gzip(JSON.stringify({ name: 'value', n })));
      if (!base64.includes('=')) continue;
      encoded = base64.replace(/\+/g, '%2B').replace(/\//g, '%2F').replace(/=/g, '%3D');
      break;
    }
    expect(encoded).not.toBe('');

    const result = await peel(encoded);

    expect(result.steps.map((step) => step.decoder)).toEqual(['URL encoding', 'Base64', 'gzip', 'JSON']);
    expect(result.output.format).toBe('JSON');
  });
});

describe('chains', () => {
  it('peels nested base64', async () => {
    const once = toBase64('hello world');
    const twice = toBase64(once);

    const result = await peel(twice);

    expect(result.steps.filter((step) => step.decoder === 'Base64')).toHaveLength(2);
    expect(result.output.text).toBe('hello world');
  });

  it('peels hex down to ASCII', async () => {
    const result = await peel('48656c6c6f2c20776f726c64');
    expect(result.steps[0]?.decoder).toBe('hex');
    expect(result.output.text).toBe('Hello, world');
  });

  it('decodes a short base64 string rather than leaving it alone', async () => {
    const result = await peel(toBase64('Hello'));
    expect(result.output.text).toBe('Hello');
  });
});

describe('things that are not encodings', () => {
  it('leaves plain English alone', async () => {
    const input = 'The quick brown fox jumps over the lazy dog.';
    const result = await peel(input);
    expect(result.steps).toHaveLength(0);
    expect(result.output.text).toBe(input);
  });

  it('leaves a hex-looking word alone', async () => {
    const result = await peel('deadbeef');
    expect(result.steps).toHaveLength(0);
  });

  it('leaves a short identifier alone', async () => {
    const result = await peel('getElementById');
    expect(result.output.text).toBe('getElementById');
  });

  it('recognises JSON without claiming a layer', async () => {
    const result = await peel('{"a":1}');
    expect(result.output.format).toBe('JSON');
    expect(result.steps.map((step) => step.decoder)).toEqual(['JSON']);
  });

  it('recognises a JWT', async () => {
    const header = toBase64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).replace(/=+$/, '');
    const payload = toBase64(JSON.stringify({ sub: '1', exp: 1000000000 })).replace(/=+$/, '');
    const result = await peel(`${header}.${payload}.signature`);

    expect(result.output.format).toBe('JWT');
    expect(result.steps.at(-1)?.reason).toContain('alg HS256');
    expect(result.steps.at(-1)?.reason).toContain('expired');
  });
});

describe('limits', () => {
  it('stops at the depth cap and says so', async () => {
    let chained = 'deep';
    for (let i = 0; i < 4; i++) chained = toBase64(chained);

    const result = await peel(chained, { depth: 2 });

    expect(result.steps.filter((step) => step.decoder === 'Base64')).toHaveLength(2);
    expect(result.stoppedEarly).toBe(true);
    expect(result.stopReason).toContain('cap');
  });

  it('refuses input over the size cap', async () => {
    await expect(peel('a'.repeat(2048), { maxBytes: 1024 })).rejects.toThrow(/over the/);
  });

  it('never throws on random binary', async () => {
    const random = new Uint8Array(256);
    for (let i = 0; i < random.length; i++) random[i] = Math.floor(Math.random() * 256);

    const result = await peel(random);
    expect(result.output.bytes.length).toBeGreaterThan(0);
  });

  it('never throws on an empty string', async () => {
    const result = await peel('');
    expect(result.steps).toHaveLength(0);
  });
});

describe('--all', () => {
  it('records the alternatives it rejected', async () => {
    const result = await peel(toBase64('hello world'), { all: true });

    expect(result.alternatives.length).toBeGreaterThan(0);
    expect(result.alternatives.some((alternative) => alternative.chosen)).toBe(true);
    expect(result.alternatives[0]?.layer).toBe(1);
  });
});

describe('false positives', () => {
  it.each(['encoding', 'evidence', 'printable', 'arbitrary'])('leaves the word %s alone', async (word) => {
    const result = await peel(word);
    expect(result.steps).toHaveLength(0);
  });

  it.each(['color=FF0000', 'https://x.com/?id=deadbeef&ref=ab', 'price is 50%AB off'])(
    'leaves %s alone',
    async (input) => {
      const result = await peel(input);
      expect(result.steps).toHaveLength(0);
      expect(result.output.text).toBe(input);
    }
  );

  it('still peels real quoted-printable', async () => {
    const result = await peel('caf=C3=A9 cr=C3=A8me');
    expect(result.steps[0]?.decoder).toBe('quoted-printable');
    expect(result.output.text).toBe('café crème');
  });
});

describe('resource caps', () => {
  it('refuses to inflate a gzip bomb past the size cap', async () => {
    const stream = new Blob([new Uint8Array(32 * 1024 * 1024)]).stream().pipeThrough(new CompressionStream('gzip'));
    const bomb = new Uint8Array(await new Response(stream).arrayBuffer());

    const result = await peel(bomb);
    expect(result.output.bytes.length).toBeLessThanOrEqual(16 * 1024 * 1024);
  });

  it('does not stall on a long Base58-alphabet string', async () => {
    const start = Date.now();
    await peel('z'.repeat(100_000));
    expect(Date.now() - start).toBeLessThan(5000);
  });
});

describe('encodings with whitespace or padding', () => {
  const bytesOf = (text: string) => [...new TextEncoder().encode(text)];
  const binary = (text: string) => bytesOf(text).map((x) => x.toString(2).padStart(8, '0')).join(' ');
  const hex = (text: string) => bytesOf(text).map((x) => x.toString(16).padStart(2, '0')).join('');

  it('peels short spaced binary', async () => {
    const result = await peel('01001000 01101001');
    expect(result.output.text).toBe('Hi');
  });

  it('peels spaced binary wrapped around hex', async () => {
    const result = await peel(binary(hex('Attack at dawn')));
    expect(result.steps.map((step) => step.decoder)).toEqual(['binary', 'hex']);
    expect(result.output.text).toBe('Attack at dawn');
  });

  it('peels padded base32 wrapped around hex', async () => {
    const result = await peel('GQYTONBXGQ3DCNRTGZRDEMBWGE3TIMRQGY2DMMJXG43GK===');
    expect(result.steps.map((step) => step.decoder)).toEqual(['Base32', 'hex']);
    expect(result.output.text).toBe('Attack at dawn');
  });

  it('peels spaced hex', async () => {
    const result = await peel('48 65 6c 6c 6f 2c 20 77 6f 72 6c 64');
    expect(result.output.text).toBe('Hello, world');
  });
});
