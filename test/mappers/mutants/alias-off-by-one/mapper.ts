// MUTANT: every alias span starts and ends one character late.
import { serve } from "../../lib/serve.ts";
import { transform } from "../../template/transform.ts";

serve("tmpl", (content, file, options) => {
  const result = transform(content, file, options);
  for (const s of result.mappings!) if (s[4] === 2) s[2]++;
  return result;
});
