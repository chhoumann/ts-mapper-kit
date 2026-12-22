#!/usr/bin/env node
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { checkNames, conform, loadManifest, readSession, replay, runWireProxy, writeSession, type CheckName, type Finding } from "./index.ts";
import { parseJson, readText } from "./input.ts";

const USAGE = `Usage:
  ts-mapper-kit conform <mapper-package> --sample <file> [--sample <file>...] [flags]
  ts-mapper-kit replay <mapper-package> <session.jsonl> [flags]
  ts-mapper-kit proxy <session.jsonl> <command> [args...]

<mapper-package> is the directory of the package.json with the typescript.contentMapper field.

Flags of conform:
  --sample <file>   A valid source file. Repeat the flag for each file
  --seed <n>        Same seed, same inputs. Default 1
  --cases <n>       Random fuzz cases, on top of the fixed ones. Default 200
  --strict          Fail on warnings too
  --only <check>    Run one check: ${checkNames.join(", ")}
  --case <n>        Run one fuzz case, and no other check
  --options <json>  Mapper options, as tsconfig.json would pass them
  --timeout <ms>    Limit for one reply. Raise it for a slow mapper. Default 5000
  --out <dir>       Save the requests behind each finding as a session for replay

Flags of replay:
  --root <dir>      Replaces $ROOT in the session. Default /project
  --no-compare      Accept any valid reply, not only the recorded one
  --mutations <n>   Also send this many mutations of each file. Default 0
  --seed <n>        Same seed, same mutations. Default 1
  --timeout <ms>    Limit for one reply. Default 5000

Exit codes: 0 no failure, 1 the mapper failed, 2 the kit could not test it`;

class UsageError extends Error {}

const [name, ...rest] = process.argv.slice(2);
const isHelp = (arg: string | undefined) => arg === "--help" || arg === "-h";
const commands: Record<string, (args: string[]) => Promise<number>> = { conform: runConform, replay: runReplay, proxy: runProxy };
try {
  // Later arguments of proxy belong to the mapper command.
  if (isHelp(name) || isHelp(rest[0]) || (name !== "proxy" && rest.some(isHelp))) console.log(USAGE);
  else if (!name || !Object.hasOwn(commands, name)) throw new UsageError(name ? `unknown command "${name}"` : "missing command");
  else process.exitCode = await commands[name](rest);
} catch (error) {
  const usage = error instanceof UsageError || (error as NodeJS.ErrnoException).code?.startsWith("ERR_PARSE_ARGS");
  console.error(`ts-mapper-kit: ${(error as Error).message}${usage ? "\nRun ts-mapper-kit --help for usage." : ""}`);
  process.exitCode = 2;
}

/** Parses a command's flags. A repeated flag is an error unless it is a list, because only the last value would count. */
function parse<const T extends ParseArgsOptionsConfig>(args: string[], options: T) {
  const parsed = parseArgs({ args, allowPositionals: true, tokens: true, options });
  const flags = parsed.tokens.filter((token) => token.kind === "option").map((token) => token.name);
  const repeated = flags.find((flag, i) => !options[flag].multiple && flags.indexOf(flag) !== i);
  if (repeated) throw new UsageError(`--${repeated} was given more than once`);
  return parsed;
}

function integer(flag: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new UsageError(`--${flag} needs a non-negative integer, got "${value}"`);
  return Number(value);
}

