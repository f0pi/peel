import { peel } from '../core/peel.js';
import { scan } from '../core/scan.js';
import type { Finding } from '../core/scan.js';
import type { PeelResult } from '../core/types.js';
import { tryText } from '../core/bytes.js';

interface CliOptions {
  input: string | null;
  json: boolean;
  all: boolean;
  scan: boolean;
  depth: number;
  help: boolean;
  version: boolean;
}

const HELP = `peel - decode stuff and see how it was done

Usage
  peel                       open an interactive prompt
  peel "<string>"            peel a string from the command line
  echo "<string>" | peel     or read it from stdin
  cat app.log | peel         find and peel every encoded value inside a text
  peel --json "<string>"     machine-readable output

Options
  --json            print a JSON document instead of the human report
  --all             show every candidate and the best paths explored
  --scan            look for encoded values inside the text instead of
                    peeling it whole (automatic when the whole text
                    does not decode)
  --depth <n>       maximum layers to peel (default 10)
  --no-color        disable colour even on a terminal
  -h, --help        show this text
  -v, --version     print the version

Exit codes
  0  decoded, or nothing to decode
  1  bad input (too large)
  2  usage error
`;

const useColor = (): boolean => Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code: string, text: string): string => (useColor() ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = (text: string): string => paint('1', text);
const dim = (text: string): string => paint('2', text);

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    input: null,
    json: false,
    all: false,
    scan: false,
    depth: 10,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;

    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--all') {
      options.all = true;
    } else if (arg === '--scan') {
      options.scan = true;
    } else if (arg === '--no-color') {
      process.env.NO_COLOR = '1';
    } else if (arg === '-h' || arg === '--help') {
      options.help = true;
    } else if (arg === '-v' || arg === '--version') {
      options.version = true;
    } else if (arg === '--depth') {
      const value = argv[++i];
      if (value === undefined) throw new UsageError('--depth needs a number');
      options.depth = Number(value);
    } else if (arg.startsWith('--depth=')) {
      options.depth = Number(arg.slice('--depth='.length));
    } else if (arg.startsWith('-') && arg !== '-') {
      throw new UsageError(`unknown option "${arg}"`);
    } else if (options.input === null) {
      options.input = arg;
    } else {
      throw new UsageError('only one string can be peeled at a time; quote it');
    }
  }

  if (!Number.isFinite(options.depth) || options.depth < 0) {
    throw new UsageError('--depth must be a positive number');
  }
  return options;
}

class UsageError extends Error {}

async function readStdin(): Promise<string | Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  const bytes = new Uint8Array(Buffer.concat(chunks));
  return tryText(bytes)?.replace(/\r?\n$/, '') ?? bytes;
}

function confidenceText(value: number): string {
  const percent = Math.round(value * 100);
  return `${String(percent).padStart(3)}%`;
}

function renderHuman(result: PeelResult, showAll: boolean): string {
  const lines: string[] = [];

  if (result.steps.length === 0) {
    lines.push(dim('No encoding detected.'));
    lines.push('');
    lines.push(bold('Result:'));
    lines.push(printValue(result));
    return lines.join('\n');
  }

  for (const step of result.steps) {
    const label = `Layer ${step.layer}`.padEnd(8);
    const decoder = step.decoder.padEnd(19);
    lines.push(`${dim(label)}${bold(decoder)}${dim(confidenceText(step.confidence))}  ${step.reason}`);
  }

  if (showAll && result.alternatives.length > 0) {
    lines.push('');
    lines.push(bold('Considered'));
    let currentLayer = -1;
    for (const alternative of result.alternatives) {
      if (alternative.layer !== currentLayer) {
        currentLayer = alternative.layer;
        lines.push(`  ${dim(`layer ${currentLayer}`)}`);
      }
      const marker = alternative.chosen ? paint('32', '✓') : dim('·');
      lines.push(
        `  ${marker} ${alternative.decoder.padEnd(19)}${dim(confidenceText(alternative.confidence))} score ${String(
          alternative.score
        ).padStart(3)}  ${dim(alternative.reason)}`
      );
    }
  }

  if (showAll && result.paths.length > 1) {
    lines.push('');
    lines.push(bold('Paths explored'));
    for (const path of result.paths) {
      const marker = path.chosen ? paint('32', '✓') : dim('·');
      lines.push(`  ${marker} score ${String(path.score).padStart(3)}  ${path.chain.join(' → ') || dim('(stop here)')}`);
    }
  }

  lines.push('');
  lines.push(bold('Result:'));
  lines.push(printValue(result));

  if (result.output.format) {
    lines.push('');
    lines.push(dim(`${result.output.format} · ${result.output.bytes.length} bytes`));
  }

  if (result.stoppedEarly && result.stopReason) {
    lines.push(dim(`Stopped early: ${result.stopReason}`));
  }

  return lines.join('\n');
}

