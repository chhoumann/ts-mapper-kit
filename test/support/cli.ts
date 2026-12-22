import { join } from "node:path";
import { ROOT } from "./paths.ts";
import { run } from "./project.ts";

export const TEMPLATES = ["--sample", "test/fixtures/template/welcome.tmpl", "--sample", "test/fixtures/template/ascii.tmpl"];
export const GUIDE = ["--sample", "test/fixtures/api/docs/guide.md"];

/** Runs the built CLI from the repository root. */
export const cli = (...args: string[]) => run(process.execPath, ["dist/cli.js", ...args], ROOT);
export const conform = (mapper: string, ...args: string[]) => cli("conform", join("test/mappers", mapper), ...args);
