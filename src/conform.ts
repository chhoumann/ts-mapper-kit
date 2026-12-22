import { setTimeout as sleep } from "node:timers/promises";
import type { Output, TransformResult } from "./protocol.ts";
import { INITIALIZE_TIMEOUT_MS, MapperClient, MapperFailure, type Manifest } from "./client.ts";
import { fixedCases, mutate, random } from "./corpus.ts";
import type { Message } from "./framing.ts";
import { isIdentifierPart, normalise, validate, type Encoding } from "./validate.ts";

export interface Sample {
  /** File name with the extension the mapper handles, for example "page.tmpl". */
  name: string;
  content: string;
}
export interface ConformOptions {
  manifest: Manifest;
  /** Valid source files. The kit derives every hostile input from them, so cover each syntax the mapper supports. */
  samples: Sample[];
  /** Same seed, same inputs. Default 1. */
  seed?: number;
  /** Random fuzz cases, on top of the fixed ones. Default 200. */
  cases?: number;
  /** Limit per request, except `initialize`, which has the host's own 5 seconds. Default 2000. */
  timeoutMs?: number;
  /** Mapper options, as tsconfig.json would pass them. */
  options?: unknown;
  /** Run a single check. */
  only?: CheckName;
  /** Run a single fuzz case. */
  onlyCase?: number;
  /** Fail on warnings too. */
  strict?: boolean;
}
export interface Finding {
  check: CheckName;
  level: "error" | "warn";
  rule: string;
  message: string;
  count: number;
  case?: number;
  /** The source text that triggers the finding. Shrunk for fuzz findings. */
  input?: string;
  /** Requests sent to the mapper up to the finding. Save them with `writeSession`. */
  transcript: Message[];
}
export interface Report {
  /** False if there is an error, or with `strict`, any finding. */
  ok: boolean;
  findings: Finding[];
  stats: Partial<Record<CheckName, { ms: number; assertions: number }>>;
}

interface Config extends Required<Pick<ConformOptions, "manifest" | "samples" | "seed" | "cases" | "timeoutMs">>, Pick<ConformOptions, "options" | "onlyCase"> {
  initializeTimeoutMs: number;
  live: Set<MapperClient>;
}

const PROJECT = "kit:0";
/** The checks after `handshake` run side by side, with about this many mapper processes at once. */
const PROCESSES = 16;
const show = (text: string, max = 160) => JSON.stringify(text.length > max ? `${text.slice(0, max)}...(${text.length} chars)` : text);

/** First difference between two results, for messages a mapper author can act on. */
function diff(a: any, b: any, path = "result"): string | undefined {
  if (Object.is(a, b)) return undefined;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return `${path}: ${show(String(JSON.stringify(a)), 80)} vs ${show(String(JSON.stringify(b)), 80)}`;
  const keys = [Object.keys(a), Object.keys(b)];
  for (const key of new Set(keys.flat())) {
    const found = diff(a[key], b[key], `${path}.${key}`);
    if (found) return found;
  }
  return keys[0].join() === keys[1].join() ? undefined : `${path}: key order ${keys[0]} vs ${keys[1]}`;
}

class Session {
  client: MapperClient;
  encoding: Encoding = "utf-16";
  constructor(config: Config) {
    this.client = new MapperClient(config.manifest, config.timeoutMs, config.initializeTimeoutMs, config.live);
  }
  static async open(config: Config): Promise<Session> {
    const session = new Session(config);
    const encoding = (await session.client.initialize())?.positionEncoding;
    if (encoding !== "utf-8" && encoding !== "utf-16") throw new MapperFailure("protocol", `initialize returned positionEncoding ${JSON.stringify(encoding)}`);
    session.encoding = encoding;
    await session.client.openProject(PROJECT, config.options);
    return session;
  }
  transform = (sample: Sample, project = PROJECT): Promise<TransformResult> => this.client.transform(project, `/project/${sample.name}`, sample.content);
}

type Add = (rule: string, message: string, extra?: { level?: "error" | "warn"; case?: number; input?: string; client?: MapperClient }) => void;
interface Context extends Config { add: Add; assert(): void }

