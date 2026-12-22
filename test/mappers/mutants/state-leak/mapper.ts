// MUTANT: caches results by file name only, so an edited file returns stale output.
import { serve } from "../../lib/serve.ts";
import { transform } from "../../template/transform.ts";

const cache = new Map<string, ReturnType<typeof transform>>();
serve("tmpl", (content, file, options) => {
  if (!cache.has(file)) cache.set(file, transform(content, file, options));
  return cache.get(file)!;
});
