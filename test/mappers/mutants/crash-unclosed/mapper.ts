// MUTANT: dies on an unclosed "{{" (the error escapes to the event loop).
import { serve } from "../../lib/serve.ts";
import { transform } from "../../template/transform.ts";

serve("tmpl", (content, file, options) => {
  const result = transform(content, file, options);
  if (result.diagnostics!.length) process.exit(1);
  return result;
});
