# ts-mapper-kit

Conformance checks and a fuzzer for TypeScript 7.1 content mappers.

A content mapper is a program that turns a non-TypeScript file (a template, a Markdown page, a spec) into virtual TypeScript, plus a list of spans that say which source text each piece came from. `tsc` and the language server start it as a child process and talk to it over stdio. This kit starts your mapper the same way, feeds it your sample files and thousands of edits of them, and reports what is wrong with the replies. It works on mappers written in any language.

## Why the compiler is not enough

TypeScript 7.1.2 checks that spans are in range, do not overlap, and that verbatim spans have identical text. It accepts all of these:

| Bug in the mapper | What a user of TypeScript 7.1.2 sees |
| --- | --- |
| Byte offsets reported as UTF-16 on alias spans | An error after an emoji moves from column 14 to column 17 |
| Text located with `indexOf`, so a span points at the same word elsewhere | An IDE rename rewrites prose, misses the code, and the project stops compiling |
| Results cached by file name | The editor shows no error after an edit that adds one |
| A crash on half-typed input | One keystroke disables the mapper until the language server restarts |
| A slow regular expression on half-typed input | `tsc` never returns, because it has no time limit for `transform` |

Each row is a test in [`test/host.test.ts`](test/host.test.ts), run against the real compiler or language server.

## Quick start

Needs Node 24 or newer. Point it at the package whose `package.json` has the `typescript.contentMapper` field, and give it valid sample files:

```sh
ts-mapper-kit conform ./my-mapper --sample docs/page.tmpl --sample docs/other.tmpl
```

```
FAIL fuzz           25 assertions   8390ms

ERROR fuzz/crash (3 times)
  case 15 (nested "{"): mapper exited (code 1)
  shrunk input: "{{"
  rerun: ts-mapper-kit conform ./my-mapper --sample docs/page.tmpl --sample docs/other.tmpl --seed 1 --only fuzz --case 15
```

The exit code is 0 if nothing failed, 1 if the mapper failed, and 2 if the kit could not test it, for example because of a bad flag, a sample with an extension the mapper does not declare, or options the mapper rejects.

The samples decide the coverage. Use every syntax your mapper supports, and include some plain text that maps to nothing, which the `unicode` check needs.

| Flag | Meaning |
| --- | --- |
| `--seed <n>` | Same seed, same inputs. Default 1 |
| `--cases <n>` | Random fuzz cases, on top of about 36 fixed ones per sample. Default 200 |
| `--strict` | Fail on warnings too |
| `--only <check>` | Run one check |
| `--case <n>` | Run one fuzz case, and no other check |
| `--options <json>` | Mapper options, as `tsconfig.json` would pass them |
| `--timeout <ms>` | Limit for one reply. Raise it for a slow mapper. Default 5000 |
| `--out <dir>` | Save the requests behind each finding as a session for `replay` |

## What it checks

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

### Strict mode

Errors come only from checks that a correct mapper should not fail. Two findings are warnings, because the kit cannot be sure:

- `span-cuts-word`: a span maps a whole word to part of a source word. This is how a constant off-by-one shows up.
- `not-exercised`: no sample had text for the `unicode` check. Add one with two ASCII letters or digits in a row that no span covers, such as a comment or prose.

`--strict` turns both into failures. Use it in CI if your mapper passes.

## Record and replay

`proxy` sits between TypeScript and a mapper and writes every message to a JSONL file. Put it in front of the command in the mapper's `package.json`, with an absolute path for the session:

```json
"exec": ["node", "./node_modules/@chhoumann/ts-mapper-kit/dist/cli.js", "proxy", "/tmp/session.jsonl", "node", "./mapper.js"]
```

The file name must end in `.jsonl`. Then run `tsc --runExternalCode` or use your editor. Each start of the mapper overwrites the file. Replay it against the mapper without the proxy:

```sh
ts-mapper-kit replay ./my-mapper /tmp/session.jsonl
ts-mapper-kit replay ./my-mapper /tmp/session.jsonl --no-compare --mutations 20
```

The first command requires every reply to equal the recorded one. The second only requires valid replies, and also sends 20 mutations of each file. A session saved by `--out` has no recorded replies, so its replay only checks that replies are valid.

To share a session, replace your project path in it with `$ROOT`, and choose another with `--root` when you replay.

## API

```ts
import { readFileSync } from "node:fs";
import { conform, loadManifest } from "@chhoumann/ts-mapper-kit";

const report = await conform({
  manifest: loadManifest("./my-mapper"),
  samples: [{ name: "page.tmpl", content: readFileSync("docs/page.tmpl", "utf8") }],
  strict: true,
});
if (!report.ok) console.error(report.findings);
```

Each finding has a `check` and a `rule`, which together form a stable code such as `fuzz/crash`. The `Rule` type lists every rule. `conform` and `loadManifest` throw if the call or the package is invalid.

`replay`, `readSession`, `writeSession`, `runWireProxy` and `checkNames` are exported too.

## Does it catch real bugs?

The test suite has three correct mappers and nine with one deliberate bug each. Every bug must be found by the named check running alone.

| Mutant | Found by | Default | `--strict` |
| --- | --- | --- | --- |
| `utf8-offsets` | `spans` | fails | fails |
| `utf8-alias-offsets` | `unicode` | fails | fails |
| `rename-first-occurrence` | `rename` | fails | fails |
| `overwide-verbatim` | `spans` | fails | fails |
| `state-leak` | `stateful` | fails | fails |
| `crash-unclosed` | `fuzz` | fails | fails |
| `hang-unclosed` | `fuzz` | fails | fails |
| `chunk-decode` | `framing` | fails | fails |
| `alias-off-by-one` | `spans` | warns | fails |

The correct mappers pass with `--strict` for seeds 1 to 10.

## Limits

- The kit cannot know what an alias or atom span should point at. It catches a wrong one only if the span breaks a rule, cuts a word or moves with the encoding.
- `rename` tries up to 40 identifiers per sample.
- Syntax that no sample uses is only reached by chance.
- It is tested against TypeScript 7.1.2 on Linux.

## License

MIT
