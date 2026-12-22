# Contributor guide

Conformance checks and a fuzzer for TypeScript 7.1 content mappers. The README explains the behavior. This file covers working on the code.

## Commands

```sh
pnpm install
pnpm build                                   # src/ to dist/, JavaScript and declarations
pnpm check                                   # build, tsc, oxlint, knip, vitest. Must pass before a merge
pnpm vitest run test/cli.test.ts -t kills    # part of the suite. Build first, because the tests run dist/cli.js
pnpm build && pnpm record                    # record test/fixtures/sessions again from real tsc and LSP runs
```

## Layout

| Path | Contents |
| --- | --- |
| `src/index.ts` | The whole public API. Everything else is internal |
| `src/cli.ts` | Flags, output and exit codes. No checks live here |
| `src/conform.ts` | The checks and the fuzz loop with shrinking |
| `src/protocol.ts` | Protocol types and constants. A test compares them with the schema in `typescript` |
| `src/manifest.ts`, `src/input.ts` | Checks on the mapper package and on what a caller passes in |
| `src/validate.ts` | Protocol rules for one `openProject` or `transform` result |
| `src/corpus.ts` | Seeded random numbers, fixed hostile inputs, mutations |
| `src/client.ts`, `src/framing.ts` | One mapper process, driven as TypeScript drives it |
| `src/session.ts`, `src/proxy.ts` | Replay and recording |
| `test/mappers/` | Three correct mappers, and `mutants/` with one bug each |
| `test/host.test.ts` | What the bugs do in the real `tsc` and language server |

## Rules

- No runtime dependencies.
- An error must be a bug in any mapper. If a correct mapper could trigger it, make it a warning.
- An invalid call throws, and the CLI exits 2. It must never run fewer checks than the caller asked for.
- Send only input that TypeScript can send. For example, it decodes files first, so a mapper never sees a lone surrogate.
- A new check needs a mutant that only this check catches, and must pass `test/false-alarms.test.ts`.
- A time limit must count only the mapper's time, not the kit's.
- `typescript` is pinned to the version under test. To move it, change `package.json` and the list in `pnpm-workspace.yaml`, then record the sessions again.
