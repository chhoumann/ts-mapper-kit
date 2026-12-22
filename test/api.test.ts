import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, describe, expect, test } from "vitest";
import { MapperClient } from "../src/client.ts";
import { conform, loadManifest, readSession, replay, runWireProxy, writeSession, type ConformOptions, type Frame, type Sample } from "../src/index.ts";
import { ALL_FEATURES, OUTPUT_EXTENSIONS, POSITION_ENCODINGS, SpanKind } from "../src/protocol.ts";
import { validate, validateProject } from "../src/validate.ts";
import { FIXTURES, MAPPERS } from "./support/paths.ts";

const sample = (dir: string, name: string): Sample => ({ name, content: readFileSync(join(FIXTURES, dir, name), "utf8") });
const TEMPLATES = [sample("template", "welcome.tmpl"), sample("template", "ascii.tmpl")];
const scratch = mkdtempSync(join(tmpdir(), "ts-mapper-kit-api-"));
afterAll(() => rmSync(scratch, { recursive: true }));
/** A mapper that runs `body`, with the test mappers' `serve` and the template `transform` in scope. */
const inline = (body: string) => ({
  ...loadManifest(join(MAPPERS, "template")),
  exec: ["node", "--input-type=module", "-e", `import { serve } from "../lib/serve.ts"; import { transform } from "./transform.ts"; ${body}`],
});
const run = (mapper: string, samples: Sample[], options: Partial<ConformOptions> = {}) =>
  conform({ manifest: loadManifest(join(MAPPERS, mapper)), samples, ...options });

describe.concurrent("conform", () => {
  test("a run that ends does not kill the mappers of another run", async () => {
    const long = run("template", TEMPLATES, { only: "stateful" });
    await run("template", TEMPLATES, { only: "handshake" });
    expect((await long).findings).toEqual([]);
  });
  test("rejects calls that would test nothing", async () => {
    await expect(run("template", [])).rejects.toThrow("at least one sample");
    await expect(run("template", TEMPLATES, { only: "span" as "spans" })).rejects.toThrow('unknown check "span"');
  });
  for (const [name, options, message] of [
    ["cases that are not a number, which would run no fuzz case", { cases: Number.NaN }, "cases must be an integer from 0 to 4294967295, got NaN"],
    ["negative cases", { cases: -100 }, "cases must be an integer"],
    ["a fractional seed", { seed: 1.5 }, "seed must be an integer"],
    ["a timeout of 0, which no mapper can meet", { timeoutMs: 0 }, "timeout in milliseconds must be an integer from 1 to 2147483647, got 0"],
    ["a timeout that setTimeout would turn into 1ms", { timeoutMs: 2 ** 31 }, "timeout in milliseconds must be an integer"],
    ["a fuzz case for another check", { only: "spans", case: 5 }, 'case 5 is a fuzz case, so the check cannot be "spans"'],
    ["options as text", { options: '{"a":1}' as unknown as object }, "options must be an object, as in tsconfig.json"],
    ["a sample that the mapper does not handle", { samples: [{ name: "README.md", content: "# Hi" }] }, 'sample "README.md" does not end in .tmpl'],
  ] as [string, Partial<ConformOptions>, string][])
    test(`rejects ${name}`, () => expect(run("template", TEMPLATES, { only: "fuzz", ...options })).rejects.toThrow(message));

  test("a fuzz case runs alone, without naming the check", async () => {
    const { stats } = await run("template", TEMPLATES, { case: 5 });
    expect(Object.entries(stats).map(([check, { assertions }]) => [check, assertions])).toEqual([["fuzz", 1]]);
  });
  test("a mapper that rejects its options is not tested, whichever check runs", async () => {
    const picky = inline(`serve("tmpl", transform, "utf-16", () => ({ optionDiagnostics: [{ path: ["layout"], messageText: "layout is required", code: 1 }] }));`);
    for (const only of ["handshake", "spans"] as const)
      await expect(conform({ manifest: picky, samples: TEMPLATES, only })).rejects.toThrow("the mapper rejects a project without options, so pass some: layout is required");
  });
  test("handshake finds a relative path in watchedFiles, which TypeScript rejects", async () => {
    const relative = { ...inline(`serve("tmpl", transform, "utf-16", () => ({ configIdentity: "v1", watchedFiles: ["theme.json"] }));`), dynamicConfig: true };
    const { findings } = await conform({ manifest: relative, samples: TEMPLATES, only: "handshake" });
    expect(findings.map((f) => [f.level, f.rule, f.message])).toEqual([["error", "watched-files", 'openProject returned the relative path "theme.json" in watchedFiles']]);
  });
  test("drops a byte order mark from a sample, as the host does", async () => {
    const { findings } = await run("mutants/alias-off-by-one", [{ name: "bom.tmpl", content: "\uFEFFHi {{ user.first-name }}\n" }], { only: "spans" });
    expect(JSON.stringify(findings[0].transcript)).toContain('"content":"Hi ');
  });
  test("a correct mapper may take 150ms for each of 16 pipelined replies with a limit of 1 second", async () => {
    const slow = inline(`serve("tmpl", (content, ...rest) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150); return transform(content, ...rest); });`);
    expect((await conform({ manifest: slow, samples: TEMPLATES, only: "stateful", timeoutMs: 1000 })).findings).toEqual([]);
  });
  test("unicode can use unmapped capitals and digits", async () => {
    const { findings, stats } = await run("template", [{ name: "a.tmpl", content: "TODO 42: {{ user.name }}\n" }], { only: "unicode" });
    expect(findings).toEqual([]);
    expect(stats.unicode!.assertions).toBeGreaterThan(0);
  });
  test("unicode says which sample to add when it has nothing to test", async () => {
    const { findings } = await run("template", [{ name: "a.tmpl", content: "{{ user.name }}\n" }], { only: "unicode" });
    expect(findings.map((f) => [f.level, f.rule, f.message])).toEqual([["warn", "not-exercised", expect.stringContaining("add a --sample with two ASCII letters or digits in a row that no span covers")]]);
  });
});

