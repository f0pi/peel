import { describe, expect, it } from 'vitest';
import { magicOf, scoreBytes, scoreText } from '../src/core/index';

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values);

describe('scoreText', () => {
  it('rates English above an encoded blob', () => {
    const english = scoreText('the quick brown fox jumps over the lazy dog');
    const blob = scoreText('SGVsbG8gd29ybGQgdGhpcyBpcyBhIHRlc3Q=');
    expect(english).toBeGreaterThan(blob);
  });

  it('rates JSON above plain text', () => {
    expect(scoreText('{"name":"value","n":1}')).toBeGreaterThan(90);
  });

  it('rates markup above plain text', () => {
    expect(scoreText('<root><item>1</item></root>')).toBeGreaterThan(scoreText('root item 1'));
  });

  it('punishes noise', () => {
    expect(scoreText('\u0000\u0001\u0002\u0003\u0004\u0005\u0006\u0007abc')).toBeLessThan(20);
  });

  it('does not let a half-printable blob outrank real text', () => {
    const blob = 'q#\u0007\u001f~}|{`';
    expect(scoreText(blob)).toBeLessThan(scoreText('the quick brown fox'));
  });

  it('gives zero for nothing', () => {
    expect(scoreText('')).toBe(0);
  });

  it('treats accented text as text', () => {
    expect(scoreText('șirul de caractere românesc')).toBeGreaterThan(70);
  });
});

describe('scoreBytes', () => {
  it('trusts a PNG header', () => {
    expect(scoreBytes(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe(96);
  });

  it('trusts a gzip header', () => {
    expect(scoreBytes(bytes(0x1f, 0x8b, 0x08, 0x00))).toBe(96);
  });

  it('trusts a PDF header', () => {
    expect(magicOf(new TextEncoder().encode('%PDF-1.7'))).toBe('PDF');
  });

  it('rates invalid UTF-8 near zero', () => {
    expect(scoreBytes(bytes(0xff, 0xfe, 0x00, 0x81))).toBeLessThan(10);
  });

  it('gives zero for empty input', () => {
    expect(scoreBytes(new Uint8Array())).toBe(0);
  });
});
