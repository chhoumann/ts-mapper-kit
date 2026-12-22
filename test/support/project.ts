import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FIXTURES, MAPPERS } from "./paths.ts";

/** Holds every project of this process. The caller removes it. */
export const SCRATCH = join(tmpdir(), `ts-mapper-kit-${process.pid}`);

/** The native compiler binary, so signals and LSP stdio skip the Node launcher. */
export const TSC = (() => {
  const typescript = createRequire(import.meta.url).resolve("typescript/package.json");
  const platform = `@typescript/typescript-${process.platform}-${process.arch}/package.json`;
  return join(dirname(createRequire(typescript).resolve(platform)), "lib/tsc");
})();

/** Copies a fixture project to a temp directory, links a mapper package and applies file edits. */
export function project(fixture: string, mapper: string, edits: Record<string, string | ((text: string) => string)> = {}): string {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "project-"));
  cpSync(join(FIXTURES, fixture), dir, { recursive: true });
  const { name } = JSON.parse(readFileSync(join(MAPPERS, mapper, "package.json"), "utf8"));
  mkdirSync(join(dir, "node_modules"));
  symlinkSync(join(MAPPERS, mapper), join(dir, "node_modules", name));
  const config = join(dir, "tsconfig.json");
  writeFileSync(config, readFileSync(config, "utf8").replace(/"package": "[^"]+"/, `"package": "${name}"`));
  for (const [file, edit] of Object.entries(edits)) {
    const path = join(dir, file);
    writeFileSync(path, typeof edit === "string" ? edit : changed(readFileSync(path, "utf8"), edit));
  }
  return dir;
}

function changed(text: string, edit: (text: string) => string): string {
  const next = edit(text);
  if (next === text) throw new Error("fixture edit matched nothing");
  return next;
}

/** Runs a command. On timeout it kills the whole process group, because a hung mapper outlives a killed tsc. */
export const run = (command: string, args: string[], cwd: string, timeoutMs?: number): Promise<{ code: number | string | null; out: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    const timer = timeoutMs && setTimeout(() => process.kill(-child.pid!, "SIGKILL"), timeoutMs);
    child.on("error", reject);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: signal ?? code, out: Buffer.concat(chunks).toString("utf8") });
    });
  });
export const tsc = (dir: string, ...args: string[]) => run(TSC, ["-p", ".", "--noEmit", "--runExternalCode", ...args], dir);