describe.concurrent("a mapper that needs 5.5 seconds to start", () => {
  const slow = { ...loadManifest(join(MAPPERS, "template")), exec: ["sh", "-c", "sleep 5.5; exec node ./mapper.ts"] };
  test("fails handshake with TypeScript's own limit, and nothing else runs", async () => {
    const { findings, stats } = await conform({ manifest: slow, samples: TEMPLATES });
    expect(findings.map((f) => f.message)).toEqual(["during handshake: no reply to initialize within 5000ms; tsc gives up after 5s"]);
    expect(Object.keys(stats)).toEqual(["handshake"]);
  });
  test("passes the other checks, where the kit's own processes compete for the CPU", async () => {
    expect((await conform({ manifest: slow, samples: TEMPLATES, only: "spans" })).findings).toEqual([]);
  });
});

describe.concurrent("replay", () => {
  const markdown = loadManifest(join(MAPPERS, "markdown"));
  for (const session of ["tsc", "lsp"])
    test(`the recorded ${session} session matches byte for byte, and 20 mutations of each transform stay valid`, async () => {
      const frames = readSession(join(FIXTURES, `sessions/${session}.jsonl`));
      const { problems, requests, compared } = await replay(markdown, frames, { mutations: 20 });
      expect(problems).toEqual([]);
      expect(compared).toBe(frames.filter((f) => f.from === "host").length);
      expect(requests).toBeGreaterThan(400);
    });
  test("reports a recording that broke off, instead of failing on it", async () => {
    const { problems } = await replay(markdown, [{ t: 5, from: "mapper", body: "null", error: "non-protocol bytes on stdout" }]);
    expect(problems).toEqual(["recorded mapper stream is broken after 5ms: non-protocol bytes on stdout"]);
  });
});

const host = (id: number, method: string, params: object = {}): Frame => ({ t: 0, from: "host", body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });

