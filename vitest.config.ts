import { defineConfig } from "vitest/config";

// Every test starts real mapper, tsc or LSP processes, so the timeout covers a loaded machine, not a slow assertion.
export default defineConfig({ test: { include: ["test/*.test.ts"], maxConcurrency: 4, testTimeout: 60_000 } });
