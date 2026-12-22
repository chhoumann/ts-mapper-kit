// Types and constants of the TS 7.1.2 content mapper protocol (see typescript/schemas/contentmapper.schema.json).

export interface Message { jsonrpc?: string; id?: string | number | null; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string } }

export const POSITION_ENCODINGS = ["utf-8", "utf-16"] as const;
export type Encoding = (typeof POSITION_ENCODINGS)[number];
export const OUTPUT_EXTENSIONS = [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".json"];
/** What `diagnosticSource` must not be, ignoring case. */
export const RESERVED_SOURCES = ["typescript", "tsc", ...[...OUTPUT_EXTENSIONS, ".d.ts", ".d.mts", ".d.cts"].map((extension) => extension.slice(1))];

/** Verbatim text maps position by position, an atom as a unit. An alias is an atom that names the same symbol, spelled differently. */
export const SpanKind = { Verbatim: 0, Atom: 1, Alias: 2 } as const;
/** The feature bits of a span that omits them. */
export const ALL_FEATURES = 0xfffff;

/** `kind` is a `SpanKind` in a valid segment. */
export type Segment = [virtualStart: number, virtualLength: number, originalStart: number, originalLength: number, kind: number, features?: number];
/** Policy 0 drops diagnostics in the virtual range. Policy 1 also reports `message` if there were none. */
type Directive = [originalStart: number, originalLength: number, virtualStart: number, virtualEnd: number, policy: 0 | 1, message?: number];
export interface Output {
  text: string;
  extension: string;
  mappings?: Segment[] | null;
  diagnosticDirectives?: { unusedExpectDirectiveDiagnostics: { code: number; messageText: string }[]; directives: Directive[] };
}
export interface Diagnostic { messageText: string; start: number; length: number; code: number }
export interface ProjectResult { configIdentity?: string | null; watchedFiles?: string[] | null; optionDiagnostics?: { messageText: string; code: number }[] | null }
export interface TransformResult extends Output { diagnostics?: Diagnostic[]; supplemental?: Output[] }
