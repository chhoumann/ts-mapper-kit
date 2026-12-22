import type { Segment } from "../../../src/protocol.ts";

const Kind = { Verbatim: 0, Alias: 2 } as const;

/** Builds virtual code and its span map together, so segments are ordered and in bounds by construction. */
export class Virtual {
  text = "";
  mappings: Segment[] = [];
  source: string;
  constructor(source: string) {
    this.source = source;
  }
  synth(code: string): this {
    this.text += code;
    return this;
  }
  verbatim(start: number, end: number): this {
    if (end > start) this.mappings.push([this.text.length, end - start, start, end - start, Kind.Verbatim]);
    return this.synth(this.source.slice(start, end));
  }
  alias(code: string, start: number, end: number): this {
    this.mappings.push([this.text.length, code.length, start, end - start, Kind.Alias]);
    return this.synth(code);
  }
}
