import { encodeText, fingerprint, previewOf, sameBytes, toHex, tryText } from './bytes.js';
import { decoders } from './decoders/index.js';
import { recognise } from './formats.js';
import { scoreBytes, looksEncoded } from './score.js';
import type {
  Alternative,
  Candidate,
  DecodeInput,
  ExploredPath,
  PeelOptions,
  PeelOutput,
  PeelResult,
  PeelStep,
} from './types.js';
import { PeelError } from './types.js';

const MARGIN = 3;

const LOW_CONFIDENCE_EXTRA = 4;

const DEFAULT_DEPTH = 10;
const DEFAULT_MAX_BYTES = 1024 * 1024;

const ENCODING_DECODERS = new Set(['Base64', 'Base64url', 'Base32', 'Base58', 'hex', 'binary']);

interface Scored {
  candidate: Candidate;
  score: number;
}

function orderCandidates(scored: readonly Scored[]): Scored[] {
  return [...scored].sort((a, b) => {
    const certain = Number(Boolean(b.candidate.certain)) - Number(Boolean(a.candidate.certain));
    if (certain !== 0) return certain;
    if (b.score !== a.score) return b.score - a.score;
    return b.candidate.confidence - a.candidate.confidence;
  });
}

function requiredGain(candidate: Candidate): number {
  return MARGIN + (candidate.confidence < 0.8 ? LOW_CONFIDENCE_EXTRA : 0);
}

function buildOutput(bytes: Uint8Array): PeelOutput {
  const recognition = recognise(bytes);
  const text = tryText(bytes);
  return {
    bytes,
    text,
    hex: toHex(bytes, 128),
    format: recognition?.label ?? null,
    pretty: recognition?.pretty ?? null,
    value: recognition?.value ?? null,
  };
}

const BRANCH_BUDGET = 12;
const BRANCH_WIDTH = 3;
const BRANCH_CONFIDENCE = 0.9;

interface Path {
  steps: PeelStep[];
  alternatives: Alternative[];
  bytes: Uint8Array;
  score: number;
  stoppedEarly: boolean;
  stopReason: string | null;
}

interface Walk {
  depth: number;
  all: boolean;
  budget: number;
  paths: ExploredPath[];
}

async function candidatesFor(bytes: Uint8Array): Promise<Scored[]> {
  const view: DecodeInput = { bytes, text: tryText(bytes) };
  const tried: Scored[] = [];
  for (const decoder of decoders) {
    try {
      if (!decoder.applies(view)) continue;
      const candidate = await decoder.decode(view);
      if (!candidate || candidate.bytes.length === 0) continue;
      if (sameBytes(candidate.bytes, bytes)) continue;
      tried.push({ candidate, score: scoreBytes(candidate.bytes) });
    } catch {
    }
  }
  return orderCandidates(tried);
}

function isAccepted(best: Scored, bytes: Uint8Array, currentScore: number): boolean {
  const gain = best.score - currentScore;

  const inputText = tryText(bytes);
  const candidateText = tryText(best.candidate.bytes);
  const unwrapping =
    best.candidate.confidence >= 0.8 &&
    ENCODING_DECODERS.has(best.candidate.decoder) &&
    inputText !== null &&
    candidateText !== null &&
    looksEncoded(inputText) &&
    looksEncoded(candidateText);

  return best.candidate.certain === true || gain >= requiredGain(best.candidate) || unwrapping;
}

