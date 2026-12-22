// MUTANT: UTF-8 byte offsets reported as UTF-16, everywhere.
import { serve } from "../../lib/serve.ts";
import { transform } from "../../template/transform.ts";

serve("tmpl", (content, file, options) => {
  const result = transform(content, file, options);
  const bytes = (offset: number) => Buffer.byteLength(content.slice(0, offset));
  for (const s of result.mappings!) [s[2], s[3]] = [bytes(s[2]), bytes(s[2] + s[3]) - bytes(s[2])];
  return result;
});
