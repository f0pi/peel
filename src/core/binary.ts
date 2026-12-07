import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { toHex } from './bytes.js';

export interface BinaryFormat {
  label: string;
  reason: string;
  value: unknown;
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

function utf8(bytes: Uint8Array): string | null {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return null;
  }
}

export function prettyValue(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, item: unknown) =>
      typeof item === 'bigint' ? item.toString() : item instanceof Uint8Array ? `0x${toHex(item)}` : item,
    2
  );
}

function describeKey(key: KeyObject): string {
  const details = key.asymmetricKeyDetails;
  const size = details?.modulusLength ? `${details.modulusLength}-bit` : details?.namedCurve ?? '';
  return [key.asymmetricKeyType?.toUpperCase(), size].filter(Boolean).join(' ');
}

function commonName(distinguished: string): string {
  return /CN=([^\n,]+)/.exec(distinguished)?.[1] ?? distinguished.split('\n')[0] ?? '';
}

function recogniseDer(bytes: Uint8Array): BinaryFormat | null {
  if (bytes[0] !== 0x30 || bytes.length < 32) return null;
  const buffer = Buffer.from(bytes);

  try {
    const cert = new X509Certificate(buffer);
    const expires = new Date(cert.validTo);
    const when = expires.getTime() < Date.now() ? `expired ${expires.toISOString().slice(0, 10)}` : `expires ${expires.toISOString().slice(0, 10)}`;
    return {
      label: 'X.509 certificate',
      reason: `CN=${commonName(cert.subject)}, issued by ${commonName(cert.issuer)}, ${when}`,
      value: {
        subject: cert.subject.split('\n'),
        issuer: cert.issuer.split('\n'),
        validFrom: new Date(cert.validFrom).toISOString(),
        validTo: expires.toISOString(),
        serialNumber: cert.serialNumber,
        subjectAltName: cert.subjectAltName ?? null,
        fingerprint256: cert.fingerprint256,
      },
    };
  } catch {
  }

  for (const type of ['pkcs8', 'pkcs1', 'sec1'] as const) {
    try {
      const key = createPrivateKey({ key: buffer, format: 'der', type });
      return { label: 'private key', reason: `${describeKey(key)} (${type.toUpperCase()})`, value: { type: key.asymmetricKeyType } };
    } catch {
    }
  }
  for (const type of ['spki', 'pkcs1'] as const) {
    try {
      const key = createPublicKey({ key: buffer, format: 'der', type });
      return { label: 'public key', reason: `${describeKey(key)} (${type.toUpperCase()})`, value: { type: key.asymmetricKeyType } };
    } catch {
    }
  }
  return null;
}

type Parsed = [value: unknown, next: number];

function readUint(bytes: Uint8Array, pos: number, size: number): number | bigint | null {
  if (pos + size > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset + pos, size);
  if (size === 1) return view.getUint8(0);
  if (size === 2) return view.getUint16(0);
  if (size === 4) return view.getUint32(0);
  const big = view.getBigUint64(0);
  return big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : big;
}

