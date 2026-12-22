import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { startError } from "./client.ts";
import { Decoder } from "./framing.ts";

/**
 * Runs a mapper command on this process's stdio and logs both directions to a JSONL session, without altering a byte.
 * Each run overwrites the file, because request ids start over. Resolves with the mapper's exit code.
 */
export async function runWireProxy(file: string, command: string, args: string[] = []): Promise<number> {
  // With the arguments in the wrong order, the file to overwrite would be the mapper itself.
  if (!file.endsWith(".jsonl")) throw new Error(`the session file must end in .jsonl, got "${file}"`);
  writeFileSync(file, "");
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
  const started = performance.now();

  // Appends synchronously because the host ends mappers with SIGKILL.
  const tap = (from: "host" | "mapper") => {
    let decoder: Decoder | undefined = new Decoder();
    return (chunk: Buffer) => {
      const t = Math.round((performance.now() - started) * 1000) / 1000;
      try {
        for (const { body } of decoder?.push(chunk) ?? []) appendFileSync(file, `${JSON.stringify({ t, from, body })}\n`);
      } catch (error) {
        decoder = undefined;
        appendFileSync(file, `${JSON.stringify({ t, from, body: "null", error: (error as Error).message })}\n`);
      }
    };
  };

  const [fromHost, fromMapper] = [tap("host"), tap("mapper")];
  child.stdin.on("error", () => {}); // EPIPE after the mapper dies; its exit code says so
  process.stdin.on("data", (chunk: Buffer) => (fromHost(chunk), child.stdin.write(chunk))).on("end", () => child.stdin.end());
  child.stdout.on("data", (chunk: Buffer) => (fromMapper(chunk), process.stdout.write(chunk)));
  return new Promise((resolve, reject) => {
    child.on("error", (error) => reject(new Error(startError(command, error), { cause: error })));
    child.on("close", (code) => resolve(code ?? 1));
  });
}
