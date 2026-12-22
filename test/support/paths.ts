import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "../..");
export const MAPPERS = join(ROOT, "test/mappers");
export const FIXTURES = join(ROOT, "test/fixtures");
