import { readFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { peel, recognise } from '../src/core/index';

const CERT = readFileSync(new URL('./fixtures/cert.pem', import.meta.url), 'utf8');
const hex = (...bytes: number[]) => bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
const b64 = (bytes: Uint8Array | number[]) => Buffer.from(bytes).toString('base64');
const chain = async (input: string | Uint8Array) => (await peel(input)).steps.map((step) => step.decoder);

describe('certificates and keys', () => {
  it('unwraps a PEM certificate', async () => {
    const result = await peel(CERT);
    expect(result.steps.map((step) => step.decoder)).toEqual(['PEM', 'X.509 certificate']);
    expect(result.steps.at(-1)?.reason).toContain('CN=peel.test');
    expect(result.steps.at(-1)?.reason).toMatch(/expires \d{4}-\d{2}-\d{2}/);
  });

  it('recognises a bare base64 DER certificate', async () => {
    const der = CERT.replace(/-----[A-Z ]+-----|\s/g, '');
    expect(await chain(der)).toEqual(['Base64', 'X.509 certificate']);
  });

  it('describes a private key without printing it', async () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const result = await peel(pem);
    expect(result.steps.map((step) => step.decoder)).toEqual(['PEM', 'private key']);
    expect(result.steps.at(-1)?.reason).toContain('EC prime256v1');
  });
});

describe('schema-less binary formats', () => {
  it('decodes MessagePack under base64', async () => {
    const result = await peel(b64([0x82, 0xa1, 0x61, 0x01, 0xa1, 0x62, 0xa2, 0x68, 0x69]));
    expect(result.steps.map((step) => step.decoder)).toEqual(['Base64', 'MessagePack']);
    expect(result.output.value).toEqual({ a: 1, b: 'hi' });
  });

  it('decodes CBOR under hex', async () => {
    const result = await peel(hex(0xa2, 0x61, 0x61, 0x01, 0x61, 0x62, 0x82, 0x01, 0x02));
    expect(result.steps.map((step) => step.decoder)).toEqual(['hex', 'CBOR']);
    expect(result.output.value).toEqual({ a: 1, b: [1, 2] });
  });

  it('decodes protobuf without a schema', async () => {
    const result = await peel(b64([0x08, 0x96, 0x01, 0x12, 0x05, 0x68, 0x65, 0x6c, 0x6c, 0x6f]));
    expect(result.steps.map((step) => step.decoder)).toEqual(['Base64', 'protobuf']);
    expect(result.output.value).toEqual({ 1: 150, 2: 'hello' });
  });

  it('rarely mistakes random bytes for a format', () => {
    let seed = 7;
    const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
    let labelled = 0;
    for (let n = 0; n < 2000; n++) {
      const bytes = new Uint8Array(8 + Math.floor(rand() * 56));
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(rand() * 256);
      if (recognise(bytes) !== null) labelled++;
    }
    expect(labelled).toBeLessThanOrEqual(10);
  });
});

describe('SAML', () => {
  const xml =
    '<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">' +
    '<saml:Issuer>https://idp.example.com</saml:Issuer></samlp:Response>';

  it('labels a SAML response with its issuer', async () => {
    const result = await peel(xml);
    expect(result.steps.at(-1)?.decoder).toBe('SAML');
    expect(result.steps.at(-1)?.reason).toBe('Response from https://idp.example.com');
  });

  it('peels the redirect binding: base64 of raw deflate', async () => {
    const result = await peel(b64(deflateRawSync(xml)));
    expect(result.steps.map((step) => step.decoder)).toEqual(['Base64', 'deflate', 'SAML']);
  });
});
