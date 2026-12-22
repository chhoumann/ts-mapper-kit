// JSONL sessions: one frame per line, `{ t, from: "host" | "mapper", body }`, with the project root written as $ROOT.
import { writeFileSync } from "node:fs";
import { MapperClient, MapperFailure, encodingOf } from "./client.ts";
import { mutate, random } from "./corpus.ts";
import { DEFAULT_TIMEOUT_MS, checkInteger, checkTimeout, parseJson, readText } from "./input.ts";
import type { Manifest } from "./manifest.ts";
import type { Encoding, Message } from "./protocol.ts";
import { validate, validateProject } from "./validate.ts";

export interface Frame {
  /** Milliseconds since the recording started. */
  t: number;
  from: "host" | "mapper";
  body: string;
  /** Set on the last frame of a side whose bytes stopped being valid frames. */
  error?: string;
}

/** Reads a session and puts `root` in place of $ROOT. */
export function readSession(file: string, root = "/project"): Frame[] {
  const text = readText("session", file).trim();
  if (!text) throw new Error(`session "${file}" is empty, so TypeScript sent the mapper nothing while it was recorded`);
  return text.split("\n").map((line, n) => {
    const frame = parseJson(`${file}:${n + 1}`, line.replaceAll("$ROOT", JSON.stringify(root).slice(1, -1)));
    if (!["host", "mapper"].includes(frame?.from) || typeof frame.body !== "string") throw new Error(`${file}:${n + 1} is not a frame of a recorded session`);
    return frame;
  });
}

/** Saves a finding's transcript as a session that `replay` accepts. */
export const writeSession = (file: string, transcript: Message[]) =>
  writeFileSync(file, transcript.map((m) => JSON.stringify({ t: 0, from: "host", body: JSON.stringify(m) }) + "\n").join(""));

export interface ReplayOptions {
  /** Require every reply to equal the recorded one. Default true. */
  compare?: boolean;
  /** Extra seeded mutations of each recorded transform. Default 0. */
  mutations?: number;
  /** Same seed, same mutations. Default 1. */
  seed?: number;
  /** Limit for one reply. Default 5000. */
  timeoutMs?: number;
}
export interface ReplayReport {
  requests: number;
  /** Replies compared with a recorded one. A session from `writeSession` has none, so its replay only checks that replies are valid. */
  compared: number;
  problems: string[];
}

/** Sends the recorded host requests, in order, to a mapper. Checks each reply and, with `compare`, that it equals the recorded one. */
export async function replay(manifest: Manifest, frames: Frame[], { compare = true, mutations = 0, seed = 1, timeoutMs = DEFAULT_TIMEOUT_MS }: ReplayOptions = {}): Promise<ReplayReport> {
  checkInteger("mutations", mutations);
  checkInteger("seed", seed);
  checkTimeout(timeoutMs);
  const problems = frames.filter((f) => f.error).map((f) => `recorded ${f.from} stream is broken after ${f.t}ms: ${f.error}`);
  const recorded = new Map(frames.filter((f) => f.from === "mapper" && !f.error).map((f) => JSON.parse(f.body)).map((m) => [m.id, m]));
  let client = new MapperClient(manifest, timeoutMs);
  let encoding: Encoding = "utf-16";
  let requests = 0;
  let compared = 0;
  const setup: [string, any][] = [];
  const send = async (method: string, params: any, label: string): Promise<any> => {
    requests++;
    try {
      const result = await client.request(method, params);
      if (method === "initialize") encoding = encodingOf(result);
      if (method === "openProject") for (const i of validateProject(result, manifest.dynamicConfig)) problems.push(`${label}: ${i.rule}: ${i.message}`);
      if (method === "transform") for (const i of validate(params.content, result, encoding)) if (i.level === "error") problems.push(`${label}: ${i.rule}: ${i.message}`);
      if (method === "initialize" || method === "openProject") setup.push([method, params]);
      return result;
    } catch (error) {
      if (!(error instanceof MapperFailure)) throw error;
      problems.push(`${label}: ${error.kind}: ${error.message}`);
      if (client.dead) {
        client = new MapperClient(manifest, timeoutMs);
        for (const [m, p] of setup) await client.request(m, p);
      }
    }
  };
  let stream = 0;
  try {
    for (const frame of frames) {
      if (frame.from !== "host" || frame.error) continue;
      const { id, method, params } = JSON.parse(frame.body);
      const result = await send(method, params, `${id} ${method}`);
      const expected = recorded.get(id);
      if (compare && expected) {
        compared++;
        if (JSON.stringify(expected.result) !== JSON.stringify(result)) problems.push(`${id} ${method}: reply differs from the recording`);
      }
      if (method === "transform")
        for (let n = 0; n < mutations; n++, stream++)
          await send(method, { ...params, content: mutate(params.content, random(seed, stream)) }, `${id} mutation ${n} (seed ${seed})`);
    }
  } finally {
    client.kill();
  }
  if (!requests && !problems.length) problems.push("the session has no request, so nothing was tested");
  return { requests, compared, problems };
}
