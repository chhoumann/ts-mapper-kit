// Correct mappers must pass every check for any seed, warnings included.
import { describe, expect, test } from "vitest";
import { conform, GUIDE, TEMPLATES } from "./support/cli.ts";

describe.concurrent("no false alarms", () => {
  for (const [mapper, samples] of [["template", TEMPLATES], ["template-utf8", TEMPLATES], ["markdown", GUIDE]] as const)
    for (let seed = 1; seed <= 10; seed++)
      test(`${mapper}, seed ${seed}`, async () => {
        const { code, out } = await conform(mapper, ...samples, "--strict", "--seed", String(seed));
        expect(out).toContain("PASS for");
        expect(out).not.toMatch(/^(FAIL|WARN|ERROR)/m);
        expect(out.match(/^ok /gm)).toHaveLength(8);
        expect(code).toBe(0);
      });
});
