// Types for the TS 7.1.2 content mapper protocol (see typescript/schemas/contentmapper.schema.json).

/** Kind 0 is verbatim text, 1 is an atom that maps as a unit, 2 is an alias: the same symbol, spelled differently. */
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
export interface TransformResult extends Output { diagnostics?: Diagnostic[]; supplemental?: Output[] }
