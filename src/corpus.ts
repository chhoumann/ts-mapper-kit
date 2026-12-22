/** mulberry32: a small seedable PRNG, so every case is reproducible from (seed, case number). */
export function random(seed: number, stream = 0) {
  let state = (seed ^ Math.imul(stream + 1, 0x9e3779b9)) >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { int, pick: <T>(items: readonly T[]): T => items[int(items.length)] };
}

const NASTY = ["\0", "\u{1F600}", "e\u0301", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", "\uFFFD", "\uFEFF", "\u2028", "\r", "\r\n", "\n", "\t", "\"", "'", "`", "```", "~~~", "{", "}", "{{", "}}", "<", ">", "<!--", "-->", "---", "\\", "(", ")", "[", "]", "/*", "*/", "//", "$", "${", "__proto__", "constructor"];
const repeat = (text: string, size: number) => text.repeat(Math.ceil(size / text.length)).slice(0, size);

// Every input is well-formed Unicode. The host decodes files before it calls a mapper, so a mapper never receives a
// lone surrogate. Cutting a sample can split a surrogate pair, which toWellFormed() turns into U+FFFD, as the host does.

/** Hand-picked hostile inputs, derived from the sample so they stay relevant to any syntax. */
export function fixedCases(sample: string): [name: string, content: string][] {
  const opener = sample.slice(0, Math.ceil(sample.length * 0.7));
  const cases: [string, string][] = [
    ["empty", ""], ["newline", "\n"], ["nul", "\0"], ["nul-inside", sample.slice(0, 20) + "\0" + sample.slice(20)],
    ["bom", "\uFEFF" + sample], ["replacement-chars", `\uFFFD\uFFFD${sample}\uFFFD`],
    ["crlf", sample.replace(/\r?\n/g, "\r\n")], ["cr-only", sample.replace(/\r?\n/g, "\r")], ["mixed-eol", sample.replace(/\n/g, () => "\r\n\n").replace(/\n\n/g, "\n\r")],
    ["no-final-newline", sample.trimEnd()], ["truncated", opener], ["doubled", sample + sample], ["long-line-100k", repeat("x ", 100_000)],
    ["sample-as-100k-line", repeat(sample.replace(/\s+/g, " ") + " ", 100_000)], ["sample-100k", repeat(sample + "\n", 100_000)],
    ...["{", "[", "(", "<", "`", "\"", "> ", "- ", "{{", "{{ a", "<!--", "*_", "```\n"].map((t): [string, string] => [`nested ${JSON.stringify(t)}`, sample + repeat(t, 20_000)]),
    ...["```ts\n", "`", "\"", "{{ ", "<!-- ", "---\n", "/* ", "<a "].map((t): [string, string] => [`unclosed ${JSON.stringify(t)}`, `${sample}\n${t}${"abc ".repeat(12)}`]),
  ];
  return cases.map(([name, content]) => [name, content.toWellFormed()]);
}

/** Random edit of a sample: splice nasty tokens or the sample's own tokens, delete, duplicate or move slices. */
export function mutate(sample: string, rng: ReturnType<typeof random>, edits = 1 + rng.int(6)): string {
  const own = sample.match(/[\w$]+|\s+|[^\w\s]+/g) ?? [""];
  let text = sample;
  for (let i = 0; i < edits; i++) {
    const at = rng.int(text.length + 1);
    const slice = text.slice(at, at + 1 + rng.int(40));
    const op = rng.int(5);
    if (op === 0) text = text.slice(0, at) + rng.pick(NASTY) + text.slice(at);
    else if (op === 1) text = text.slice(0, at) + rng.pick(own) + text.slice(at);
    else if (op === 2) text = text.slice(0, at) + text.slice(at + slice.length);
    else if (op === 3) text = text.slice(0, at) + slice + text.slice(at);
    else {
      const to = rng.int(text.length + 1);
      text = text.slice(0, to) + slice + text.slice(to);
    }
  }
  return text.toWellFormed();
}
