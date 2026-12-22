// MUTANT: locates mapped text with indexOf, so a segment can point at identical text elsewhere in the file.
import { serve } from "../../lib/serve.ts";
import { transform } from "../../template/transform.ts";

serve("tmpl", (content, file, options) => {
  const result = transform(content, file, options);
  // Split member paths into one segment per name, each located by first occurrence.
  result.mappings = result.mappings!.flatMap((s) => {
    const code = result.text.slice(s[0], s[0] + s[1]);
    if (s[4] !== 0 || !/^[\s\w$.]+$/.test(code)) return [s];
    return [...code.matchAll(/[\w$]+/g)].map((m): typeof s => [s[0] + m.index, m[0].length, content.indexOf(m[0]), m[0].length, 0]);
  });
  return result;
});
