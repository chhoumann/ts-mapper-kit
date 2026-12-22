// Checks on what a caller passes in. Each error names the input and what would be valid.
import { readFileSync } from "node:fs";
import { getSystemErrorMessage } from "node:util";

export function readText(what: string, file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`cannot read ${what} "${file}": ${getSystemErrorMessage((error as NodeJS.ErrnoException).errno!)}`, { cause: error });
  }
}

export function parseJson(what: string, text: string): any {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${what} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
}

/** The default maximum is what the 32-bit random number generator can tell apart. */
export function checkInteger(name: string, value: number, min = 0, max = 2 ** 32 - 1) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer from ${min} to ${max}, got ${value}`);
}

/** The longest TypeScript waits for a mapper: its limit for `initialize`. It has none for other requests. */
export const DEFAULT_TIMEOUT_MS = 5000;
/** The maximum is the longest delay `setTimeout` accepts. It turns a longer one into 1ms. */
export const checkTimeout = (value: number) => checkInteger("timeout in milliseconds", value, 1, 2 ** 31 - 1);
