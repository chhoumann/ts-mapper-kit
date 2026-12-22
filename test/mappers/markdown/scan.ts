// Single-pass Markdown scanner for the three things the mapper checks. Everything else is prose and is ignored.
export type Item =
  | { kind: "fence"; info: string; infoStart: number; lines: [start: number, end: number][] }
  | { kind: "import"; start: number; end: number }
  | { kind: "ref"; start: number; end: number };

const FENCE = /^((?:[ \t]*>)*)[ \t]*(`{3,}|~{3,})([^\n]*)$/;
const REF_MARKER = /^<!--\s*ts\s*-->/;

export function scan(md: string): Item[] {
  const items: Item[] = [];
  const lineEnd = (at: number) => {
    const newline = md.indexOf("\n", at);
    return newline < 0 ? md.length : newline;
  };
  let line = 0;
  while (line < md.length) {
    const end = lineEnd(line);
    const fence = FENCE.exec(md.slice(line, end).replace(/\r$/, ""));
    if (fence && !(fence[2][0] === "`" && fence[3].includes("`"))) line = readFence(line, end, fence);
    else line = readInline(line, end);
  }
  return items;

  function readFence(start: number, headerEnd: number, [header, quote, marker, info]: RegExpExecArray): number {
    const close = new RegExp(`^[ \\t]*${marker[0] === "`" ? "`" : "~"}{${marker.length},}[ \\t\\r]*$`);
    const depth = quote.split(">").length - 1;
    const lines: [number, number][] = [];
    let at = headerEnd + 1;
    for (; at < md.length; at = lineEnd(at) + 1) {
      const end = lineEnd(at);
      let from = at;
      for (let d = 0; d < depth; d++) {
        const prefix = /^[ \t]*> ?/.exec(md.slice(from, end));
        if (!prefix) return finish(at); // leaving the blockquote closes the fence
        from += prefix[0].length;
      }
      if (close.test(md.slice(from, end))) return finish(end + 1);
      lines.push([from, Math.min(end + 1, md.length)]);
    }
    return finish(md.length);

    function finish(next: number) {
      items.push({ kind: "fence", info, infoStart: start + header.length - info.length, lines });
      return next;
    }
  }

  /** Handles code spans and HTML comments that open on this line. Returns where the next line-level scan resumes. */
  function readInline(at: number, end: number): number {
    while (at < end) {
      const token = /`+|<!--|\\/g;
      token.lastIndex = at;
      const m = token.exec(md.slice(0, end));
      if (!m) break;
      const next = m.index + m[0].length;
      if (m[0] === "\\") at = next + 1;
      else if (m[0] === "<!--") {
        const close = md.indexOf("-->", next);
        if (close < 0) return /\S/.test(md.slice(md.lastIndexOf("\n", m.index) + 1, m.index)) ? end + 1 : md.length;
        const directive = /^\s*ts\s+(?=import\b)/.exec(md.slice(next, close));
        if (directive) items.push({ kind: "import", start: next + directive[0].length, end: close });
        at = close + 3;
        end = lineEnd(at);
      } else {
        const close = closing(m[0].length, next, end);
        if (close < 0) at = next;
        else {
          const after = close + m[0].length;
          const marker = REF_MARKER.exec(md.slice(after, after + 32));
          if (marker) items.push({ kind: "ref", start: next, end: close });
          at = after + (marker?.[0].length ?? 0);
        }
      }
    }
    return Math.max(at, end + 1);
  }

  /** A code span closes at the next backtick run of the same length on the same line. */
  function closing(length: number, from: number, end: number): number {
    for (const run of md.slice(from, end).matchAll(/`+/g)) if (run[0].length === length) return from + run.index;
    return -1;
  }
}
