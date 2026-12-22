import { isAbsolute } from "node:path";
import { ALL_FEATURES, OUTPUT_EXTENSIONS, SpanKind, type Encoding, type Output, type ProjectResult, type Segment, type TransformResult } from "./protocol.ts";

export type ValidationRule =
  | "schema" | "config-identity" | "watched-files" | "diagnostic-bounds"
  | "span-kind" | "span-features" | "span-bounds" | "span-order" | "span-verbatim" | "span-cuts-word"
  | "directive-bounds" | "directive-overlap" | "directive-policy" | "directive-message";
interface Issue { level: "error" | "warn"; rule: ValidationRule; message: string }

export const isIdentifierPart = (c: string | undefined) => c !== undefined && /[\p{ID_Continue}$]/u.test(c);
const isInt = (n: unknown): n is number => Number.isInteger(n) && Math.abs(n as number) <= 0x7fffffff;

/** Converts offsets in the mapper's encoding to JS string indices. Returns undefined out of range or inside a character. */
function indexer(text: string, encoding: Encoding): (offset: number) => number | undefined {
  if (encoding === "utf-16")
    return (i) => (i < 0 || i > text.length || (/[\uDC00-\uDFFF]/.test(text[i] ?? "") && /[\uD800-\uDBFF]/.test(text[i - 1] ?? "")) ? undefined : i);
  const table = new Map<number, number>([[0, 0]]);
  let bytes = 0;
  let index = 0;
  for (const char of text) table.set((bytes += Buffer.byteLength(char)), (index += char.length));
  return (i) => table.get(i);
}

/** Segments with offsets normalised to JS string indices. Only call on output that passed `validate`. */
export function normalise(source: string, output: Output, encoding: Encoding): Segment[] {
  const inVirtual = indexer(output.text, encoding);
  const inSource = indexer(source, encoding);
  return (output.mappings ?? []).map(([vs, vl, os, ol, kind, features]) => {
    const [v, o] = [inVirtual(vs)!, inSource(os)!];
    return [v, inVirtual(vs + vl)! - v, o, inSource(os + ol)! - o, kind, features ?? ALL_FEATURES];
  });
}

const isList = (value: unknown, item: (entry: unknown) => boolean) => value == null || (Array.isArray(value) && value.every(item));
const isObject = (value: unknown) => typeof value === "object" && value !== null;
const isTuple = (value: unknown[]) => value.length >= 5 && value.length <= 6 && value.every(isInt);
const isDiagnostic = (value: { messageText: string; code: number }) => isObject(value) && typeof value.messageText === "string" && isInt(value.code);

const projectIssue = (rule: ValidationRule, message: string): Issue[] => [{ level: "error", rule, message: `openProject ${message}` }];

/** Applies the checks the TS 7.1.2 host makes to an `openProject` result. It accepts null as an empty one. */
export function validateProject(result: ProjectResult | null | undefined, dynamicConfig: boolean): Issue[] {
  if (result == null) result = {};
  if (typeof result !== "object" || Array.isArray(result)) return projectIssue("schema", "result is not an object");
  const { configIdentity, watchedFiles, optionDiagnostics } = result;
  if (configIdentity != null && typeof configIdentity !== "string") return projectIssue("schema", "configIdentity is not a string");
  if (!isList(watchedFiles, (file) => typeof file === "string")) return projectIssue("schema", "watchedFiles is not a list of strings");
  if (!isList(optionDiagnostics, (d) => isDiagnostic(d as never))) return projectIssue("schema", "optionDiagnostics is not a list of diagnostics with messageText and an integer code");
  if (dynamicConfig && !configIdentity) return projectIssue("config-identity", 'returned no configIdentity, which "dynamicConfig": true in package.json requires');
  if (!dynamicConfig && (configIdentity || watchedFiles?.length)) return projectIssue("config-identity", 'returned configIdentity or watchedFiles, which need "dynamicConfig": true in package.json');
  const relative = watchedFiles?.find((file) => !isAbsolute(file));
  return relative === undefined ? [] : projectIssue("watched-files", `returned the relative path ${JSON.stringify(relative)} in watchedFiles`);
}

/** Names the first container of the wrong type, so the checks below can iterate safely. */
function malformedPart(result: TransformResult): string | undefined {
  if (!isList(result.diagnostics, isObject)) return "diagnostics";
  if (!isList(result.supplemental, isObject)) return "supplemental";
  for (const output of [result, ...(result.supplemental ?? [])]) {
    if (!isList(output.mappings, Array.isArray)) return "mappings";
    if (!isList(output.diagnosticDirectives?.directives, Array.isArray)) return "diagnosticDirectives.directives";
    if (!isList(output.diagnosticDirectives?.unusedExpectDirectiveDiagnostics, isObject)) return "diagnosticDirectives.unusedExpectDirectiveDiagnostics";
  }
  return undefined;
}

