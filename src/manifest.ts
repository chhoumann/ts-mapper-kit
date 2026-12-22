import { realpathSync } from "node:fs";
import { join } from "node:path";
import { parseJson, readText } from "./input.ts";
import { OUTPUT_EXTENSIONS } from "./protocol.ts";

export interface Manifest {
  dir: string;
  name: string;
  exec: string[];
  /** Empty if the package leaves them to `tsconfig.json`. */
  extensions: string[];
  dynamicConfig: boolean;
}

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/** Reads `typescript.contentMapper` from the package in `dir`, and rejects what TypeScript 7.1.2 rejects. */
export function loadManifest(dir: string): Manifest {
  const file = join(dir, "package.json");
  const pkg = parseJson(file, readText("the mapper package's", file));
  const { exec, extensions = [], dynamicConfig } = pkg?.typescript?.contentMapper ?? {};
  if (!isStrings(exec) || !exec[0]) throw new Error(`${file} does not declare typescript.contentMapper.exec as a non-empty array of strings, such as ["node", "./mapper.js"]`);
  if (typeof pkg.name !== "string" || !pkg.name) throw new Error(`${file} has no "name", which TypeScript requires`);
  if (!isStrings(extensions)) throw new Error(`${file}: typescript.contentMapper.extensions must be an array of strings`);
  for (const extension of extensions) {
    if (!/^\.[^/\\]*$/.test(extension)) throw new Error(`${file}: extension "${extension}" must begin with "." and contain no path separator`);
    if (OUTPUT_EXTENSIONS.some((builtIn) => extension.toLowerCase().endsWith(builtIn))) throw new Error(`${file}: extension "${extension}" ends in one that TypeScript handles itself`);
  }
  return { dir: realpathSync(dir), name: pkg.name, exec, extensions, dynamicConfig: dynamicConfig === true };
}
