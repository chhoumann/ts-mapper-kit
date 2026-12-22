# ts-mapper-kit

Conformance checks and a fuzzer for TypeScript 7.1 content mappers.

A content mapper is a program that turns a file TypeScript cannot read, such as a template or a Markdown page, into virtual TypeScript. It also returns a list of spans, which say which source text each piece came from. `tsc` and the language server start the mapper as a child process and talk JSON-RPC to it over stdio.

This kit starts your mapper the same way, sends it your sample files and hundreds of edits of them, and reports what is wrong with the replies. The mapper can be written in any language. The kit has no runtime dependencies.

This is what it prints about a mapper that exits when `{{` is never closed:

```
ERROR fuzz/crash (3 times)
  case 13 (sample-as-100k-line): mapper exited (code 1)
  shrunk input: "{{ u"
  rerun: ts-mapper-kit conform . --sample samples/page.tmpl --seed 1 --only fuzz --case 13
```

## Why the compiler is not enough

A verbatim span maps text position by position, an atom span maps it as one unit, and an alias span is an atom that names the same symbol with a different spelling.

TypeScript 7.1.2 rejects spans that overlap or are out of range, and verbatim spans whose text differs from the source. These bugs still reach your users:

| Bug in the mapper | What a user of TypeScript 7.1.2 sees |
| --- | --- |
| Byte offsets reported as UTF-16 on alias spans | An error after an emoji moves from column 14 to column 17 |
| Text located with `indexOf`, so a span points at the same word elsewhere | An IDE rename rewrites prose, misses the code, and the project stops compiling |
| Results cached by file name | The editor shows no error after an edit that adds one |
| A crash on half-typed input | One keystroke disables the mapper until the language server restarts |
| A slow regular expression on half-typed input | `tsc` hangs, because it has no time limit for `transform` |

Each row is a test in [`test/host.test.ts`](test/host.test.ts), run against the real compiler or language server.

## Quick start

You need Node 24 or newer. The package is not on npm yet, so build a tarball with pnpm:

```sh
git clone https://github.com/chhoumann/ts-mapper-kit.git
cd ts-mapper-kit
pnpm install
pnpm pack
```

The next commands assume that your mapper's package is in `my-mapper`, next to the clone. Install the tarball there, then run `conform` with one or more valid source files:

```sh
cd ../my-mapper
npm install --save-dev \
  ../ts-mapper-kit/chhoumann-ts-mapper-kit-0.1.0.tgz
npx ts-mapper-kit conform . \
  --sample samples/page.tmpl
```

The `.` is the directory of the `package.json` that declares the mapper to TypeScript:

```json
{
  "name": "my-mapper",
  "version": "0.0.1",
  "type": "module",
  "typescript": {
    "contentMapper": {
      "exec": ["node", "./mapper.js"],
      "extensions": [".tmpl"]
    }
  }
}
```

For the mapper that exits on an unclosed `{{`, the whole output is:

```
ok   handshake       4 assertions    410ms
ok   unicode        23 assertions    479ms
ok   spans           3 assertions    665ms
ok   rename          4 assertions    684ms
ok   determinism     6 assertions    809ms
ok   framing         1 assertions   1034ms
ok   stateful       56 assertions   3020ms
FAIL fuzz           16 assertions   7950ms

ERROR fuzz/crash (3 times)
  case 13 (sample-as-100k-line): mapper exited (code 1)
  shrunk input: "{{ u"
  rerun: ts-mapper-kit conform . --sample samples/page.tmpl --seed 1 --only fuzz --case 13

FAIL: 1 finding(s) for my-mapper (seed 1, 8438ms)
```

Put `npx` in front of the `rerun` command if you installed the kit locally, as above.

The samples decide the coverage. Use every syntax your mapper supports, and include some plain text that maps to nothing, which the `unicode` check needs.

## Checks

| Check | Requirement |
| --- | --- |
| `handshake` | The mapper answers `initialize` within TypeScript's 5 seconds, replies are valid, `closeProject` returns null, and the process exits when stdin closes |
| `framing` | A frame split in the middle of a multi-byte character decodes correctly |
| `spans` | Spans, diagnostics and directives follow the protocol, also with CRLF line endings and an emoji prefix |
| `unicode` | Replacing two unmapped letters or digits with an emoji moves no span |
| `rename` | After the edit an IDE rename would make, the mapper reads the new name in the same place |
| `determinism` | Repeated calls and fresh processes return the same result |
| `stateful` | 40 mixed edits over several files and two projects, then 16 requests at once, match a fresh process |
| `fuzz` | Hostile input gets a valid reply, and a valid file still transforms correctly afterwards |