describe.concurrent("replay of a session with nothing to compare", () => {
  const frames = [host(1, "initialize"), host(2, "openProject", { projectHandle: "p" }), host(3, "transform", { projectHandle: "p", fileName: "/a.tmpl", content: "a" })];
  const template = loadManifest(join(MAPPERS, "template"));

  test("an empty session does not pass", async () => {
    expect((await replay(template, [])).problems).toEqual(["the session has no request, so nothing was tested"]);
  });
  test("a finding's session reports that no reply was compared", async () => {
    const { findings } = await run("mutants/alias-off-by-one", TEMPLATES, { only: "spans" });
    const file = join(scratch, "finding.jsonl");
    writeSession(file, findings[0].transcript);
    expect(await replay(template, readSession(file))).toEqual({ requests: findings[0].transcript.length, compared: 0, problems: [] });
  });
  test("a mapper that exits at openProject is a problem for each request, not an exception", async () => {
    const exits = inline(`serve("tmpl", transform, "utf-16", () => process.exit(1));`);
    const { problems } = await replay(exits, [...frames, host(4, "openProject", { projectHandle: "q" })]);
    expect(problems.filter((p) => p.includes("openProject: crash: mapper exited (code 1)"))).toHaveLength(2);
  });
  test("an unknown position encoding is named", async () => {
    const { problems } = await replay(inline(`serve("tmpl", transform, "utf-32");`), frames.slice(0, 1));
    expect(problems).toEqual(['1 initialize: protocol: initialize returned positionEncoding "utf-32"; the host offers utf-8 and utf-16']);
  });
  test("rejects a number of mutations that would send none", () => expect(replay(template, frames, { mutations: Number.NaN })).rejects.toThrow("mutations must be an integer"));
});

const write = (name: string, content: string) => (writeFileSync(join(scratch, name), content), join(scratch, name));
const pkg = (contentMapper: object, name = "m") => JSON.stringify({ name, typescript: { contentMapper } });

describe("files with the wrong content", () => {
  const frame = '{"t":0,"from":"host","body":"{}"}';
  for (const [name, content, message] of [
    ["empty", "", "is empty, so TypeScript sent the mapper nothing"],
    ["not-json", `${frame}\n# Title`, "not-json.jsonl:2 is not valid JSON"],
    ["not-frames", '{"a":1}', "not-frames.jsonl:1 is not a frame of a recorded session"],
  ])
    test(`session: ${name}`, () => expect(() => readSession(write(`${name}.jsonl`, content))).toThrow(message));

  // TypeScript 7.1.2 rejects each of these packages too.
  const exec = ["node", "./mapper.js"];
  for (const [name, content, message] of [
    ["broken JSON", "{bad", "package.json is not valid JSON"],
    ["null", "null", "does not declare typescript.contentMapper.exec"],
    ["a command line as text", pkg({ exec: "node ./mapper.js" }), 'exec as a non-empty array of strings, such as ["node", "./mapper.js"]'],
    ["a number in exec", pkg({ exec: ["node", 3] }), "exec as a non-empty array of strings"],
    ["no name", pkg({ exec }, ""), 'has no "name"'],
    ["extensions as text", pkg({ exec, extensions: ".tmpl" }), "extensions must be an array of strings"],
    ["an extension without a dot", pkg({ exec, extensions: ["tmpl"] }), 'extension "tmpl" must begin with "."'],
    ["a built-in extension", pkg({ exec, extensions: [".page.ts"] }), 'extension ".page.ts" ends in one that TypeScript handles itself'],
  ])
    test(`manifest: ${name}`, () => {
      write("package.json", content);
      expect(() => loadManifest(scratch)).toThrow(message);
    });
  test("manifest: extensions may be left to tsconfig.json", () => {
    write("package.json", pkg({ exec }));
    expect(loadManifest(scratch).extensions).toEqual([]);
  });
  test("the proxy does not overwrite the mapper when its arguments are swapped", async () => {
    const mapper = write("mapper.js", "// the mapper");
    await expect(runWireProxy(mapper, "true")).rejects.toThrow("must end in .jsonl");
    expect(readFileSync(mapper, "utf8")).toBe("// the mapper");
  });
});

const named = (definition: { title?: string; const?: number }[]) => Object.fromEntries(definition.filter((d) => d.title).map((d) => [d.title, d.const]));

test("the protocol constants match the schema of the pinned TypeScript", () => {
  const typescript = dirname(createRequire(import.meta.url).resolve("typescript/package.json"));
  const { definitions } = JSON.parse(readFileSync(join(typescript, "schemas/contentmapper.schema.json"), "utf8"));
  expect(POSITION_ENCODINGS).toEqual(definitions.PositionEncoding.enum);
  expect(OUTPUT_EXTENSIONS).toEqual(definitions.MappedOutput.properties.extension.enum);
  expect(SpanKind).toEqual(named(definitions.SpanMapKind.oneOf));
  expect(ALL_FEATURES).toBe(named(definitions.SpanMapFeature.anyOf).All);
});

