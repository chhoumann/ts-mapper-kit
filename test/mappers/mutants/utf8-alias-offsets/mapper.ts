// MUTANT: UTF-8 byte offsets reported as UTF-16, but only for non-verbatim segments, which the host cannot check.
import { serve } from "../../lib/serve.ts";
import { transform } from "../../template/transform.ts";

serve("tmpl", (content, file, options) => {
  const result = transform(content, file, options);
  for (const s of result.mappings!) if (s[4] !== 0) s[2] = Buffer.byteLength(content.slice(0, s[2]));
  return result;
});
