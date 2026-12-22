import { serve } from "../lib/serve.ts";
import { transform } from "./transform.ts";

serve("md", transform);
