import { defineConfig } from "vitest/config";

// Every test starts real processes, and one conform run starts about 17 mappers at once. Two tests at a time per file keep
// the CPU busy. More only makes processes miss the 5 seconds that TypeScript allows for startup.
// The timeout covers a loaded machine, not a slow assertion.
export default defineConfig({ test: { include: ["test/*.test.ts"], maxConcurrency: 2, testTimeout: 180_000 } });