async function runConform(args: string[]): Promise<number> {
  const { values, positionals } = parse(args, {
    sample: { type: "string", multiple: true, default: [] },
    seed: { type: "string", default: "1" },
    cases: { type: "string" },
    timeout: { type: "string" },
    options: { type: "string" },
    only: { type: "string" },
    case: { type: "string" },
    strict: { type: "boolean", default: false },
    out: { type: "string" },
  });
  const [mapper, ...extra] = positionals;
  if (!mapper) throw new UsageError("conform needs a mapper package");
  if (extra.length) throw new UsageError(`unexpected argument "${extra[0]}"; write --sample before each sample file`);
  if (!values.sample.length) throw new UsageError("conform needs at least one --sample <file>");

  const manifest = loadManifest(mapper);
  if (values.out) mkdirSync(values.out, { recursive: true });
  const started = performance.now();
  const report = await conform({
    manifest,
    samples: values.sample.map((file) => ({ name: basename(file), content: readText("sample", file) })),
    seed: integer("seed", values.seed),
    cases: integer("cases", values.cases),
    timeoutMs: integer("timeout", values.timeout),
    options: values.options === undefined ? undefined : parseJson("--options", values.options),
    only: values.only as CheckName | undefined,
    case: integer("case", values.case),
    strict: values.strict,
  });

  for (const [check, { ms, assertions }] of Object.entries(report.stats)) {
    const failed = report.findings.some((f) => f.check === check && f.level === "error");
    console.log(`${failed ? "FAIL" : assertions ? "ok  " : "skip"} ${check.padEnd(12)} ${String(assertions).padStart(4)} assertions ${String(ms).padStart(6)}ms`);
  }
  const rerun = (f: Finding) => [
    "ts-mapper-kit conform", mapper, ...values.sample.flatMap((s) => ["--sample", s]), "--seed", values.seed,
    ...(values.options === undefined ? [] : ["--options", values.options]), ...(values.timeout === undefined ? [] : ["--timeout", values.timeout]),
    ...(f.level === "warn" && values.strict ? ["--strict"] : []), "--only", f.check, ...(f.check === "fuzz" && f.case !== undefined ? ["--case", String(f.case)] : []),
  ].map((arg, i) => (i === 0 || /^[\w./:@=-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`)).join(" ");
  for (const [n, f] of report.findings.entries()) {
    console.log(`\n${f.level.toUpperCase()} ${f.check}/${f.rule}${f.count > 1 ? ` (${f.count} times)` : ""}\n  ${f.message}`);
    if (f.input !== undefined && f.check === "fuzz") console.log(`  shrunk input: ${JSON.stringify(f.input.slice(0, 200))}`);
    console.log(`  rerun: ${rerun(f)}`);
    if (values.out && f.transcript.length) {
      const file = join(values.out, `${n}-${f.check}-${f.rule}.jsonl`);
      writeSession(file, f.transcript);
      console.log(`  session: ${file}`);
    }
  }
  const failed = report.findings.filter((f) => values.strict || f.level === "error").length;
  console.log(`\n${report.ok ? "PASS" : `FAIL: ${failed} finding(s)`} for ${manifest.name} (seed ${values.seed}, ${Math.round(performance.now() - started)}ms)`);
  return report.ok ? 0 : 1;
}

async function runReplay(args: string[]): Promise<number> {
  const { values, positionals } = parse(args, {
    root: { type: "string" },
    "no-compare": { type: "boolean", default: false },
    mutations: { type: "string" },
    seed: { type: "string" },
    timeout: { type: "string" },
  });
  const [mapper, session, ...extra] = positionals;
  if (!mapper || !session || extra.length) throw new UsageError("replay needs one mapper package and one session file");
  const { requests, compared, problems } = await replay(loadManifest(mapper), readSession(session, values.root), {
    compare: !values["no-compare"],
    mutations: integer("mutations", values.mutations),
    seed: integer("seed", values.seed),
    timeoutMs: integer("timeout", values.timeout),
  });
  for (const problem of problems) console.log(`  ${problem}`);
  console.log(`${problems.length ? `FAIL: ${problems.length} problem(s)` : "PASS"} in ${requests} replayed requests, ${compared} compared with the recording`);
  return problems.length ? 1 : 0;
}

async function runProxy([session, command, ...args]: string[]): Promise<number> {
  if (!session || !command) throw new UsageError("proxy needs a session file and the mapper command");
  process.exit(await runWireProxy(session, command, args)); // stdin may still be open, which would keep Node alive
}
