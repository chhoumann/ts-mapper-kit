// The template mapper as an author working in bytes (Go, Rust) would write it: UTF-8 offsets, declared as such.
import { serve } from "../lib/serve.ts";
import { transform } from "../template/transform.ts";

const bytes = (text: string, start: number, length: number) => [Buffer.byteLength(text.slice(0, start)), Buffer.byteLength(text.slice(start, start + length))];

serve("tmpl", (raw, file, options) => {
  const content = raw.toWellFormed(); // what a UTF-8 language's JSON decoder does to a lone surrogate
  const result = transform(content, file, options);
  for (const s of result.mappings!) [s[0], s[1], s[2], s[3]] = [...bytes(result.text, s[0], s[1]), ...bytes(content, s[2], s[3])];
  for (const d of result.diagnostics!) [d.start, d.length] = bytes(content, d.start, d.length);
  return result;
}, "utf-8");
