// The built CLI, as a mapper author runs it. It must name the bug in each mutant.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { MAPPERS, ROOT } from "./support/paths.ts";
import { cli, conform, TEMPLATES } from "./support/cli.ts";
import { SCRATCH } from "./support/project.ts";

mkdirSync(SCRATCH);
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

const TSC_SESSION = "test/fixtures/sessions/tsc.jsonl";
const finding = (out: string) => out.slice(out.indexOf("ERROR"), out.indexOf("\n  rerun")).replace(/ \(\d+ times\)/, "");

describe.concurrent("conform", () => {
  // [mutant, the check that must name the bug, run on its own so no other check can take the credit]
  for (const [mutant, check, expected] of [
    ["utf8-offsets", "spans", "ERROR spans/span-verbatim"],
    ["utf8-alias-offsets", "unicode", "ERROR unicode/encoding-shift"],
    ["rename-first-occurrence", "rename", "ERROR rename/rename-corruption"],
    ["overwide-verbatim", "spans", "ERROR spans/span-verbatim"],
    ["state-leak", "stateful", "ERROR stateful/state-leak"],
    ["crash-unclosed", "fuzz", "ERROR fuzz/crash"],
    ["hang-unclosed", "fuzz", "ERROR fuzz/timeout"],
    ["chunk-decode", "framing", "ERROR framing/crash"],
  ])
    test(`kills ${mutant} with ${check}`, async () => {
      const { code, out } = await conform(`mutants/${mutant}`, ...TEMPLATES, "--only", check, "--timeout", "1000");
      expect(out).toContain(expected);
      expect(code).toBe(1);
    });

  test("kills alias-off-by-one with spans, but only with --strict", async () => {
    const args = ["mutants/alias-off-by-one", ...TEMPLATES, "--only", "spans"] as const;
    const [lenient, strict] = await Promise.all([conform(...args), conform(...args, "--strict")]);
    for (const { out } of [lenient, strict]) expect(out).toContain("WARN spans/span-cuts-word");
    expect([lenient.code, strict.code]).toEqual([0, 1]);
  });

  test("a fuzz finding reruns from its seed and case, and its saved session replays the crash", async () => {
    const dir = join(SCRATCH, "findings");
    const mutant = "mutants/crash-unclosed";
    const first = await conform(mutant, ...TEMPLATES, "--only", "fuzz", "--seed", "7", "--out", dir);
    const rerun = /rerun: ts-mapper-kit (.*)/.exec(first.out)![1].split(" ");
    const again = await cli(...rerun);
    expect(finding(again.out)).toBe(finding(first.out));
    expect(finding(again.out)).toContain("shrunk input");

    const session = /session: (.*)/.exec(first.out)![1];
    const replayed = await cli("replay", join("test/mappers", mutant), session);
    expect(replayed.out).toContain("transform: crash: mapper exited (code 1)");
    expect(replayed.code).toBe(1);
  });

  test("drops a byte order mark from a sample, as the host does", async () => {
    const sample = join(SCRATCH, "bom.tmpl");
    const session = join(SCRATCH, "bom");
    writeFileSync(sample, "\uFEFF@use { user } from \"./user\"\nHi {{ user.first-name }}\n");
    await conform("mutants/alias-off-by-one", "--sample", sample, "--only", "spans", "--out", session);
    expect(readFileSync(join(session, "0-spans-span-cuts-word.jsonl"), "utf8")).not.toContain("\uFEFF");
  });
});

describe.concurrent("replay and proxy", () => {
  test("replays a recorded session byte for byte", async () => {
    const { code, out } = await cli("replay", "test/mappers/markdown", TSC_SESSION);
    expect(out).toMatch(/^PASS in 2\d replayed requests$/m);
    expect(code).toBe(0);
  });
  test("a different mapper fails the comparison and passes without it", async () => {
    const args = ["replay", "test/mappers/template", TSC_SESSION];
    const [compared, plain] = await Promise.all([cli(...args), cli(...args, "--no-compare")]);
    expect(compared.out).toContain("transform: reply differs from the recording");
    expect([compared.code, plain.code]).toEqual([1, 0]);
  });

  test("the proxy records a mapper's session, and a new run replaces the old recording", async () => {
    const pkg = join(SCRATCH, "proxied");
    const session = join(SCRATCH, "proxied.jsonl");
    mkdirSync(pkg);
    const exec = ["node", join(ROOT, "dist/cli.js"), "proxy", session, "node", join(MAPPERS, "template/mapper.ts")];
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "proxied", typescript: { contentMapper: { exec, extensions: [".tmpl"] } } }));
    for (let n = 0; n < 2; n++) expect((await cli("conform", pkg, ...TEMPLATES, "--only", "handshake")).code).toBe(0);
    const ids = readFileSync(session, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((f) => f.from === "host").map((f) => JSON.parse(f.body).id);
    expect(ids).toEqual(["api1", "api2", "api3", "api4", "api5"]);
    expect((await cli("replay", "test/mappers/template", session)).out).toContain("PASS in 5 replayed requests");
  });
  test("the proxy passes on the mapper's exit code", async () => {
    expect((await cli("proxy", join(SCRATCH, "exit.jsonl"), "node", "-e", "process.exit(3)")).code).toBe(3);
  });
});

describe.concurrent("usage errors exit 2", () => {
  for (const [name, args, message] of [
    ["no command", [], "missing command"],
    ["a misspelt check, which would otherwise test nothing", ["conform", "test/mappers/template", ...TEMPLATES, "--only", "span"], 'unknown check "span"'],
    ["a seed that is not a number", ["conform", "test/mappers/template", ...TEMPLATES, "--seed", "x"], '--seed needs a non-negative integer, got "x"'],
    ["no samples", ["conform", "test/mappers/template"], "at least one --sample"],
    ["an unknown flag", ["replay", "test/mappers/template", TSC_SESSION, "--strict"], "Unknown option '--strict'"],
    ["a package without a mapper", ["conform", ".", ...TEMPLATES], "does not declare typescript.contentMapper.exec"],
  ] as [string, string[], string][])
    test(name, async () => {
      const { code, out } = await cli(...args);
      expect(out).toContain(message);
      expect(code).toBe(2);
    });
});