async function once(config: Config, sample: Sample): Promise<TransformResult> {
  const session = await Session.open(config);
  try {
    return await session.transform(sample);
  } finally {
    session.client.kill();
  }
}

/** Greedy delta debugging: drop ever smaller chunks while the same rule still fails. */
async function shrink(config: Config, sample: Sample, rule: string): Promise<string> {
  const quick = { ...config, timeoutMs: Math.min(config.timeoutMs, 1000) };
  let session = await Session.open(quick);
  const fails = async (content: string) => {
    if (session.client.dead) session = await Session.open(quick);
    try {
      return validate(content, await session.transform({ ...sample, content }), session.encoding).some((i) => i.level === "error" && i.rule === rule);
    } catch (error) {
      return (error as MapperFailure).kind === rule;
    }
  };
  let { content } = sample;
  let tries = rule === "timeout" ? 10 : rule === "crash" ? 40 : 80; // each crash or timeout costs a new process
  for (let size = Math.ceil(content.length / 2); size >= 1; size = Math.floor(size / 2)) {
    for (let at = 0; at < content.length && tries > 0; tries--) {
      const candidate = (content.slice(0, at) + content.slice(at + size)).toWellFormed();
      if (await fails(candidate)) content = candidate;
      else at += size;
    }
  }
  session.client.kill();
  return content;
}