async function walk(
  bytes: Uint8Array,
  currentScore: number,
  layer: number,
  seen: ReadonlySet<string>,
  chain: readonly string[],
  ctx: Walk
): Promise<Path> {
  const end = (stopReason: string | null, stoppedEarly = false): Path => {
    ctx.paths.push({ chain: [...chain], score: currentScore, chosen: false });
    return { steps: [], alternatives: [], bytes, score: currentScore, stoppedEarly, stopReason };
  };

  if (layer > ctx.depth) {
    return ctx.depth === 0 ? end(null) : end(`stopped at the ${ctx.depth}-layer cap`, true);
  }

  const ordered = await candidatesFor(bytes);
  if (ordered.length === 0) return end('nothing left to decode');

  const best = ordered[0] as Scored;
  const accepted = isAccepted(best, bytes, currentScore);

  const descend = async (item: Scored): Promise<Path> => {
    const next = new Set(seen);
    next.add(fingerprint(item.candidate.bytes));
    const rest = await walk(item.candidate.bytes, item.score, layer + 1, next, [...chain, item.candidate.decoder], ctx);
    const step: PeelStep = {
      layer,
      decoder: item.candidate.decoder,
      confidence: item.candidate.confidence,
      reason: item.candidate.reason,
      score: item.score,
      preview: previewOf(item.candidate.bytes),
    };
    return { ...rest, steps: [step, ...rest.steps] };
  };

  let path: Path;
  let taken: Scored | null = null;
  if (!accepted) {
    path = end(`best candidate (${best.candidate.decoder}) scored ${best.score} against ${currentScore}, not better enough`);
  } else if (seen.has(fingerprint(best.candidate.bytes))) {
    path = end('the chain looped back to something already seen', true);
  } else {
    path = await descend(best);
    taken = best;
  }

  for (const other of ordered.slice(0, BRANCH_WIDTH)) {
    if (other === taken || ctx.budget <= 0) continue;
    if (other.candidate.confidence < BRANCH_CONFIDENCE) continue;
    if (seen.has(fingerprint(other.candidate.bytes))) continue;
    ctx.budget--;
    const branch = await descend(other);
    if (branch.steps.length >= 2 && branch.score >= path.score + requiredGain(other.candidate)) {
      path = branch;
      taken = other;
    }
  }

  if (ctx.all) {
    const here = ordered.slice(0, 6).map((item) => ({
      layer,
      decoder: item.candidate.decoder,
      confidence: item.candidate.confidence,
      score: item.score,
      reason: item.candidate.reason,
      chosen: item === taken,
    }));
    path = { ...path, alternatives: [...here, ...path.alternatives] };
  }
  return path;
}

export async function peel(input: string | Uint8Array, options: PeelOptions = {}): Promise<PeelResult> {
  const depth = Math.max(0, Math.trunc(options.depth ?? DEFAULT_DEPTH));
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const all = options.all ?? false;

  const isText = typeof input === 'string';
  const start = isText ? encodeText(input) : input;

  if (start.length > maxBytes) {
    throw new PeelError(
      `input is ${start.length.toLocaleString('en-US')} bytes, over the ${maxBytes.toLocaleString('en-US')} byte cap`
    );
  }

  const originalText = isText ? (input as string) : tryText(start) ?? '';

  const ctx: Walk = { depth, all, budget: BRANCH_BUDGET, paths: [] };
  const path = await walk(start, scoreBytes(start), 1, new Set([fingerprint(start)]), [], ctx);
  const steps = path.steps;
  const bytes = path.bytes;

  const chosen = steps.map((step) => step.decoder).join('>');
  for (const explored of ctx.paths) explored.chosen = explored.chain.join('>') === chosen;

  const recognition = recognise(bytes);
  if (recognition) {
    steps.push({
      layer: steps.length + 1,
      decoder: recognition.label,
      confidence: 1,
      reason: recognition.reason,
      score: path.score,
      preview: recognition.pretty ? recognition.pretty.replace(/\s+/g, ' ').slice(0, 60) : previewOf(bytes),
      recognised: true,
    });
  }

  return {
    input: originalText.length > 200 ? `${originalText.slice(0, 200)}…` : originalText,
    inputBytes: start.length,
    steps,
    alternatives: path.alternatives,
    paths: all ? ctx.paths.sort((a, b) => b.score - a.score).slice(0, 8) : [],
    output: buildOutput(bytes),
    stoppedEarly: path.stoppedEarly,
    stopReason: path.stopReason,
  };
}

export { PeelError };