// What TypeScript 7.1.2 accepts and rejects in an openProject reply.
describe("validateProject", () => {
  const dynamic = { configIdentity: "v1" };
  for (const [name, result, isDynamic, rules] of [
    ["null", null, false, []],
    ["empty values", { configIdentity: "", watchedFiles: null, optionDiagnostics: [] }, false, []],
    ["an identity and an absolute path", { ...dynamic, watchedFiles: ["/a"] }, true, []],
    ["a list", [], false, ["schema"]],
    ["a number as identity", { configIdentity: 3 }, true, ["schema"]],
    ["a string of watchedFiles", { ...dynamic, watchedFiles: "/a" }, true, ["schema"]],
    ["an object of optionDiagnostics", { optionDiagnostics: {} }, false, ["schema"]],
    ["no identity", {}, true, ["config-identity"]],
    ["an identity without dynamicConfig", dynamic, false, ["config-identity"]],
    ["a relative path", { ...dynamic, watchedFiles: ["a"] }, true, ["watched-files"]],
  ] as [string, never, boolean, string[]][])
    test(`${name} with dynamicConfig ${isDynamic}: ${rules.join() || "valid"}`, () => {
      expect(validateProject(result, isDynamic).map((i) => i.rule)).toEqual(rules);
    });
});

describe("validate", () => {
  const good = { text: "a", extension: ".ts" };
  const directives = (directive: unknown[], unused: object = { code: 1, messageText: "unused" }) => ({ ...good, diagnosticDirectives: { directives: [directive], unusedExpectDirectiveDiagnostics: [unused] } });
  for (const [name, directive] of [["ignore", [-1, -1, 0, 1, 0]], ["expect", [0, 1, 0, 1, 1]], ["expect by index", [0, 1, 0, 1, 1, 0]]] as const)
    test(`accepts an ${name} directive`, () => expect(validate("a", directives([...directive]) as never, "utf-16")).toEqual([]));
  test("accepts a supplemental output", () => expect(validate("a", { ...good, supplemental: [good] }, "utf-16")).toEqual([]));
  for (const [name, result] of Object.entries({
    "null result": null,
    "diagnostics object": { ...good, diagnostics: {} },
    "null diagnostic": { ...good, diagnostics: [null] },
    "mappings object": { ...good, mappings: {} },
    "supplemental string": { ...good, supplemental: ["x"] },
    "directive object": { ...good, diagnosticDirectives: { directives: [{}], unusedExpectDirectiveDiagnostics: [] } },
    "text number": { ...good, text: 1 },
    "diagnostic at a fraction": { ...good, diagnostics: [{ messageText: "x", code: 1, start: 0.5, length: 0 }] },
    "directive of 7 numbers": directives([0, 1, 0, 1, 0, 0, 0]),
    "directive with text": directives([0, 1, "0", 1, 0]),
    "directive at a fraction": directives([0, 1, 0, 0.5, 0]),
    "unused-expect diagnostic without text": directives([0, 1, 0, 1, 0], { code: "1", messageText: 1 }),
  }))
    test(`names a schema error for a ${name}`, () => {
      expect(validate("a", result as never, "utf-16").map((i) => i.rule)).toEqual(["schema"]);
    });
});

const openClient = async () => {
  const client = new MapperClient(loadManifest(join(MAPPERS, "template")), 300);
  await client.initialize();
  await client.openProject("p");
  return client;
};

describe("the time limit counts only the mapper's time", () => {
  const params = { fileName: "/project/a.tmpl", content: "a", projectHandle: "p" };
  test("not a slow write", async () => {
    const client = await openClient();
    const result = client.request("transform", params, async (frame) => {
      client.child.stdin!.write(frame.subarray(0, 10));
      await sleep(600);
      client.child.stdin!.write(frame.subarray(10));
    });
    await expect(result).resolves.toHaveProperty("text");
    client.kill();
  });
  test("not the time this process is blocked while the reply waits in the pipe", async () => {
    const client = await openClient();
    const result = client.request("transform", params);
    // Unlike a timer, an immediate is followed by the timer phase, before Node reads any pipe.
    setImmediate(() => {
      for (const end = Date.now() + 600; Date.now() < end; );
    });
    await expect(result).resolves.toHaveProperty("text");
    client.kill();
  });
});
