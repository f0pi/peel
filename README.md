# peel

Decode anything, and see how it was done.

You give it a weird string, it figures out what it's encoded in, peels off one layer at a time and
tells you why it picked each step.

```console
$ peel "H4sIAAAAAAAC/6tWykvMTVWyUlAqS8wpTVWqBQAylVXcEQAAAA=="
Layer 1 Base64              99%  valid alphabet, correct padding
Layer 2 gzip               100%  magic bytes 1f 8b
Layer 3 JSON               100%  parses cleanly

Result:
{
  "name": "value"
}
```

Everything runs locally. No network calls, no files written, no runtime dependencies. It reads
from stdin too, including raw binary:

```console
$ cat capture.gz | peel
$ curl -s https://example.com/token | peel --json | jq .value
```

If you pipe in a whole file (a log, some YAML, a JSON response) it looks for the encoded bits inside:

```console
$ kubectl get secret db -o yaml | peel
Found 2 encoded values:

line 4    username  Base64  → admin
line 5    password  Base64  → hunter2-correct-horse
```

It also does the usual CTF ciphers, even when they're wrapped in something else:

```console
$ peel "Zrrg zr ng abba"
Layer 1 ROT13               80%  letters shifted by 13 and the result reads as English

$ peel "0fn56Lzx+bz+5bzo9Pm88/D4vP7u9fj7+bz96Lzx9fjy9fv06A=="
Layer 1 Base64              99%  valid alphabet, correct padding
Layer 2 XOR                 70%  single-byte key 0x9c gives English
```

## Install

```console
npm i -g peel-cli
```

or try it without installing:

```console
npx peel-cli "SGVsbG8sIHdvcmxkIQ=="
```

(`peel` was already taken on npm, so the package is `peel-cli`. The command is still `peel`.)

Don't have Node? Grab an executable for Windows, macOS or Linux from the
[releases page](../../releases). There's a `SHA256SUMS` file next to them if you want to check
the download.

## Usage

Run `peel` on its own and you get a prompt. Paste something, hit enter, paste the next thing.

```console
$ peel
peel› SGVsbG8sIHdvcmxkIQ==

Layer 1 Base64              99%  valid alphabet, correct padding

Result:
Hello, world!

peel›
```

Inside the prompt, `:all` shows more detail, `:json` switches to JSON, and `exit` (or Ctrl+C)
quits. Double-clicking the downloaded executable opens the same prompt.

Other ways to use it:

```
peel "<string>"        decode one string
echo ... | peel        read from stdin
peel --json "..."      JSON output, for scripts
peel --all "..."       show every candidate and the paths it tried
peel --scan            look for encoded values inside a bigger text
peel --depth 3         stop after 3 layers (default is 10)
peel --no-color        no colours (NO_COLOR works too)
```

Exit code is 0 normally, 1 if the input was rejected (too big), 2 for bad arguments.

## What it knows

Decoders:

- Base64, Base64url, Base32, Base58, hex, binary
- URL encoding, HTML entities, `\u` / `\x` escapes, quoted-printable
- gzip, zlib, raw deflate
- PEM blocks
- ROT13, Caesar, Vigenère (it finds the key), single-byte XOR

Formats it recognises at the end:

- JWT (shows the claims and whether it's expired)
- JSON, Unix timestamps, UUIDs
- X.509 certificates (subject, issuer, expiry)
- private/public keys (just the type and size, it never prints the key)
- MessagePack, CBOR, protobuf (no schema needed)
- SAML, including the base64+deflate redirect version
- common file types by magic bytes (PNG, PDF, ZIP, ELF, ...)

## How it decides

Every decoder gets a go at the input. Each result gets a score for how much it looks like real
content: readable text, valid JSON, English words, a known binary format. Things that still look
encoded (like `SGVsbG8=`) get marked down, so the decoded `Hello` wins.

peel only goes a layer deeper when the result looks better, or when the evidence is a hard fact
like gzip magic bytes or a `%3D` escape. That's what stops it turning plain text into garbage.
`deadbeef` stays `deadbeef`, even though it's valid hex, base64 and base32 all at once.

Some layers look worse before they look better. Base64 of XOR'd bytes decodes to noise, and only
the XOR step gets you to English. So peel also tries a few other promising branches and switches
if one ends up clearly better. `--all` shows what it tried.

It caps itself at 10 layers, 1 MiB of input and 16 MiB per decompressed layer, so a gzip bomb
won't take your machine down.

## Development

```console
npm install
npm test
npm run build       # CLI into dist/
npm run build:bin   # standalone executable into build/ (needs Node 25.5+)
```

Besides the unit tests there's a corpus test (`test/corpus.test.ts`) that runs a few hundred
inputs, real encodings and plain text, and fails if accuracy drops below the numbers saved in
`test/fixtures/baseline.json`. Right now it gets the full chain right 90% of the time and almost
never decodes something it shouldn't.

To release, push a tag like `v0.2.0`. The release workflow runs the tests, publishes to npm (needs
an `NPM_TOKEN` secret) and attaches the executables to a GitHub release.

## Known issues

- A Windows path like `C:\x64\bin` gets read as a `\x64` escape.
- Random binary occasionally parses as protobuf (about 1 in 500).
- For a chain of PEM certificates, only the first one is decoded unless you use `--scan`.
- On Windows PowerShell you might get "running scripts is disabled" when typing `peel`. Use
  `peel.cmd`, or run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.
- The executables aren't code-signed, so Windows SmartScreen and macOS may warn the first time.
  On a Mac, right-click → Open.

## License

MIT
