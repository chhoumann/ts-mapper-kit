// JSONL sessions: one frame per line, `{ t, from: "host" | "mapper", body }`, with the project root written as $ROOT.
import { readFileSync, writeFileSync } from "node:fs";
import { MapperClient, MapperFailure, type Manifest } from "./client.ts";
import { mutate, random } from "./corpus.ts";
import type { Message } from "./framing.ts";
import { validate, type Encoding } from "./validate.ts";

export interface Frame {
  /** Milliseconds since the recording started. */
  t: number;
  from: "host" | "mapper";
  body: string;
  /** Set on the last frame of a side whose bytes stopped being valid frames. */
  error?: string;
}

/** Reads a session and puts `root` in place of $ROOT. */
export const readSession = (file: string, root = "/project"): Frame[] =>
  readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line.replaceAll("$ROOT", JSON.stringify(root).slice(1, -1))));

/** Saves a finding's transcript as a session that `replay` accepts. */
export const writeSession = (file: string, transcript: Message[]) =>
  writeFileSync(file, transcript.map((m) => JSON.stringify({ t: 0, from: "host", body: JSON.stringify(m) }) + "\n").join(""));

export interface ReplayOptions {
  /** Require every reply to equal the recorded one. Default true. */
  compare?: boolean;
  /** Extra seeded mutations of each recorded transform. Default 0. */
  mutations?: number;
  seed?: number;
  timeoutMs?: number;
}
export interface ReplayReport { requests: number; problems: string[] }

/** Sends the recorded host requests, in order, to a mapper. Checks each reply and, with `compare`, that it equals the recorded one. */
export async function replay(manifest: Manifest, frames: Frame[], { compare = true, mutations = 0, seed = 1, timeoutMs = 2000 }: ReplayOptions = {}): Promise<ReplayReport> {
  const problems = frames.filter((f) => f.error).map((f) => `recorded ${f.from} stream is broken after ${f.t}ms: ${f.error}`);
  const recorded = new Map(frames.filter((f) => f.from === "mapper" && !f.error).map((f) => JSON.parse(f.body)).map((m) => [m.id, m]));
  let client = new MapperClient(manifest, timeoutMs);
  let encoding: Encoding = "utf-16";
  let requests = 0;
  const setup: [string, any][] = [];
  const send = async (method: string, params: any, label: string): Promise<any> => {
    requests++;
    try {
      const result = await client.request(method, params);
      if (method === "initialize") encoding = result.positionEncoding;
      if (method === "transform") for (const i of validate(params.content, result, encoding)) if (i.level === "error") problems.push(`${label}: ${i.rule}: ${i.message}`);
      return result;
    } catch (error) {
      problems.push(`${label}: ${(error as MapperFailure).kind}: ${(error as Error).message}`);
      if (client.dead) {
        client = new MapperClient(manifest, timeoutMs);
        for (const [m, p] of setup) await client.request(m, p);
      }
    }
  };
  let stream = 0;
  for (const frame of frames) {
    if (frame.from !== "host" || frame.error) continue;
    const { id, method, params } = JSON.parse(frame.body);
    const result = await send(method, params, `${id} ${method}`);
    if (method === "initialize" || method === "openProject") setup.push([method, params]);
    const expected = recorded.get(id);
    if (compare && expected && JSON.stringify(expected.result) !== JSON.stringify(result)) problems.push(`${id} ${method}: reply differs from the recording`);
    if (method === "transform")
      for (let n = 0; n < mutations; n++, stream++)
        await send(method, { ...params, content: mutate(params.content, random(seed, stream)) }, `${id} mutation ${n} (seed ${seed})`);
  }
  client.kill();
  return { requests, problems };
}
