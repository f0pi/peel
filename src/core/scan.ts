import { previewOf } from './bytes.js';
import { peel } from './peel.js';
import type { PeelResult } from './types.js';

export interface Finding {
  line: number;
  key: string | null;
  token: string;
  chain: string[];
  preview: string;
  result: PeelResult;
}

const PEM = /-----BEGIN [A-Z0-9 ]+-----[\s\S]+?-----END [A-Z0-9 ]+-----/g;
const TOKEN = /[A-Za-z0-9+/=_\-.%]{8,}/g;
const KEY_BEFORE = /["']?([A-Za-z_][\w.-]*)["']?\s*[:=]\s*["']?$/;
const OBVIOUSLY_PLAIN = /^(?:[A-Za-z][a-z]+|[\w.-]*\/[\w./-]*|[\d.]+)$/;

const MAX_TOKENS = 2000;

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function isFinding(result: PeelResult): boolean {
  return result.steps.some((step) => !step.recognised) || result.steps.some((step) => step.decoder === 'JWT');
}

export async function scan(text: string): Promise<Finding[]> {
  const spots: { index: number; token: string }[] = [];

  const withoutPem = text.replace(PEM, (block, index: number) => {
    spots.push({ index, token: block });
    return ' '.repeat(block.length);
  });
  for (const match of withoutPem.matchAll(TOKEN)) {
    const token = match[0].replace(/^[.\-=]+|[.\-]+$/g, '');
    if (token.length < 8 || OBVIOUSLY_PLAIN.test(token)) continue;
    spots.push({ index: (match.index as number) + match[0].indexOf(token), token });
  }
  spots.sort((a, b) => a.index - b.index);

  const findings: Finding[] = [];
  const peeled = new Map<string, PeelResult>();
  for (const { index, token } of spots) {
    let result = peeled.get(token);
    if (!result) {
      if (peeled.size >= MAX_TOKENS) break;
      result = await peel(token);
      peeled.set(token, result);
    }
    if (!isFinding(result)) continue;

    const lineStart = text.lastIndexOf('\n', index - 1) + 1;
    const key = KEY_BEFORE.exec(text.slice(lineStart, index))?.[1] ?? null;
    findings.push({
      line: lineAt(text, index),
      key,
      token,
      chain: result.steps.map((step) => step.decoder),
      preview: previewOf(result.output.bytes),
      result,
    });
  }
  return findings;
}