/** Applies the schema and the checks the TS 7.1.2 host makes, plus static rename heuristics (warnings). */
export function validate(source: string, result: TransformResult, encoding: Encoding): Issue[] {
  const issues: Issue[] = [];
  const add = (level: Issue["level"], rule: ValidationRule, message: string) => issues.push({ level, rule, message });
  if (typeof result !== "object" || result === null) return [{ level: "error", rule: "schema", message: "transform result is not an object" }];
  const malformed = malformedPart(result);
  if (malformed) return [{ level: "error", rule: "schema", message: `${malformed} has the wrong type` }];
  const inSource = indexer(source, encoding);

  for (const [n, d] of (result.diagnostics ?? []).entries()) {
    if (!isDiagnostic(d) || !isInt(d.start) || !isInt(d.length)) add("error", "schema", `diagnostics[${n}] needs messageText and integers for start, length and code`);
    else if (inSource(d.start) === undefined || d.length < 0 || inSource(d.start + d.length) === undefined)
      add("error", "diagnostic-bounds", `diagnostics[${n}] range [${d.start}, +${d.length}) is not a valid ${encoding} range of the source`);
  }

  const outputs: [string, Output][] = [["", result], ...(result.supplemental ?? []).map((o, i): [string, Output] => [`supplemental[${i}].`, o])];
  for (const [at, output] of outputs) {
    if (typeof output.text !== "string") return [...issues, { level: "error", rule: "schema", message: `${at}text is not a string` }];
    if (!OUTPUT_EXTENSIONS.includes(output.extension)) add("error", "schema", `${at}extension ${JSON.stringify(output.extension)} is not supported`);
    const inVirtual = indexer(output.text, encoding);

    let previousEnd = 0;
    for (const [n, segment] of (output.mappings ?? []).entries()) {
      const where = `${at}mappings[${n}] ${JSON.stringify(segment)}`;
      if (!isTuple(segment)) {
        add("error", "schema", `${where} is not a tuple of 5 or 6 integers`);
        continue;
      }
      const [vs, vl, os, ol, kind, features = 0] = segment;
      if (!Object.values<number>(SpanKind).includes(kind)) add("error", "span-kind", `${where} has an unknown kind`);
      if (features < 0 || features > ALL_FEATURES) add("error", "span-features", `${where} has unknown feature bits`);
      const [v0, v1, o0, o1] = [inVirtual(vs), inVirtual(vs + vl), inSource(os), inSource(os + ol)];
      if (vl < 0 || ol < 0 || v0 === undefined || v1 === undefined || o0 === undefined || o1 === undefined) {
        const side = v0 === undefined || v1 === undefined || vl < 0 ? "virtual" : "source";
        add("error", "span-bounds", `${where} is out of range or splits a character in the ${side} text (${encoding})`);
        continue;
      }
      if (vs < previousEnd) add("error", "span-order", `${where} overlaps or precedes the previous segment (ends at ${previousEnd})`);
      previousEnd = vs + vl;
      const [virtualText, sourceText] = [output.text.slice(v0, v1), source.slice(o0, o1)];
      if (kind === SpanKind.Verbatim && virtualText !== sourceText)
        add("error", "span-verbatim", `${where} is verbatim but maps ${JSON.stringify(virtualText.slice(0, 40))} to ${JSON.stringify(sourceText.slice(0, 40))}`);
      const cutsWord = (text: string, i: number) => isIdentifierPart(text[i - 1]) && isIdentifierPart(text[i]);
      if (ol > 0 && ((cutsWord(source, o0) && !cutsWord(output.text, v0)) || (cutsWord(source, o1) && !cutsWord(output.text, v1))))
        add("warn", "span-cuts-word", `${where} maps a whole word to part of a source word: ${JSON.stringify(source.slice(Math.max(0, o0 - 8), o1 + 8))}`);
    }

    const { directives = [], unusedExpectDirectiveDiagnostics: unused = [] } = output.diagnosticDirectives ?? {};
    for (const [n, d] of unused.entries()) if (!isDiagnostic(d)) add("error", "schema", `${at}unusedExpectDirectiveDiagnostics[${n}] needs messageText and an integer code`);
    let directiveEnd = 0;
    for (const [n, d] of [...directives.entries()].toSorted((a, b) => a[1][2] - b[1][2])) {
      const where = `${at}directives[${n}] ${JSON.stringify(d)}`;
      if (!isTuple(d)) {
        add("error", "schema", `${where} is not a tuple of 5 or 6 integers`);
        continue;
      }
      const [os, ol, vs, ve, policy, message] = d;
      if (inVirtual(vs) === undefined || inVirtual(ve) === undefined || ve < vs) add("error", "directive-bounds", `${where} has an invalid virtual range`);
      if (vs < directiveEnd) add("error", "directive-overlap", `${where} overlaps another directive`);
      directiveEnd = ve;
      if (policy !== 0 && policy !== 1) add("error", "directive-policy", `${where} has an unknown policy`);
      if (policy === 1 && (ol < 0 || inSource(os) === undefined || inSource(os + ol) === undefined)) add("error", "directive-bounds", `${where} has an invalid source range`);
      if (policy === 1 && (message === undefined ? unused.length !== 1 : !unused[message])) add("error", "directive-message", `${where} does not select an unused-expect diagnostic`);
    }
  }
  return issues;
}
