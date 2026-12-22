#!/usr/bin/env node
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { checkNames, conform, loadManifest, readSession, replay, runWireProxy, writeSession, type CheckName, type Finding } from "./index.ts";

const USAGE = `Usage:
  ts-mapper-kit conform <mapper-package> --sample <file>... [--seed 1] [--cases 200] [--strict] [--timeout 2000]
                        [--only ${checkNames.join("|")}]
                        [--case <n>] [--options <json>] [--out <dir>]
  ts-mapper-kit replay <mapper-package> <session.jsonl> [--root /project] [--no-compare] [--mutations 0] [--seed 1] [--timeout 2000]
  ts-mapper-kit proxy <session.jsonl> <command> [args...]`;

class UsageError extends Error {}

const [name, ...rest] = process.argv.slice(2);
const commands: Record<string, (args: string[]) => Promise<number>> = { conform: runConform, replay: runReplay, proxy: runProxy };
try {
  if (name === "--help" || name === "-h") console.log(USAGE);
  else if (!name || !Object.hasOwn(commands, name)) throw new UsageError(name ? `unknown command "${name}"` : "missing command");
  else process.exitCode = await commands[name](rest);
} catch (error) {
  const usage = error instanceof UsageError || (error as NodeJS.ErrnoException).code?.startsWith("ERR_PARSE_ARGS");
  console.error(`ts-mapper-kit: ${(error as Error).message}${usage ? `\n\n${USAGE}` : ""}`);
  process.exitCode = 2;
}

function integer(flag: string, value: string): number {
  if (!/^\d+$/.test(value)) throw new UsageError(`--${flag} needs a non-negative integer, got "${value}"`);
  return Number(value);
}

async function runConform(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      sample: { type: "string", multiple: true, default: [] },
      seed: { type: "string", default: "1" },
      cases: { type: "string", default: "200" },
      timeout: { type: "string", default: "2000" },
      options: { type: "string" },
      only: { type: "string" },
      case: { type: "string" },
      strict: { type: "boolean", default: false },
      out: { type: "string" },
    },
  });
  const [mapper, ...extra] = positionals;
  if (!mapper || extra.length || !values.sample.length) throw new UsageError("conform needs one mapper package and at least one --sample");
  if (values.only !== undefined && !checkNames.includes(values.only as CheckName)) throw new UsageError(`unknown check "${values.only}"`);

  const manifest = loadManifest(mapper);
  const decoder = new TextDecoder(); // drops a byte order mark, as the host does
  const started = performance.now();
  const report = await conform({
    manifest,
    samples: values.sample.map((file) => ({ name: basename(file), content: decoder.decode(readFileSync(file)) })),
    seed: integer("seed", values.seed),
    cases: integer("cases", values.cases),
    timeoutMs: integer("timeout", values.timeout),
    options: values.options === undefined ? undefined : JSON.parse(values.options),
    only: values.only as CheckName | undefined,
    onlyCase: values.case === undefined ? undefined : integer("case", values.case),
    strict: values.strict,
  });

  for (const [check, { ms, assertions }] of Object.entries(report.stats)) {
    const failed = report.findings.some((f) => f.check === check && f.level === "error");
    console.log(`${failed ? "FAIL" : "ok  "} ${check.padEnd(12)} ${String(assertions).padStart(4)} assertions ${String(ms).padStart(6)}ms`);
  }
  const rerun = (f: Finding) => [
    "ts-mapper-kit conform", mapper, ...values.sample.flatMap((s) => ["--sample", s]), "--seed", values.seed,
    ...(values.options === undefined ? [] : ["--options", values.options]), "--only", f.check, ...(f.check === "fuzz" && f.case !== undefined ? ["--case", String(f.case)] : []),
  ].map((arg, i) => (i === 0 || /^[\w./:@=-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`)).join(" ");
  for (const [n, f] of report.findings.entries()) {
    console.log(`\n${f.level.toUpperCase()} ${f.check}/${f.rule}${f.count > 1 ? ` (${f.count} times)` : ""}\n  ${f.message}`);
    if (f.input !== undefined && f.check === "fuzz") console.log(`  shrunk input: ${JSON.stringify(f.input.slice(0, 200))}`);
    console.log(`  rerun: ${rerun(f)}`);
    if (values.out && f.transcript.length) {
      mkdirSync(values.out, { recursive: true });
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
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      root: { type: "string" },
      "no-compare": { type: "boolean", default: false },
      mutations: { type: "string", default: "0" },
      seed: { type: "string", default: "1" },
      timeout: { type: "string", default: "2000" },
    },
  });
  const [mapper, session, ...extra] = positionals;
  if (!mapper || !session || extra.length) throw new UsageError("replay needs one mapper package and one session file");
  const { requests, problems } = await replay(loadManifest(mapper), readSession(session, values.root), {
    compare: !values["no-compare"],
    mutations: integer("mutations", values.mutations),
    seed: integer("seed", values.seed),
    timeoutMs: integer("timeout", values.timeout),
  });
  for (const problem of problems) console.log(`  ${problem}`);
  console.log(`${problems.length ? `FAIL: ${problems.length} problem(s)` : "PASS"} in ${requests} replayed requests`);
  return problems.length ? 1 : 0;
}

async function runProxy([session, command, ...args]: string[]): Promise<number> {
  if (!session || !command) throw new UsageError("proxy needs a session file and the mapper command");
  process.exit(await runWireProxy(session, command, args)); // stdin may still be open, which would keep Node alive
}
