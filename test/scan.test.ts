import { describe, expect, it } from 'vitest';
import { scan } from '../src/core/index';

const b64 = (text: string) => btoa(text);
const jwt = [
  b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).replace(/=+$/, ''),
  b64(JSON.stringify({ sub: '42', exp: 1000000000 })).replace(/=+$/, ''),
  'c2lnbmF0dXJl',
].join('.');

describe('scan', () => {
  it('finds the values in a Kubernetes secret, labelled by key', async () => {
    const yaml = [
      'apiVersion: v1',
      'kind: Secret',
      'metadata:',
      '  name: database-credentials',
      'data:',
      `  username: ${b64('admin')}`,
      `  password: ${b64('hunter2-correct-horse')}`,
    ].join('\n');

    const findings = await scan(yaml);

    expect(findings.map((f) => [f.line, f.key, f.preview])).toEqual([
      [6, 'username', 'admin'],
      [7, 'password', 'hunter2-correct-horse'],
    ]);
  });

  it('finds a JWT in a log line', async () => {
    const log = `2026-12-07T10:00:00Z INFO request ok\n2026-12-07T10:00:01Z WARN auth Authorization: Bearer ${jwt} rejected`;
    const findings = await scan(log);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.line).toBe(2);
    expect(findings[0]?.chain).toEqual(['JWT']);
  });

  it('finds a base64 field in minified JSON', async () => {
    const json = JSON.stringify({ id: 7, payload: b64('{"admin":true}'), note: 'plain words here' });
    const findings = await scan(json);

    expect(findings.map((f) => f.key)).toEqual(['payload']);
    expect(findings[0]?.chain).toEqual(['Base64', 'JSON']);
  });

  it('finds nothing in ordinary prose and paths', async () => {
    const text = [
      'The deployment finished without errors after the configuration was reloaded.',
      'Binaries live in /usr/local/bin/peel and logs in /var/log/peel/peel.log.',
      'Version 1.2.3 shipped on 2026-12-07 with 42 fixes.',
    ].join('\n');
    expect(await scan(text)).toEqual([]);
  });
});

describe('base64 padding at a line end', () => {
  it('is not mistaken for a quoted-printable soft break', async () => {
    const { peel } = await import('../src/core/index');
    const yaml = `data:\n  username: ${btoa('admin')}\n  password: ${btoa('hunter2')}\n`;
    const result = await peel(yaml);
    expect(result.steps.some((step) => step.decoder === 'quoted-printable')).toBe(false);
  });
});