A check prints `skip` instead of `ok` if the samples gave it nothing to test. Add a sample that covers more syntax.

### Errors and warnings

An error is something no correct mapper should do. Two findings are warnings, because the kit cannot be sure:

- `span-cuts-word`: a span maps a whole word to part of a source word. This is how a constant off-by-one shows up.
- `not-exercised`: no sample had text for the `unicode` check. Add one with two ASCII letters or digits in a row that no span covers, such as a comment or prose.

`--strict` fails on both. Use it in CI if your mapper passes, but look for `skip` in the output first, because a skipped check does not fail a strict run. If the samples are only prose, for example, `rename` has nothing to test and the run still passes.

### Fuzzing

Each sample gets 36 fixed cases, such as an empty file, a NUL character, CR-only line endings, 100,000-character lines and unclosed delimiters. Then come 200 random edits, spread over the samples. After each valid reply, the kit sends the first sample again, because a bad input can also break the mapper for the files that come after it.

The same seed and samples give the same cases, so the `rerun` command of a finding sends the same input again. The kit shrinks the first input that breaks each rule, and it stops fuzzing after three cases that crash the mapper, hang it or corrupt its output stream.

## Record and replay

`proxy` records what TypeScript and your mapper say to each other, and `replay` sends a recording to the mapper again. `conform --out <dir>` saves the requests behind each finding in the same format.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/architecture-light.svg">
  <img src="docs/architecture-light.svg" width="520" alt="conform sends samples to your mapper and saves sessions with --out. proxy sits between TypeScript and your mapper and records a session. replay sends a session to your mapper.">
</picture>
</p>

To record, put the proxy in front of the command in the mapper's `package.json`. TypeScript runs `exec` in the mapper's own directory. Use an absolute path for the session file, which must end in `.jsonl`:

```json
"exec": [
  "node",
  "./node_modules/@chhoumann/ts-mapper-kit/dist/cli.js",
  "proxy",
  "/tmp/session.jsonl",
  "node",
  "./mapper.js"
]
```

Then install the mapper in a project by its path:

```sh
npm install ../my-mapper
```

This links the directory, so the proxy finds the kit in the mapper's own `node_modules`. A tarball from `npm pack` does not work here. It leaves out the mapper's dev dependencies, and TypeScript stops with error TS18099.

Name the mapper in the project's `tsconfig.json`:

```json
{
  "compilerOptions": {
    "strict": true,
    "noEmit": true
  },
  "include": ["src"],
  "contentMappers": [
    { "package": "my-mapper" }
  ]
}
```

Run `tsc --runExternalCode`, or open the project in an editor that starts the language server with the `runExternalCode` initialization option. Each start of the mapper overwrites the recording.

Take the proxy out of `exec` again and replay:

```sh
npx ts-mapper-kit replay . /tmp/session.jsonl
npx ts-mapper-kit replay . /tmp/session.jsonl \
  --no-compare --mutations 20
```

The first command requires every reply to equal the recorded one. The second only requires valid replies, and also sends 20 mutations of each file.

A session from `conform --out` has no recorded replies, so its replay only checks that replies are valid. It does not repeat the check that found the bug, and it can pass on a mapper that still has it. To confirm a fix, use the `rerun` command.

A recording contains the full text of your files. To share one, replace your project path in it with `$ROOT`, and choose another with `--root` when you replay.

## CLI

```
ts-mapper-kit conform <mapper-package> --sample <file> [--sample <file>...] [flags]
ts-mapper-kit replay <mapper-package> <session.jsonl> [flags]
ts-mapper-kit proxy <session.jsonl> <command> [args...]
```

