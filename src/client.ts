import { spawn, type ChildProcess } from "node:child_process";
import { Decoder, encode } from "./framing.ts";
import type { Manifest } from "./manifest.ts";
import { POSITION_ENCODINGS, type Encoding, type Message } from "./protocol.ts";

export type FailureKind = "crash" | "timeout" | "framing" | "rpc-error" | "protocol";
export class MapperFailure extends Error {
  kind: FailureKind;
  client?: MapperClient;
  constructor(kind: FailureKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

/** The TS 7.1.2 host gives a mapper 5 seconds to answer `initialize`. It has no limit for other requests. */
export const INITIALIZE_TIMEOUT_MS = 5000;

interface Pending { method: string; resolve(result: any): void; reject(error: Error): void }

export const startError = (command: string, error: NodeJS.ErrnoException) => `could not start "${command}": ${error.code === "ENOENT" ? "command not found" : error.message}`;

/** The position encoding in an `initialize` result. */
export function encodingOf(result: { positionEncoding?: Encoding } | null | undefined): Encoding {
  const encoding = result?.positionEncoding;
  if (!encoding || !POSITION_ENCODINGS.includes(encoding)) throw new MapperFailure("protocol", `initialize returned positionEncoding ${JSON.stringify(encoding)}; the host offers ${POSITION_ENCODINGS.join(" and ")}`);
  return encoding;
}

/** Drives one mapper process exactly as the TS 7.1.2 host does: string ids, pipelined requests, Content-Length frames. */
export class MapperClient {
  manifest: Manifest;
  timeoutMs: number;
  initializeTimeoutMs: number;
  /** Everything sent to this process, in the order `replay` needs. */
  transcript: Message[] = [];
  child: ChildProcess;
  stderr = "";
  #pending = new Map<string, Pending>();
  #failure: MapperFailure | undefined;
  #timer: NodeJS.Timeout | undefined;
  #nextId = 0;
  #exited: Promise<number | null>;

  /** `live` holds the client for as long as its process runs, so an owner can kill what is left. */
  constructor(manifest: Manifest, timeoutMs: number, initializeTimeoutMs = INITIALIZE_TIMEOUT_MS, live?: Set<MapperClient>) {
    this.manifest = manifest;
    this.timeoutMs = timeoutMs;
    this.initializeTimeoutMs = initializeTimeoutMs;
    this.child = spawn(manifest.exec[0], manifest.exec.slice(1), { cwd: manifest.dir, stdio: ["pipe", "pipe", "pipe"] });
    live?.add(this);
    const decoder = new Decoder();
    this.child.stdout!.on("data", (chunk: Buffer) => {
      try {
        for (const { message } of decoder.push(chunk)) this.#receive(message);
      } catch (error) {
        this.#fail(new MapperFailure("framing", (error as Error).message));
      }
    });
    this.child.stderr!.on("data", (chunk) => (this.stderr = (this.stderr + chunk).slice(-2000)));
    this.child.stdin!.on("error", () => {}); // EPIPE after a crash; the exit handler reports it
    this.#exited = new Promise((resolve) => {
      this.child.on("error", (error) => (this.#fail(new MapperFailure("crash", startError(manifest.exec[0], error))), resolve(null)));
      this.child.on("close", (code, signal) => {
        live?.delete(this);
        const tail = this.stderr.trim().split("\n").find((line) => /error/i.test(line));
        this.#fail(new MapperFailure("crash", `mapper exited (${signal ?? `code ${code}`})${tail ? `: ${tail.trim().slice(0, 160)}` : ""}`));
        resolve(code);
      });
    });
  }

  get dead() {
    return this.#failure !== undefined;
  }

  #fail(failure: MapperFailure) {
    this.#failure ??= Object.assign(failure, { client: this });
    for (const { reject } of this.#pending.values()) reject(this.#failure);
    this.#pending.clear();
    clearTimeout(this.#timer);
  }

  /**
   * Starts the time limit again. A mapper that answers pipelined requests one by one gets the full limit for each reply,
   * so the limit runs from its last sign of progress.
   */
  #restartLimit() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const [oldest] = this.#pending.values();
    if (!oldest) return;
    const starting = oldest.method === "initialize";
    const timeoutMs = starting ? this.initializeTimeoutMs : this.timeoutMs;
    const timer = setTimeout(() => setImmediate(() => {
      // If this process was busy, a reply may be waiting in the pipe. setImmediate lets Node read it first.
      if (this.#timer !== timer || !this.#pending.size) return;
      const effect = starting ? "tsc gives up after 5s" : "tsc has no limit here and would hang. If the mapper is only slow, raise the timeout";
      this.#fail(new MapperFailure("timeout", `no reply to ${oldest.method} within ${timeoutMs}ms; ${effect}`));
      this.child.kill("SIGKILL");
    }), timeoutMs);
    this.#timer = timer;
  }

  #receive(message: Message) {
    if (message.method) return this.#fail(new MapperFailure("protocol", `mapper sent a request (${message.method}); the host rejects these`));
    const pending = this.#pending.get(message.id as string);
    if (!pending) return this.#fail(new MapperFailure("protocol", `reply id ${JSON.stringify(message.id)} matches no request; tsc would wait forever`));
    this.#pending.delete(message.id as string);
    this.#restartLimit();
    if (message.jsonrpc !== "2.0") return pending.reject(new MapperFailure("protocol", `reply has jsonrpc ${JSON.stringify(message.jsonrpc)}, expected "2.0"`));
    if (message.error) return pending.reject(new MapperFailure("rpc-error", `${message.error.code}: ${message.error.message}`));
    pending.resolve(message.result);
  }

  /** `write` sends the frame. The time limit starts when it is done, so a slow writer does not count against the mapper. */
  request(method: string, params: unknown, write: (frame: Buffer) => unknown = (frame) => this.child.stdin!.write(frame)): Promise<any> {
    if (this.#failure) return Promise.reject(this.#failure);
    const message = { jsonrpc: "2.0", id: `api${++this.#nextId}`, method, params };
    this.transcript.push(message);
    return new Promise((resolve, reject) => {
      this.#pending.set(message.id, { method, resolve, reject });
      void Promise.resolve(write(encode(message))).then(() => this.#restartLimit());
    });
  }

  initialize = () => this.request("initialize", { positionEncodings: POSITION_ENCODINGS });
  openProject = (projectHandle: string, options?: object) =>
    this.request("openProject", { configFileName: "/project/tsconfig.json", projectHandle, options, compilerOptions: { strict: true, noEmit: true } });
  closeProject = (projectHandle: string) => this.request("closeProject", { projectHandle });
  transform = (projectHandle: string, fileName: string, content: string) => this.request("transform", { fileName, content, projectHandle });

  /** Closes stdin and waits for the process to exit. Returns undefined if it had to be killed. */
  async end(): Promise<number | null | undefined> {
    this.child.stdin!.end();
    let timer!: NodeJS.Timeout;
    const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => (this.child.kill("SIGKILL"), resolve(undefined)), this.timeoutMs)));
    return Promise.race([this.#exited, late]).finally(() => clearTimeout(timer));
  }

  kill() {
    this.child.kill("SIGKILL");
  }
}
