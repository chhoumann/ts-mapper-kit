import type { Diagnostic, Output } from "../../../src/protocol.ts";
import type { Transform } from "../lib/transform.ts";
import { Virtual } from "../lib/virtual.ts";
import { scan, type Item } from "./scan.ts";

const Code = { MustFailPassed: 1001, BadRef: 1002, BadFlag: 1003 } as const;
const NAME = "[\\p{ID_Start}_$][\\p{ID_Continue}$]*";
const REF = new RegExp(`^(${NAME}(?:\\.${NAME})*)(?:#(${NAME}))?(?:\\(\\))?$`, "u");
const EXTENSIONS: Record<string, string> = { ts: ".ts", typescript: ".ts", tsx: ".tsx" };

/**
 * Checks Markdown in place:
 *   ```ts                              the fence must type-check, as its own module
 *   ```ts must-fail                    the fence must not type-check (imports still must)
 *   ```ts no-check                     ignored
 *   <!--ts import { x } from "y" -->   names that prose can reference
 *   `x.member`<!--ts-->                must resolve; `Type#member` refers to an instance member
 *
 * Option `reveal: true` drops the must-fail contracts, so tsc prints the errors they hide.
 */
export const transform: Transform = (md, _file, options: { reveal?: boolean } = {}) => {
  const prose = new Virtual(md);
  const diagnostics: Diagnostic[] = [];
  const supplemental: Output[] = [];
  for (const item of scan(md)) {
    if (item.kind === "import") prose.verbatim(item.start, item.end).synth("\n;\n");
    else if (item.kind === "ref") reference(prose, item, diagnostics);
    else {
      const output = fence(md, item, diagnostics, options);
      if (output) supplemental.push(output);
    }
  }
  prose.synth("export {};\n");
  return { text: prose.text, extension: ".ts", mappings: prose.mappings, diagnostics, supplemental };
};

function reference(out: Virtual, { start, end }: Item & { kind: "ref" }, diagnostics: Diagnostic[]) {
  const match = REF.exec(out.source.slice(start, end));
  if (!match) {
    diagnostics.push({ messageText: "A checked reference must be a symbol path such as `client.retry` or `Client#retry`.", start, length: end - start, code: Code.BadRef });
    return;
  }
  const [, path, member] = match;
  if (member === undefined) out.synth("void (").verbatim(start, start + path.length).synth(");\n");
  else {
    const from = start + path.length + 1;
    out.synth("void (undefined! as ").verbatim(start, start + path.length).synth(").").verbatim(from, from + member.length).synth(";\n");
  }
}

function fence(md: string, { info, infoStart, lines }: Item & { kind: "fence" }, diagnostics: Diagnostic[], options: { reveal?: boolean }): Output | undefined {
  const [language = "", ...flags] = info.trim().split(/\s+/);
  const extension = Object.hasOwn(EXTENSIONS, language) ? EXTENSIONS[language] : undefined;
  if (!extension || flags.includes("no-check")) return undefined;
  const out = new Virtual(md);
  let body = 0; // virtual offset where the import block ends
  let inImport = false;
  let inBody = false;
  for (const [start, end] of joinLines(lines)) out.verbatim(start, end);
  for (const line of out.text.split(/(?<=\n)/)) {
    if (!inBody) {
      inImport ||= /^\s*import\b/.test(line);
      if (inImport || /^\s*(\/\/.*)?\s*$/.test(line)) body += line.length;
      else inBody = true;
      if (/["'];?\s*$/.test(line)) inImport = false;
    }
  }
  const codeEnd = out.text.length;
  out.synth("\nexport {};\n");
  const output: Output = { text: out.text, extension, mappings: out.mappings };
  const at = flags.indexOf("must-fail");
  if (at < 0) return output;
  const flagStart = infoStart + info.indexOf("must-fail");
  if (/^TS\d+$/.test(flags[at + 1] ?? "")) {
    const code = flags[at + 1];
    const start = infoStart + info.indexOf(code, info.indexOf("must-fail"));
    diagnostics.push({ messageText: `must-fail cannot check for ${code}: content mappers never see TypeScript's diagnostics. Remove the code.`, start, length: code.length, code: Code.BadFlag });
  }
  if (!options.reveal)
    output.diagnosticDirectives = {
      unusedExpectDirectiveDiagnostics: [{ code: Code.MustFailPassed, messageText: "This example is documented as must-fail, but it type-checks." }],
      directives: [[flagStart, "must-fail".length, body, codeEnd, 1]],
    };
  return output;
}

/** Merges adjacent lines, so a fence outside a blockquote is one segment and multi-line errors keep exact ranges. */
function joinLines(lines: [number, number][]): [number, number][] {
  const merged: [number, number][] = [];
  for (const [start, end] of lines) {
    const last = merged.at(-1);
    if (last && last[1] === start) last[1] = end;
    else merged.push([start, end]);
  }
  return merged;
}
