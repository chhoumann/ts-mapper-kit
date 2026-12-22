// The template mapper as an author working in bytes (Go, Rust) would write it: UTF-8 offsets, declared as such.
import { serve } from "../lib/serve.ts";
import { transform } from "../template/transform.ts";

/** Converts a UTF-16 range of `text` to a UTF-8 one. Builds one table, because counting from the start for each span is quadratic. */
function byteRanges(text: string) {
  const table = new Uint32Array(text.length + 1);
  let index = 0;
  let bytes = 0;
  for (const char of text) table[(index += char.length)] = bytes += Buffer.byteLength(char);
  return (start: number, length: number) => [table[start], table[start + length] - table[start]];
}

serve("tmpl", (raw, file, options) => {
  const content = raw.toWellFormed(); // what a UTF-8 language's JSON decoder does to a lone surrogate
  const result = transform(content, file, options);
  const inVirtual = byteRanges(result.text);
  const inSource = byteRanges(content);
  for (const s of result.mappings!) [s[0], s[1], s[2], s[3]] = [...inVirtual(s[0], s[1]), ...inSource(s[2], s[3])];
  for (const d of result.diagnostics!) [d.start, d.length] = inSource(d.start, d.length);
  return result;
}, "utf-8");