function msgpackAt(bytes: Uint8Array, pos: number, depth: number): Parsed | null {
  if (pos >= bytes.length || depth > 32) return null;
  const b = bytes[pos] as number;

  const str = (length: number, at: number): Parsed | null => {
    if (at + length > bytes.length) return null;
    const text = utf8(bytes.subarray(at, at + length));
    return text === null ? null : [text, at + length];
  };
  const items = (count: number, at: number, isMap: boolean): Parsed | null => {
    const out: unknown[] = [];
    const object: Record<string, unknown> = {};
    let cursor = at;
    for (let i = 0; i < count; i++) {
      const key = msgpackAt(bytes, cursor, depth + 1);
      if (!key) return null;
      cursor = key[1];
      if (!isMap) {
        out.push(key[0]);
        continue;
      }
      if (typeof key[0] !== 'string' && typeof key[0] !== 'number') return null;
      const value = msgpackAt(bytes, cursor, depth + 1);
      if (!value) return null;
      object[String(key[0])] = value[0];
      cursor = value[1];
    }
    return [isMap ? object : out, cursor];
  };
  const sized = (size: number, then: (length: number, at: number) => Parsed | null): Parsed | null => {
    const length = readUint(bytes, pos + 1, size);
    return typeof length === 'number' ? then(length, pos + 1 + size) : null;
  };

  if (b <= 0x7f) return [b, pos + 1];
  if (b >= 0xe0) return [b - 0x100, pos + 1];
  if (b >= 0x80 && b <= 0x8f) return items(b & 0x0f, pos + 1, true);
  if (b >= 0x90 && b <= 0x9f) return items(b & 0x0f, pos + 1, false);
  if (b >= 0xa0 && b <= 0xbf) return str(b & 0x1f, pos + 1);

  switch (b) {
    case 0xc0: return [null, pos + 1];
    case 0xc2: return [false, pos + 1];
    case 0xc3: return [true, pos + 1];
    case 0xc4: case 0xc5: case 0xc6: {
      const size = b === 0xc4 ? 1 : b === 0xc5 ? 2 : 4;
      return sized(size, (length, at) => (at + length <= bytes.length ? [bytes.slice(at, at + length), at + length] : null));
    }
    case 0xca: return pos + 5 <= bytes.length ? [new DataView(bytes.buffer, bytes.byteOffset + pos + 1, 4).getFloat32(0), pos + 5] : null;
    case 0xcb: return pos + 9 <= bytes.length ? [new DataView(bytes.buffer, bytes.byteOffset + pos + 1, 8).getFloat64(0), pos + 9] : null;
    case 0xcc: case 0xcd: case 0xce: case 0xcf: {
      const size = 1 << (b - 0xcc);
      const value = readUint(bytes, pos + 1, size);
      return value === null ? null : [value, pos + 1 + size];
    }
    case 0xd0: case 0xd1: case 0xd2: case 0xd3: {
      const size = 1 << (b - 0xd0);
      if (pos + 1 + size > bytes.length) return null;
      const view = new DataView(bytes.buffer, bytes.byteOffset + pos + 1, size);
      const value = size === 1 ? view.getInt8(0) : size === 2 ? view.getInt16(0) : size === 4 ? view.getInt32(0) : view.getBigInt64(0);
      return [value, pos + 1 + size];
    }
    case 0xd9: return sized(1, str);
    case 0xda: return sized(2, str);
    case 0xdb: return sized(4, str);
    case 0xdc: return sized(2, (count, at) => items(count, at, false));
    case 0xdd: return sized(4, (count, at) => items(count, at, false));
    case 0xde: return sized(2, (count, at) => items(count, at, true));
    case 0xdf: return sized(4, (count, at) => items(count, at, true));
    default: return null;
  }
}

function recogniseMsgpack(bytes: Uint8Array): BinaryFormat | null {
  const b = bytes[0] as number;
  const container = (b >= 0x80 && b <= 0x9f) || (b >= 0xdc && b <= 0xdf);
  if (!container) return null;
  const parsed = msgpackAt(bytes, 0, 0);
  if (!parsed || parsed[1] !== bytes.length) return null;
  const size = Array.isArray(parsed[0]) ? parsed[0].length : Object.keys(parsed[0] as object).length;
  if (size === 0) return null;
  return { label: 'MessagePack', reason: `${Array.isArray(parsed[0]) ? 'array' : 'map'} of ${size}, parses to the last byte`, value: parsed[0] };
}

function cborAt(bytes: Uint8Array, pos: number, depth: number): Parsed | null {
  if (pos >= bytes.length || depth > 32) return null;
  const initial = bytes[pos] as number;
  const major = initial >> 5;
  const info = initial & 0x1f;

  let argument: number | bigint;
  let next = pos + 1;
  if (info < 24) argument = info;
  else if (info <= 27) {
    const size = 1 << (info - 24);
    const value = readUint(bytes, next, size);
    if (value === null) return null;
    argument = value;
    next += size;
  } else return null;

  const count = typeof argument === 'number' ? argument : -1;
  switch (major) {
    case 0: return [argument, next];
    case 1: return [typeof argument === 'number' ? -1 - argument : -1n - argument, next];
    case 2: return count >= 0 && next + count <= bytes.length ? [bytes.slice(next, next + count), next + count] : null;
    case 3: {
      if (count < 0 || next + count > bytes.length) return null;
      const text = utf8(bytes.subarray(next, next + count));
      return text === null ? null : [text, next + count];
    }
    case 4: case 5: {
      if (count < 0) return null;
      const out: unknown[] = [];
      const object: Record<string, unknown> = {};
      for (let i = 0; i < count; i++) {
        const first = cborAt(bytes, next, depth + 1);
        if (!first) return null;
        next = first[1];
        if (major === 4) {
          out.push(first[0]);
          continue;
        }
        if (typeof first[0] !== 'string' && typeof first[0] !== 'number') return null;
        const value = cborAt(bytes, next, depth + 1);
        if (!value) return null;
        object[String(first[0])] = value[0];
        next = value[1];
      }
      return [major === 4 ? out : object, next];
    }
    case 6: {
      const inner = cborAt(bytes, next, depth + 1);
      return inner ? [{ tag: argument, value: inner[0] }, inner[1]] : null;
    }
    default: {
      if (info === 20) return [false, next];
      if (info === 21) return [true, next];
      if (info === 22 || info === 23) return [null, next];
      if (info === 26) return [new DataView(bytes.buffer, bytes.byteOffset + pos + 1, 4).getFloat32(0), next];
      if (info === 27) return [new DataView(bytes.buffer, bytes.byteOffset + pos + 1, 8).getFloat64(0), next];
      return null;
    }
  }
}

