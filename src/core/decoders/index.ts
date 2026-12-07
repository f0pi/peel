import type { Decoder } from '../types.js';
import { compressionDecoders } from './compression.js';
import { encodingDecoders } from './encodings.js';
import { textDecoders } from './text.js';
import { cipherDecoders } from './ciphers.js';

export const decoders: readonly Decoder[] = [
  ...compressionDecoders,
  ...encodingDecoders,
  ...textDecoders,
  ...cipherDecoders,
];

export { compressionDecoders, encodingDecoders, textDecoders, cipherDecoders };
