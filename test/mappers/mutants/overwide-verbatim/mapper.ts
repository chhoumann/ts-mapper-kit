// MUTANT: maps each expression to the whole {{ ... }} source range as verbatim (over-wide rename-eligible span).
import { serve } from "../../lib/serve.ts";
import { transform } from "../../template/transform.ts";

serve("tmpl", (content, file, options) => {
  const result = transform(content, file, options);
  for (const s of result.mappings!) if (content.startsWith("{{", s[2] - 2)) [s[2], s[3]] = [s[2] - 2, s[3] + 4];
  return result;
});