function recogniseCbor(bytes: Uint8Array): BinaryFormat | null {
  const major = (bytes[0] as number) >> 5;
  if (major !== 4 && major !== 5 && major !== 6) return null;
  const parsed = cborAt(bytes, 0, 0);
  if (!parsed || parsed[1] !== bytes.length) return null;
  const value = parsed[0];
  const size = Array.isArray(value) ? value.length : value && typeof value === 'object' ? Object.keys(value).length : 0;
  if (size === 0) return null;
  return { label: 'CBOR', reason: `${major === 4 ? 'array' : major === 5 ? 'map' : 'tagged value'}, parses to the last byte`, value };
}

const MAX_PLAUSIBLE_FIELD = 2000;

function varint(bytes: Uint8Array, pos: number): [bigint, number] | null {
  let value = 0n;
  for (let i = 0; i < 10 && pos + i < bytes.length; i++) {
    const byte = bytes[pos + i] as number;
    value |= BigInt(byte & 0x7f) << BigInt(7 * i);
    if ((byte & 0x80) === 0) return [value, pos + i + 1];
  }
  return null;
}

type Fields = Record<string, unknown>;

function protobufMessage(bytes: Uint8Array, depth: number): { fields: Fields; count: number } | null {
  const fields: Fields = {};
  let count = 0;
  let pos = 0;
  while (pos < bytes.length) {
    const key = varint(bytes, pos);
    if (!key) return null;
    pos = key[1];
    const field = Number(key[0] >> 3n);
    const wire = Number(key[0] & 7n);
    if (field < 1 || field > MAX_PLAUSIBLE_FIELD) return null;

    let value: unknown;
    if (wire === 0) {
      const read = varint(bytes, pos);
      if (!read) return null;
      value = read[0] <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(read[0]) : read[0];
      pos = read[1];
    } else if (wire === 1 || wire === 5) {
      const size = wire === 1 ? 8 : 4;
      if (pos + size > bytes.length) return null;
      value = `0x${toHex(bytes.subarray(pos, pos + size))}`;
      pos += size;
    } else if (wire === 2) {
      const length = varint(bytes, pos);
      if (!length || length[0] > BigInt(bytes.length)) return null;
      const end = length[1] + Number(length[0]);
      if (end > bytes.length) return null;
      const body = bytes.subarray(length[1], end);
      const text = utf8(body);
      const nested = depth < 8 && body.length > 0 ? protobufMessage(body, depth + 1) : null;
      value = text !== null && /^[\x20-\x7e\s]*$/.test(text) ? text : nested ? nested.fields : `0x${toHex(body)}`;
      pos = end;
    } else {
      return null;
    }

    const name = String(field);
    const existing = fields[name];
    fields[name] = existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value];
    count++;
  }
  return { fields, count };
}

function recogniseProtobuf(bytes: Uint8Array): BinaryFormat | null {
  if (bytes.length < 4) return null;
  const message = protobufMessage(bytes, 0);
  if (!message || message.count < 2) return null;
  return { label: 'protobuf', reason: `${message.count} fields, no schema, parses to the last byte`, value: message.fields };
}

export function recogniseBinary(bytes: Uint8Array): BinaryFormat | null {
  if (bytes.length < 4) return null;
  return recogniseDer(bytes) ?? recogniseMsgpack(bytes) ?? recogniseCbor(bytes) ?? recogniseProtobuf(bytes);
}

export function hasControlBytes(text: string): boolean {
  return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text);
}
