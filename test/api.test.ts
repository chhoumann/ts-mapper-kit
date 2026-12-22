import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, test } from "vitest";
import { MapperClient } from "../src/client.ts";
import { conform, loadManifest, readSession, replay, type ConformOptions, type Sample } from "../src/index.ts";
import { validate } from "../src/validate.ts";
import { FIXTURES, MAPPERS } from "./support/paths.ts";

const sample = (dir: string, name: string): Sample => ({ name, content: readFileSync(join(FIXTURES, dir, name), "utf8") });
const TEMPLATES = [sample("template", "welcome.tmpl"), sample("template", "ascii.tmpl")];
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
      const { problems, requests } = await replay(markdown, frames, { mutations: 20 });
      expect(problems).toEqual([]);
      expect(requests).toBeGreaterThan(400);
    });
  test("reports a recording that broke off, instead of failing on it", async () => {
    const { problems } = await replay(markdown, [{ t: 5, from: "mapper", body: "null", error: "non-protocol bytes on stdout" }]);
    expect(problems).toEqual(["recorded mapper stream is broken after 5ms: non-protocol bytes on stdout"]);
  });
});

describe("validate", () => {
  const good = { text: "a", extension: ".ts" };
  for (const [name, result] of Object.entries({
    "null result": null,
    "diagnostics object": { ...good, diagnostics: {} },
    "null diagnostic": { ...good, diagnostics: [null] },
    "mappings object": { ...good, mappings: {} },
    "supplemental string": { ...good, supplemental: ["x"] },
    "directive object": { ...good, diagnosticDirectives: { directives: [{}], unusedExpectDirectiveDiagnostics: [] } },
    "text number": { ...good, text: 1 },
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
