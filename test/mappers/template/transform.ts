import type { Diagnostic } from "../../../src/protocol.ts";
import type { Transform } from "../lib/transform.ts";
import { Virtual } from "../lib/virtual.ts";

/**
 * Sample mapper for a small template language:
 *   @use { user } from "./user"      becomes an import
 *   {{ user.name }}                  becomes a type-checked expression
 *   {{ user.first-name }}            kebab-case members alias camelCase ones (firstName)
 */
export const transform: Transform = (content) => {
  const out = new Virtual(content);
  const diagnostics: Diagnostic[] = [];
  let at = 0;
  while (at < content.length) {
    if ((at === 0 || content[at - 1] === "\n") && content.startsWith("@use ", at)) {
      const newline = content.indexOf("\n", at);
      const end = newline < 0 ? content.length : newline;
      out.synth("import ").verbatim(at + 5, end).synth(";\n");
      at = end;
      continue;
    }
    if (content.startsWith("{{", at)) {
      const close = content.indexOf("}}", at + 2);
      if (close < 0) {
        diagnostics.push({ messageText: "Unclosed '{{'.", start: at, length: 2, code: 100 });
        break;
      }
      out.synth("__out(");
      expression(out, content, at + 2, close);
      out.synth(");\n");
      at = close + 2;
      continue;
    }
    at++;
  }
  out.synth("declare function __out(value: string | number): void;\nexport {};\n");
  return { text: out.text, extension: ".ts", mappings: out.mappings, diagnostics };
};

function expression(out: Virtual, content: string, start: number, end: number) {
  const code = content.slice(start, end);
  if (!/^\s*[\w$]+(\.[\w$-]+)*\s*$/.test(code) || !code.includes("-")) return void out.verbatim(start, end);
  let at = start;
  for (const part of code.split(/(\.)/)) {
    const name = part.trim();
    if (name.includes("-")) {
      const from = at + part.indexOf(name);
      out.alias(name.replace(/-+(.?)/g, (_, c: string) => c.toUpperCase()), from, from + name.length);
    } else out.verbatim(at, at + part.length);
    at += part.length;
  }
}
