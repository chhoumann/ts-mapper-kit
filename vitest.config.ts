import { join } from "node:path";
import { defineConfig } from "vitest/config";

// Every test starts real processes, and one conform run starts about 17 mappers at once. Two tests at a time per file keep
// the CPU busy. More only makes processes miss the 5 seconds that TypeScript allows for startup.
// The timeout covers a loaded machine, not a slow assertion.
// The compile cache keeps the stripped TypeScript of the test mappers. Without it, each of the dozens of mapper processes in
// a conform run loads Node's type stripper again, which is about half of the suite's CPU time.
export default defineConfig({
  test: {
    include: ["test/*.test.ts"],
    maxConcurrency: 2,
    testTimeout: 180_000,
    env: { NODE_COMPILE_CACHE: join(import.meta.dirname, "node_modules/.cache/node-compile") },
  },
});
