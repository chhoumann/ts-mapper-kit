// Records the sessions in test/fixtures/sessions from real tsc and LSP runs: pnpm build && pnpm record
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { find, withLsp } from "./support/lsp.ts";
import { FIXTURES, MAPPERS, ROOT } from "./support/paths.ts";
import { project, SCRATCH, tsc } from "./support/project.ts";

async function record(name: string, drive: (dir: string) => Promise<unknown>) {
  const dir = project("api", "markdown");
  const log = join(dir, "session.jsonl");
  const pkg = join(dir, "node_modules/markdown-mapper");
  rmSync(pkg);
  mkdirSync(pkg);
  const exec = ["node", join(ROOT, "dist/cli.js"), "proxy", log, "node", join(MAPPERS, "markdown/mapper.ts")];
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "markdown-mapper", version: "0.0.1", typescript: { contentMapper: { exec, extensions: [".md"] } } }));
  await drive(dir);
  writeFileSync(join(FIXTURES, `sessions/${name}.jsonl`), readFileSync(log, "utf8").replaceAll(dir, "$ROOT"));
}

await Promise.all([
  record("tsc", async (dir) => {
    for (let n = 0; n < 20; n++) writeFileSync(join(dir, `docs/page-${n}.md`), `# Page ${n}\n\n\`\`\`ts\nexport const page: number = ${n};\n\`\`\`\n`);
    await tsc(dir);
  }),
  record("lsp", (dir) =>
    withLsp(dir, ["docs/guide.md", "src/client.ts"], async (lsp) => {
      const guide = join(dir, "docs/guide.md");
      const text = readFileSync(guide, "utf8");
      const typed = "\n```ts must-fail\nconst n: number = \"\u{1F600}\";\n```\n";
      for (let n = 1; n <= typed.length; n++) {
        lsp.notify("textDocument/didChange", { textDocument: { uri: pathToFileURL(guide).href, version: n + 1 }, contentChanges: [{ text: text + typed.slice(0, n) }] });
        await lsp.diagnostics(guide);
      }
      await lsp.at("references", join(dir, "src/client.ts"), find(dir, "src/client.ts", "createClient.retry = ", 13), { context: { includeDeclaration: true } });
    })),
]);
rmSync(SCRATCH, { recursive: true });