| Flag&nbsp;of&nbsp;`conform` | Meaning |
| --- | --- |
| `--sample` | Path of a valid source file. Repeat the flag for each file |
| `--seed` | Number. Same seed, same inputs. Default 1 |
| `--cases` | Number of random fuzz cases, on top of the fixed ones. Default 200 |
| `--strict` | Fail on warnings too |
| `--only` | Name of the one check to run, from the [Checks](#checks) table |
| `--case` | Number of the one fuzz case to run. No other check runs |
| `--options` | Mapper options as JSON, as `tsconfig.json` would pass them |
| `--timeout` | Limit for one reply in milliseconds. Default 5000 |
| `--out` | Directory for sessions with the requests behind each finding |

| Flag&nbsp;of&nbsp;`replay` | Meaning |
| --- | --- |
| `--root` | Path that replaces `$ROOT` in the session. Default `/project` |
| `--no-compare` | Accept any valid reply, not only the recorded one |
| `--mutations` | Number of mutations of each file to send as well. Default 0 |
| `--seed` | Number. Same seed, same mutations. Default 1 |
| `--timeout` | Limit for one reply in milliseconds. Default 5000 |

The time limit starts again after each reply, so a mapper that works through a queue gets the full limit for every request. Raise the limit if your mapper is slow. The 5 seconds that `handshake` allows for `initialize` stay the same, because that limit is TypeScript's own.

`conform` and `replay` have three exit codes:

- 0: nothing failed.
- 1: the mapper failed. This includes a mapper command that does not exist.
- 2: the kit could not test the mapper, for example because of a bad flag, a sample with an extension the mapper does not declare, or options the mapper rejects.

`proxy` passes on the mapper's exit code. It exits with 1 if a signal killed the mapper, and with 2 if its own arguments are wrong or the command does not exist.

## API

```ts
import { readFileSync } from "node:fs";
import {
  conform,
  loadManifest,
} from "@chhoumann/ts-mapper-kit";

const file = "samples/page.tmpl";
const content = readFileSync(file, "utf8");
const report = await conform({
  manifest: loadManifest("."),
  samples: [{ name: "page.tmpl", content }],
  strict: true,
});
for (const { check, rule, message } of report.findings) {
  console.error(`${check}/${rule}: ${message}`);
}
process.exitCode = report.ok ? 0 : 1;
```

`seed`, `cases`, `strict`, `only`, `case` and `options` match the flags. `--timeout` is `timeoutMs`. `conform` and `loadManifest` throw if the call or the package is invalid.

A finding's `check` and `rule` form a stable code such as `fuzz/crash`, and the `Rule` type lists every rule. `writeSession` saves a finding's `transcript` as a session for `replay`. This continues the example above:

```ts
import {
  readSession,
  replay,
  writeSession,
} from "@chhoumann/ts-mapper-kit";

for (const [n, finding] of report.findings.entries()) {
  writeSession(`finding-${n}.jsonl`, finding.transcript);
}

const session = readSession("/tmp/session.jsonl");
const { problems } = await replay(loadManifest("."), session, {
  compare: false,
  mutations: 20,
});
```

`replay` also takes `seed` and `timeoutMs`. The other exports are `runWireProxy`, which is the `proxy` command, and `checkNames`, the list of checks.

## How the checks are tested

The test suite has three correct mappers and nine mutants, which are mappers with one deliberate bug each. Each bug must be found by one named check running alone.

<details>
<summary>The nine mutants</summary>

| Mutant | Bug | Found by |
| --- | --- | --- |
| `utf8-offsets` | Byte offsets reported as UTF-16 | `spans` |
| `utf8-alias-offsets` | The same, on alias spans only | `unicode` |
| `rename-first-occurrence` | Text located with `indexOf` | `rename` |
| `overwide-verbatim` | Verbatim spans include the `{{` and `}}` | `spans` |
| `alias-off-by-one` | Alias spans are one character late | `spans` |
| `state-leak` | Results cached by file name | `stateful` |
| `chunk-decode` | Each stdin chunk decoded on its own | `framing` |
| `crash-unclosed` | Exits on an unclosed `{{` | `fuzz` |
| `hang-unclosed` | Regular expression backtracks on an unclosed `{{` | `fuzz` |

</details>

`alias-off-by-one` gives a warning, so it fails only with `--strict`. The other eight fail by default. The correct mappers pass with `--strict` for seeds 1 to 10.

## Limits

- `ts-mapper-kit` is tested against TypeScript 7.1.2 on Linux. The protocol rules are the ones that version applies.
- The virtual TypeScript is never compiled, so a passing run does not mean that the generated code type-checks.
- No check knows what an alias or atom span should point at. A wrong one is only caught if it breaks a rule, cuts a word or moves with the encoding.
- `rename` tries up to 40 identifiers per sample.
- Syntax that no sample uses is only reached by chance.

## Development

`pnpm check` builds the kit, then runs the type checker, the linters and the tests. [`AGENTS.md`](AGENTS.md) describes the layout and the rules for a new check.

## License

[MIT](LICENSE)
