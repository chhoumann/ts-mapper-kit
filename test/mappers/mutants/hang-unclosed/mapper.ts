// MUTANT: catastrophic regex backtracking when "{{" is never closed.
import { serve } from "../../lib/serve.ts";
import { transform } from "../../template/transform.ts";

serve("tmpl", (content, file, options) => {
  /\{\{(\s*[\w.]+\s*)+\}\}/.test(content.slice(content.lastIndexOf("{{")));
  return transform(content, file, options);
});