function printValue(result: PeelResult): string {
  const { pretty, text, bytes } = result.output;
  if (pretty !== null) return pretty;
  if (text !== null) {
    const trimmed = text.replace(/\n$/, '');
    return trimmed.length > 4000 ? `${trimmed.slice(0, 4000)}\n… ${bytes.length} bytes total` : trimmed;
  }
  const head = Array.from(bytes.slice(0, 64))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join(' ');
  return `${head}${bytes.length > 64 ? ' …' : ''}\n${dim(`${bytes.length} bytes of binary`)}`;
}

function renderFindings(findings: readonly Finding[]): string {
  if (findings.length === 0) return dim('No encoded values found.');
  const lines = [bold(`Found ${findings.length} encoded value${findings.length === 1 ? '' : 's'}:`), ''];
  const keyWidth = Math.min(24, Math.max(...findings.map((f) => (f.key ?? '').length)));
  for (const finding of findings) {
    const where = dim(`line ${finding.line}`.padEnd(9));
    const key = bold((finding.key ?? '').padEnd(keyWidth));
    lines.push(`${where} ${key}  ${finding.chain.join(' → ')}  ${dim('→')} ${finding.preview}`);
  }
  return lines.join('\n');
}

function findingsJson(findings: readonly Finding[]): string {
  return JSON.stringify(
    {
      findings: findings.map((finding) => ({
        line: finding.line,
        key: finding.key,
        token: finding.token,
        chain: finding.chain,
        text: finding.result.output.text,
        value: finding.result.output.value,
      })),
    },
    null,
    2
  );
}

function renderJson(result: PeelResult, input: string): string {
  const document = {
    input,
    inputBytes: result.inputBytes,
    steps: result.steps.map((step) => ({
      layer: step.layer,
      decoder: step.decoder,
      confidence: step.confidence,
      reason: step.reason,
      score: step.score,
    })),
    alternatives: result.alternatives,
    paths: result.paths,
    format: result.output.format,
    text: result.output.text,
    hex: result.output.hex,
    pretty: result.output.pretty,
    value: result.output.value,
    stoppedEarly: result.stoppedEarly,
    stopReason: result.stopReason,
  };
  return JSON.stringify(document, null, 2);
}

async function main(): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n\n${HELP}`);
      return 2;
    }
    throw error;
  }

  if (options.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (options.version) {
    process.stdout.write('0.2.0\n');
    return 0;
  }

  let input: string | Uint8Array | null = options.input;
  if (input === null) {
    if (process.stdin.isTTY) return interactive(options);
    input = await readStdin();
  }

  if (input.length === 0) {
    process.stderr.write('nothing to peel\n');
    return 2;
  }

  try {
    process.stdout.write(`${await render(input, options)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 1;
  }
}

async function render(input: string | Uint8Array, options: CliOptions): Promise<string> {
  if (typeof input === 'string') {
    const whole = options.scan ? null : await peel(input, { depth: options.depth, all: options.all });
    const isDocument = /\s/.test(input.trim()) || whole?.output.format === 'JSON';
    if (whole === null || (isDocument && !whole.steps.some((step) => !step.recognised))) {
      const findings = await scan(input);
      if (findings.length > 0 || options.scan) return options.json ? findingsJson(findings) : renderFindings(findings);
    }
    if (whole) return options.json ? renderJson(whole, whole.input) : renderHuman(whole, options.all);
  }
  const result = await peel(input, { depth: options.depth, all: options.all });
  return options.json ? renderJson(result, result.input) : renderHuman(result, options.all);
}

const INTERACTIVE_HELP = `Paste anything encoded and press Enter.
  :all    toggle every candidate and the paths explored
  :json   toggle JSON output
  :help   show this
  exit    quit (or Ctrl+C)`;

async function interactive(options: CliOptions): Promise<number> {
  const { createInterface } = await import('node:readline');
  const prompt = createInterface({ input: process.stdin, output: process.stdout, prompt: paint('36', 'peel› ') });
  let closed = false;
  prompt.on('close', () => (closed = true));
  prompt.on('SIGINT', () => prompt.close());
  const say = (text: string) => process.stdout.write(`${text}\n\n`);

  say(`${bold('peel')} ${dim('0.2.0')}\n${dim(INTERACTIVE_HELP)}`);
  prompt.prompt();
  for await (const raw of prompt) {
    const line = raw.trim();
    if (line === 'exit' || line === 'quit' || line === ':q') break;
    if (line === ':help') say(INTERACTIVE_HELP);
    else if (line === ':all' || line === ':json') {
      const key = line === ':all' ? 'all' : 'json';
      options[key] = !options[key];
      say(dim(`${key} ${options[key] ? 'on' : 'off'}`));
    } else if (line !== '') {
      try {
        say(`\n${await render(line, options)}`);
      } catch (error) {
        say(paint('31', (error as Error).message));
      }
    }
    if (!closed) prompt.prompt();
  }
  prompt.close();
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  }
);