const checks = {
  async handshake(c: Context) {
    const { client } = new Session({ ...c, initializeTimeoutMs: INITIALIZE_TIMEOUT_MS });
    const result = await client.initialize();
    c.assert();
    if (!["utf-8", "utf-16"].includes(result?.positionEncoding)) c.add("encoding", `positionEncoding is ${show(String(result?.positionEncoding))}; the host offers utf-8 and utf-16`);
    const source = result?.diagnosticSource;
    if (typeof source !== "string" || !source.trim() || /^(typescript|tsc|ts|tsx|mts|cts|js|jsx|mjs|cjs|json|d\.ts)$/i.test(source)) c.add("diagnostic-source", `diagnosticSource ${show(String(source))} is empty or reserved by TypeScript`);
    const project = (await client.openProject(PROJECT, c.options)) ?? {};
    c.assert();
    if (c.manifest.dynamicConfig ? !project.configIdentity : project.configIdentity || project.watchedFiles?.length)
      c.add("config-identity", `openProject result ${JSON.stringify(project)} does not match "dynamicConfig": ${c.manifest.dynamicConfig} in package.json`);
    if (project.optionDiagnostics?.length) c.add("options", `mapper rejected its options: ${JSON.stringify(project.optionDiagnostics)}`);
    for (const sample of c.samples) await client.transform(PROJECT, `/project/${sample.name}`, sample.content);
    c.assert();
    if ((await client.closeProject(PROJECT)) !== null) c.add("close-project", "closeProject must reply with result null");
    const started = Date.now();
    c.assert();
    if ((await client.end()) === undefined) c.add("eof-exit", `still running ${Date.now() - started}ms after stdin closed; it would outlive a killed tsc`);
  },

  async framing(c: Context) {
    // Split frames inside multi-byte characters: pipes give no guarantee that a chunk ends on a character.
    const sample = { name: c.samples[0].name, content: `\u{1F600} \u00E9 \u6F22\n${c.samples[0].content}` };
    const expected = await once(c, sample);
    const session = await Session.open(c);
    const result = await session.client.request("transform", { fileName: `/project/${sample.name}`, content: sample.content, projectHandle: PROJECT }, async (frame) => {
      let from = 0;
      for (let i = 1; i < frame.length && from < 4000; i++) {
        if ((frame[i] & 0xc0) !== 0x80) continue;
        session.client.child.stdin!.write(frame.subarray(from, i));
        from = i;
        await sleep(4);
      }
      session.client.child.stdin!.write(frame.subarray(from));
    });
    c.assert();
    const changed = diff(expected, result);
    if (changed) c.add("chunk-split", `a frame split inside a multi-byte character gives a different result (${changed}); buffer bytes, not decoded strings`, { client: session.client });
    session.client.kill();
  },

  async spans(c: Context) {
    const session = await Session.open(c);
    for (const sample of c.samples) {
      for (const [variant, content] of [["", sample.content], [" (CRLF)", sample.content.replace(/\r?\n/g, "\r\n")], [" (emoji prefix)", `\u{1F600}\u00E9\u6F22 \n${sample.content}`]]) {
        const result = await session.transform({ ...sample, content });
        c.assert();
        for (const issue of validate(content, result, session.encoding))
          c.add(issue.rule, `${sample.name}${variant}: ${issue.message}`, { level: issue.level, input: content, client: session.client });
      }
    }
    session.client.kill();
  },

  // Metamorphic: swapping two unmapped ASCII letters for an emoji (also two UTF-16 units) must not move any span.
  async unicode(c: Context) {
    const session = await Session.open(c);
    let compared = 0;
    for (const sample of c.samples) {
      const { content } = sample;
      const base = await session.transform(sample);
      if (validate(content, base, session.encoding).some((i) => i.level === "error")) continue; // reported by spans
      const covered = [base, ...(base.supplemental ?? [])].flatMap((o) => normalise(content, o, session.encoding));
      const sites = [...content.matchAll(/[a-z]{2}/g)].map((m) => m.index).filter((i) => !covered.some((s) => i < s[2] + s[3] && i + 2 > s[2]));
      const rng = random(c.seed);
      for (let n = 0; n < 24 && sites.length; n++) {
        const at = sites.splice(rng.int(sites.length), 1)[0];
        const twin = content.slice(0, at) + "\u{1F600}" + content.slice(at + 2);
        const result = await session.transform({ ...sample, content: twin });
        if (virtualText(result) !== virtualText(base)) continue; // the edit changed meaning
        compared++;
        c.assert();
        const issue = validate(twin, result, session.encoding).find((i) => i.level === "error");
        const moved = issue ? issue.message : diff(spansOf(content, base, session.encoding), spansOf(twin, result, session.encoding), "spans");
        if (moved) {
          c.add("encoding-shift", `${sample.name}: replacing 2 ASCII letters at ${at} with an emoji moved a span (${moved}); offsets are not in ${session.encoding}`, { input: twin, client: session.client });
          break;
        }
      }
    }
    if (!compared) c.add("not-exercised", "no valid sample had a swappable unmapped letter pair, so encoding shifts were not tested", { level: "warn" });
    session.client.kill();
  },

  // Applies the edit an IDE rename would make at each verbatim identifier, then checks the mapper sees it as that identifier.
  async rename(c: Context) {
    const session = await Session.open(c);
    for (const sample of c.samples) {
      const { content } = sample;
      const base = await session.transform(sample);
      if (validate(content, base, session.encoding).some((i) => i.level === "error")) continue;
      const targets = new Map<number, string>();
      for (const output of [base, ...(base.supplemental ?? [])])
        for (const [vs, vl, os, , kind] of normalise(content, output, session.encoding))
          if (kind === 0)
            for (const m of output.text.slice(vs, vs + vl).matchAll(/(?<![\p{ID_Continue}$"'./-])[\p{ID_Start}_$][\p{ID_Continue}$]*(?![\p{ID_Continue}$"'/-])|(?<=\.)[\p{ID_Start}_$][\p{ID_Continue}$]*/gu)) {
              const whole = !isIdentifierPart(output.text[vs + m.index - 1]) && !isIdentifierPart(output.text[vs + m.index + m[0].length]);
              if (whole && !RESERVED.has(m[0])) targets.set(os + m.index, m[0]);
            }
      const rng = random(c.seed, 1);
      const picks = [...targets];
      for (let n = 0; n < 40 && picks.length; n++) {
        const [at, name] = picks.splice(rng.int(picks.length), 1)[0];
        const fresh = "zzRenamed";
        const edited = content.slice(0, at) + fresh + content.slice(at + name.length);
        const result = await session.transform({ ...sample, content: edited });
        c.assert();
        const landed = [result, ...(result.supplemental ?? [])].some((output) =>
          normaliseSafe(edited, output, session.encoding).some(([vs, vl, os, , kind]) => {
            const v = vs + at - os;
            return kind === 0 && at >= os && at + fresh.length <= os + vl && output.text.slice(v, v + fresh.length) === fresh && !isIdentifierPart(output.text[v - 1]) && !isIdentifierPart(output.text[v + fresh.length]);
          }));
        if (!landed)
          c.add("rename-corruption", `${sample.name}: source offset ${at} is mapped to identifier ${show(name)}, but renaming it there gives ${show(edited.slice(Math.max(0, at - 24), at + fresh.length + 24))}, which the mapper does not read as that identifier; an IDE rename would corrupt this text`, { input: content, client: session.client });
      }
    }
    session.client.kill();
  },

  async determinism(c: Context) {
    const runs: TransformResult[][] = [];
    const sessions = await Promise.all([0, 1, 2].map(() => Session.open(c)));
    for (const session of sessions)
      for (let repeat = 0; repeat < 2; repeat++) {
        const results: TransformResult[] = [];
        for (const sample of c.samples) results.push(await session.transform(sample));
        runs.push(results);
      }
    for (const [r, run] of runs.entries()) {
      c.assert();
      const changed = diff(runs[0], run, "samples");
      if (changed) {
        c.add("nondeterministic", `${r % 2 ? "a repeated call" : "a fresh process"} gave a different result: ${changed}`, { client: sessions[r >> 1].client });
        break;
      }
    }
    for (const { client } of sessions) client.kill();
  },

  // One long-lived process sees interleaved edits to several files, two projects and a pipelined burst; every reply must equal a cold process's.
  async stateful(c: Context) {
    const cold = new Map<string, Promise<TransformResult>>();
    let running = 0;
    const waiting: (() => void)[] = [];
    const coldRun = (sample: Sample) => {
      const key = `${sample.name}\0${sample.content}`;
      if (!cold.has(key)) cold.set(key, (async () => {
        if (running >= 6) await new Promise<void>((resolve) => waiting.push(resolve));
        running++;
        try { return await once(c, sample); } finally { running--; waiting.shift()?.(); }
      })());
      return cold.get(key)!;
    };
    const rng = random(c.seed, 2);
    try {
      const session = await Session.open(c);
      await session.client.openProject("kit:1", c.options);
      const files = c.samples.flatMap((s) => [s, { ...s, name: s.name.replace(/(\.\w+)$/, "-2$1") }]);
      const steps = Array.from({ length: 40 }, () => {
        const file = rng.pick(files);
        return { project: rng.pick([PROJECT, "kit:1"]), sample: rng.int(3) ? { ...file, content: mutate(file.content, rng, 1) } : file };
      });
      const compare = async (n: number, warm: TransformResult, how: string) => {
        c.assert();
        const changed = diff(await coldRun(steps[n].sample), warm);
        if (changed) c.add("state-leak", `step ${n} (${steps[n].sample.name}) ${how} differs from a cold process: ${changed}`, { case: n, input: steps[n].sample.content, client: session.client });
      };
      for (const { sample } of steps) coldRun(sample).catch(() => {}); // start all cold runs; failures surface in compare
      for (const [n, { sample, project }] of steps.entries()) await compare(n, await session.transform(sample, project), "after earlier files and edits");
      const burst = await Promise.all(steps.slice(0, 16).map(({ sample }) => session.transform(sample)));
      for (const [n, result] of burst.entries()) await compare(n, result, "in a pipelined burst of 16");
      session.client.kill();
    } finally {
      waiting.length = 0; // after a failure, do not start the cold runs still in the queue
    }
  },

  async fuzz(c: Context) {
    const fixed = c.samples.flatMap((s) => fixedCases(s.content).map(([label, content]) => ({ label, sample: { ...s, content } })));
    const build = (n: number) => {
      if (n < fixed.length) return fixed[n];
      const rng = random(c.seed, 1000 + n);
      const base = rng.pick(c.samples);
      return { label: "random", sample: { ...base, content: mutate(base.content, rng) } };
    };
    const sentinel = c.samples[0];
    const baseline = await once(c, sentinel);
    const numbers = c.onlyCase !== undefined ? [c.onlyCase] : Array.from({ length: fixed.length + c.cases }, (_, n) => n);
    const seen = new Set<string>();
    let deaths = 0;
    let session = await Session.open(c);
    for (const n of numbers) {
      const { label, sample } = build(n);
      if (session.client.dead) session = await Session.open(c);
      let rule: string | undefined;
      let message = "";
      try {
        const result = await session.transform(sample);
        const issue = validate(sample.content, result, session.encoding).find((i) => i.level === "error");
        if (issue) [rule, message] = [issue.rule, issue.message];
      } catch (error) {
        [rule, message] = [(error as MapperFailure).kind, (error as Error).message];
      }
      c.assert();
      if (!rule) {
        const changed = diff(baseline, await session.transform(sentinel).catch((error) => String(error)));
        if (changed) c.add("poisoned", `a valid file transforms differently after case ${n} (${label}): ${changed}`, { case: n, input: sample.content, client: session.client });
        continue;
      }
      const { client } = session;
      const input = seen.has(rule) ? sample.content : await shrink(c, sample, rule);
      seen.add(rule);
      c.add(rule, `case ${n} (${label}): ${message}`, { case: n, input, client });
      if (client.dead && ++deaths >= 3) break; // three dead processes prove the point
    }
    session.client.kill();
  },
} satisfies Record<string, (c: Context) => Promise<void>>;

export type CheckName = keyof typeof checks;
export const checkNames = Object.keys(checks) as CheckName[];

const RESERVED = new Set("abstract any as async await boolean break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface is keyof let module namespace never new null number object of package private protected public readonly require return satisfies set static string super switch symbol this throw true try type typeof undefined unique unknown using var void while with yield".split(" "));

const virtualText = (result: TransformResult) => [result, ...(result.supplemental ?? [])].map((o) => o.text).join("\0");
const spansOf = (source: string, result: TransformResult, encoding: Encoding) => [result, ...(result.supplemental ?? [])].map((o) => normalise(source, o, encoding));
const normaliseSafe = (source: string, output: Output, encoding: Encoding) => (validate(source, output, encoding).some((i) => i.level === "error") ? [] : normalise(source, output, encoding));

/** Runs the checks against a mapper, each in its own processes, and reports what a mapper author should fix. */
export async function conform({ seed = 1, cases = 200, timeoutMs = 2000, only, strict = false, ...rest }: ConformOptions): Promise<Report> {
  if (!rest.samples.length) throw new Error("conform needs at least one sample");
  if (only !== undefined && !checkNames.includes(only)) throw new Error(`unknown check "${only}"; expected one of ${checkNames.join(", ")}`);
  const config: Config = { ...rest, seed, cases, timeoutMs, initializeTimeoutMs: INITIALIZE_TIMEOUT_MS * PROCESSES, live: new Set() };
  const findings = new Map<string, Finding>();
  const stats: Report["stats"] = {};
  const run = async (check: CheckName) => {
    if (only && only !== check) return;
    const started = performance.now();
    let assertions = 0;
    const add: Add = (rule, message, { client, level = "error", ...extra } = {}) => {
      const key = `${check}/${rule}`;
      const existing = findings.get(key);
      if (existing) existing.count++;
      else findings.set(key, { check, level, rule, message, count: 1, transcript: [...(client?.transcript ?? [])], ...extra });
    };
    try {
      await checks[check]({ ...config, add, assert: () => assertions++ });
    } catch (error) {
      if (!(error instanceof MapperFailure)) throw error;
      add(error.kind, `${check === "framing" ? "after a frame split inside a multi-byte character" : `during ${check}`}: ${error.message}`, { client: error.client });
    }
    stats[check] = { ms: Math.round(performance.now() - started), assertions };
  };
  // The host's limit for `initialize` is only fair to a process that does not compete with 15 others, so handshake runs alone.
  await run("handshake");
  const neverStarted = [...findings.values()].some((f) => f.transcript.length === 1); // every other check would fail the same way
  if (!neverStarted) await Promise.all(checkNames.filter((name) => name !== "handshake").map(run));
  for (const client of config.live) client.kill(); // checks that stopped early leave processes behind, which would keep Node alive
  const order = (f: Finding) => (f.level === "error" ? 0 : 100) + checkNames.indexOf(f.check);
  const sorted = [...findings.values()].toSorted((a, b) => order(a) - order(b));
  return { ok: !sorted.some((f) => strict || f.level === "error"), findings: sorted, stats };
}
