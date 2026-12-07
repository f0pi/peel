export interface Candidate {
  decoder: string;
  confidence: number;
  reason: string;
  bytes: Uint8Array;
  certain?: boolean;
}

export interface DecodeInput {
  bytes: Uint8Array;
  text: string | null;
}

export interface Decoder {
  name: string;
  applies(input: DecodeInput): boolean;
  decode(input: DecodeInput): Promise<Candidate | null> | Candidate | null;
}

export interface PeelStep {
  layer: number;
  decoder: string;
  confidence: number;
  reason: string;
  score: number;
  preview: string;
  recognised?: boolean;
}

export interface ExploredPath {
  chain: string[];
  score: number;
  chosen: boolean;
}

export interface Alternative {
  layer: number;
  decoder: string;
  confidence: number;
  score: number;
  reason: string;
  chosen: boolean;
}

export interface PeelOutput {
  bytes: Uint8Array;
  text: string | null;
  hex: string;
  format: string | null;
  pretty: string | null;
  value: unknown;
}

export interface PeelResult {
  input: string;
  inputBytes: number;
  steps: PeelStep[];
  alternatives: Alternative[];
  paths: ExploredPath[];
  output: PeelOutput;
  stoppedEarly: boolean;
  stopReason: string | null;
}

export interface PeelOptions {
  depth?: number;
  maxBytes?: number;
  all?: boolean;
}

export class PeelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PeelError';
  }
}
