// Minimal LSP client for `tsc --lsp --stdio`, with the few editor actions the tests need.
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Decoder, encode } from "../../src/framing.ts";
import type { Message } from "../../src/protocol.ts";
import { TSC } from "./project.ts";

class Lsp {
  child: ChildProcess;
  #id = 0;
  #pending = new Map<number, { resolve: (m: Message) => void; reject: (e: Error) => void }>();
  root: string;

  constructor(root: string) {
    this.root = root;
    this.child = spawn(TSC, ["--lsp", "--stdio"], { cwd: root, stdio: ["pipe", "pipe", "ignore"] });
    const decoder = new Decoder();
    this.child.stdout!.on("data", (chunk) => {
      for (const { message } of decoder.push(chunk)) this.#receive(message);
    });
    this.child.on("exit", (code) => {
      for (const { reject } of this.#pending.values()) reject(new Error(`LSP exited with code ${code}`));
    });
  }

  #receive(message: Message) {
    if (message.method && message.id != null) {
      const items = (message.params as { items: unknown[] } | undefined)?.items ?? [];
      const result = message.method === "workspace/configuration" ? items.map(() => ({})) : null;
      this.child.stdin!.write(encode({ jsonrpc: "2.0", id: message.id, result }));
    } else if (!message.method) this.#pending.get(message.id as number)?.resolve(message);
  }

  request(method: string, params?: unknown, timeoutMs = 30_000): Promise<any> {
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`LSP ${method} timed out`)), timeoutMs);
      const settle = <T>(done: (value: T) => void) => (value: T) => (clearTimeout(timer), this.#pending.delete(id), done(value));
      this.#pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.child.stdin!.write(encode({ jsonrpc: "2.0", id, method, params }));
    });
  }

  notify(method: string, params?: unknown) {
    this.child.stdin!.write(encode({ jsonrpc: "2.0", method, params }));
  }

  async start(): Promise<any> {
    const uri = pathToFileURL(this.root).href;
    const response = await this.request("initialize", {
      processId: process.pid,
      rootUri: uri,
      workspaceFolders: [{ uri, name: "root" }],
      initializationOptions: { runExternalCode: true }, // the LSP rejects the command line flag
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        workspace: { configuration: true, workspaceEdit: { documentChanges: true } },
        textDocument: {
          publishDiagnostics: {}, diagnostic: {}, hover: { contentFormat: ["plaintext"] },
          definition: { linkSupport: true }, rename: { prepareSupport: true },
        },
      },
    });
    this.notify("initialized", {});
    return response;
  }

  open(file: string, text = readFileSync(file, "utf8"), languageId = extname(file) === ".ts" ? "typescript" : extname(file).slice(1)) {
    this.notify("textDocument/didOpen", { textDocument: { uri: pathToFileURL(file).href, languageId, version: 1, text } });
  }

  at(method: string, file: string, position: { line: number; character: number }, extra: object = {}) {
    return this.request(`textDocument/${method}`, { textDocument: { uri: pathToFileURL(file).href }, position, ...extra });
  }

  diagnostics(file: string) {
    return this.request("textDocument/diagnostic", { textDocument: { uri: pathToFileURL(file).href } });
  }

  async stop() {
    if (this.child.exitCode !== null) return;
    await this.request("shutdown").catch(() => {});
    this.notify("exit");
    this.child.stdin!.end();
  }
}

type Position = { line: number; character: number };

export function find(dir: string, file: string, needle: string, offset = 0): Position {
  const lines = readFileSync(join(dir, file), "utf8").split("\n");
  const line = lines.findIndex((l) => l.includes(needle));
  return { line, character: lines[line].indexOf(needle) + offset };
}

/** Applies a rename response to disk, as an editor would. */
export function applyEdits(changes: Record<string, { range: { start: Position; end: Position }; newText: string }[]>) {
  for (const [uri, edits] of Object.entries(changes)) {
    const lines = readFileSync(fileURLToPath(uri), "utf8").split("\n");
    for (const { range, newText } of edits.toSorted((a, b) => b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character))
      lines[range.start.line] = lines[range.start.line].slice(0, range.start.character) + newText + lines[range.end.line].slice(range.end.character);
    writeFileSync(fileURLToPath(uri), lines.join("\n"));
  }
}

export async function withLsp<T>(dir: string, open: string[], body: (lsp: Lsp) => Promise<T>): Promise<T> {
  const lsp = new Lsp(dir);
  try {
    await lsp.start();
    for (const file of open) lsp.open(join(dir, file));
    return await body(lsp);
  } finally {
    await lsp.stop();
  }
}
