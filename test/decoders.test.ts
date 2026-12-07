import { describe, expect, it } from 'vitest';
import {
  decodeBase32,
  decodeBase58,
  decodeBase64Url,
  decodeBase64Strict,
  decodeBinary,
  decodeEntities,
  decodeEscapes,
  decodeHex,
  decodeQuotedPrintable,
  percentDecodeToBytes,
  rot13,
  tryText,
} from '../src/core/index';

const text = (bytes: Uint8Array | null): string | null => (bytes ? tryText(bytes) : null);

describe('base64', () => {
  it('decodes padded input', () => {
    expect(text(decodeBase64Strict('SGVsbG8sIHdvcmxkIQ=='))).toBe('Hello, world!');
  });

  it('decodes unpadded input', () => {
    expect(text(decodeBase64Strict('SGVsbG8'))).toBe('Hello');
  });

  it('ignores embedded newlines, as base64 in emails does', () => {
    expect(text(decodeBase64Strict('SGVs\r\nbG8='))).toBe('Hello');
  });

  it('rejects characters outside the alphabet', () => {
    expect(decodeBase64Strict('not base64!')).toBeNull();
  });

  it('rejects an impossible length', () => {
    expect(decodeBase64Strict('SGVsbG8x')).not.toBeNull();
    expect(decodeBase64Strict('A')).toBeNull();
  });
});

describe('base64url', () => {
  it('decodes the URL-safe alphabet', () => {
    expect(text(decodeBase64Url('Pz8-Pg=='))).toBe('??>>');
  });

  it('rejects a plus sign, which belongs to standard base64', () => {
    expect(decodeBase64Url('Pz8+Pg==')).toBeNull();
  });
});

describe('base32', () => {
  it('decodes the RFC 4648 example', () => {
    expect(text(decodeBase32('MZXW6==='))).toBe('foo');
  });

  it('decodes the RFC 4648 five-byte example', () => {
    expect(text(decodeBase32('MZXW6YTB'))).toBe('fooba');
  });

  it('rejects digits 0, 1 and 8', () => {
    expect(decodeBase32('MZXW1===')).toBeNull();
    expect(decodeBase32('MZXW8===')).toBeNull();
  });
});

describe('base58', () => {
  it('treats leading 1s as leading zero bytes', () => {
    expect(Array.from(decodeBase58('1') ?? [])).toEqual([0]);
    expect(Array.from(decodeBase58('11') ?? [])).toEqual([0, 0]);
  });

  it('decodes the first nonzero symbol', () => {
    expect(Array.from(decodeBase58('2') ?? [])).toEqual([1]);
  });

  it('rejects the four excluded characters', () => {
    for (const bad of ['0', 'O', 'I', 'l']) {
      expect(decodeBase58(bad)).toBeNull();
    }
  });
});

describe('hex', () => {
  it('decodes an even-length string', () => {
    expect(text(decodeHex('48656c6c6f'))).toBe('Hello');
  });

  it('accepts a 0x prefix and spaces', () => {
    expect(text(decodeHex('0x48 65 6c 6c 6f'))).toBe('Hello');
  });

  it('rejects an odd number of characters', () => {
    expect(decodeHex('48656')).toBeNull();
  });
});

describe('binary', () => {
  it('decodes eight digits to one byte', () => {
    expect(text(decodeBinary('01001000'))).toBe('H');
  });

  it('rejects a partial byte', () => {
    expect(decodeBinary('0100100')).toBeNull();
  });
});

describe('percent encoding', () => {
  it('decodes ASCII escapes', () => {
    expect(text(percentDecodeToBytes('a%20b'))).toBe('a b');
  });

  it('decodes multi-byte UTF-8', () => {
    expect(text(percentDecodeToBytes('caf%C3%A9'))).toBe('café');
  });
});

describe('html entities', () => {
  it('decodes named entities', () => {
    expect(decodeEntities('&lt;a&gt; &amp; &quot;b&quot;')).toBe('<a> & "b"');
  });

  it('decodes decimal and hex references', () => {
    expect(decodeEntities('&#65;&#x41;')).toBe('AA');
  });

  it('leaves unknown entities alone', () => {
    expect(decodeEntities('&nosuchentity;')).toBe('&nosuchentity;');
  });
});

describe('unicode escapes', () => {
  it('decodes the four-digit form', () => {
    expect(decodeEscapes('\\u0041\\u0042')).toBe('AB');
  });

  it('decodes braced and hex forms', () => {
    expect(decodeEscapes('\\u{1F600}')).toBe('😀');
    expect(decodeEscapes('\\x41')).toBe('A');
  });

  it('keeps a surrogate pair intact', () => {
    expect(decodeEscapes('\\uD83D\\uDE00')).toBe('😀');
  });
});

describe('quoted-printable', () => {
  it('decodes =XX escapes as bytes, not as latin-1 characters', () => {
    expect(text(decodeQuotedPrintable('caf=C3=A9'))).toBe('café');
  });

  it('joins soft line breaks', () => {
    expect(text(decodeQuotedPrintable('a=\r\nb'))).toBe('ab');
  });
});

describe('rot13', () => {
  it('is its own inverse', () => {
    expect(rot13('uryyb')).toBe('hello');
    expect(rot13(rot13('hello'))).toBe('hello');
  });
});
