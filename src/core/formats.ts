import { toHex, tryText } from './bytes.js';
import { magicOf } from './score.js';
import { hasControlBytes, prettyValue, recogniseBinary } from './binary.js';

export interface Recognition {
  label: string;
  reason: string;
  pretty: string | null;
  value: unknown;
}

function base64UrlToText(part: string): string | null {
  const translated = part.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const padded = translated.padEnd(Math.ceil(translated.length / 4) * 4, '=');
    return atob(padded);
  } catch {
    return null;
  }
}

const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

function recogniseJwt(text: string): Recognition | null {
  if (!JWT_SHAPE.test(text)) return null;

  const [headerPart, payloadPart] = text.split('.') as [string, string, string];
  const headerText = base64UrlToText(headerPart);
  if (!headerText) return null;

  let header: Record<string, unknown>;
  try {
    header = JSON.parse(headerText) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof header.alg !== 'string') return null;

  let payload: Record<string, unknown> = {};
  const payloadText = base64UrlToText(payloadPart);
  if (payloadText) {
    try {
      const parsed = JSON.parse(payloadText);
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch {
    }
  }

  const exp = payload.exp;
  const expired = typeof exp === 'number' ? exp * 1000 < Date.now() : null;

  const claims: string[] = [`alg ${header.alg}`];
  if (expired === true) claims.push('expired');
  if (expired === false && typeof exp === 'number') {
    claims.push(`expires ${new Date(exp * 1000).toISOString().slice(0, 10)}`);
  }

  return {
    label: 'JWT',
    reason: claims.join(', '),
    pretty: JSON.stringify({ header, payload }, null, 2),
    value: { header, payload, expired },
  };
}

function parsesAsJson(text: string): Recognition | null {
  if (!text.startsWith('{') && !text.startsWith('[')) return null;
  try {
    const value = JSON.parse(text);
    return {
      label: 'JSON',
      reason: 'parses cleanly',
      pretty: JSON.stringify(value, null, 2),
      value,
    };
  } catch {
    return null;
  }
}

function recogniseTimestamp(text: string): Recognition | null {
  if (!/^\d{10}$/.test(text) && !/^\d{13}$/.test(text)) return null;
  const millis = text.length === 13 ? Number(text) : Number(text) * 1000;
  const date = new Date(millis);
  if (Number.isNaN(date.getTime())) return null;
  if (date.getUTCFullYear() < 2001 || date.getUTCFullYear() > 2100) return null;

  return {
    label: 'Unix timestamp',
    reason: text.length === 13 ? 'milliseconds since epoch' : 'seconds since epoch',
    pretty: date.toISOString(),
    value: date.toISOString(),
  };
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-([0-9a-f])[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function recogniseUuid(text: string): Recognition | null {
  const match = UUID_SHAPE.exec(text);
  if (!match) return null;
  const version = match[1];
  return {
    label: 'UUID',
    reason: `version ${version}`,
    pretty: null,
    value: text,
  };
}

const SAML = /urn:oasis:names:tc:SAML:2\.0:(?:assertion|protocol)/;

function recogniseSaml(text: string): Recognition | null {
  if (!text.startsWith('<') || !SAML.test(text)) return null;
  const root = /<(?:[\w-]+:)?(Response|AuthnRequest|LogoutRequest|LogoutResponse|Assertion)\b/.exec(text)?.[1] ?? 'message';
  const issuer = /<(?:[\w-]+:)?Issuer[^>]*>([^<]+)</.exec(text)?.[1]?.trim();
  return {
    label: 'SAML',
    reason: issuer ? `${root} from ${issuer}` : root,
    pretty: null,
    value: { root, issuer: issuer ?? null },
  };
}

export function recognise(bytes: Uint8Array): Recognition | null {
  const text = tryText(bytes);
  if (text !== null) {
    const trimmed = text.trim();

    const jwt = recogniseJwt(trimmed);
    if (jwt) return jwt;

    const json = parsesAsJson(trimmed);
    if (json) return json;

    const stamp = recogniseTimestamp(trimmed);
    if (stamp) return stamp;

    const uuid = recogniseUuid(trimmed);
    if (uuid) return uuid;

    const saml = recogniseSaml(trimmed);
    if (saml) return saml;
  }

  const magic = magicOf(bytes);
  if (magic) {
    return {
      label: magic,
      reason: `magic bytes ${toHex(bytes, 8)}`,
      pretty: null,
      value: null,
    };
  }

  if (text === null || hasControlBytes(text)) {
    const binary = recogniseBinary(bytes);
    if (binary) return { label: binary.label, reason: binary.reason, pretty: prettyValue(binary.value), value: binary.value };
  }

  return null;
}
