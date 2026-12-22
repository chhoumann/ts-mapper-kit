import { Decoder, encode } from "../../../src/framing.ts";
import type { Message } from "../../../src/protocol.ts";
import type { ProjectResult } from "../../../src/protocol.ts";
import type { Transform } from "./transform.ts";

/** Runs a transform as a TS 7.1.2 content mapper on stdio. JS string offsets are UTF-16, so that is the default encoding. */
export function serve(diagnosticSource: string, transform: Transform, positionEncoding: "utf-8" | "utf-16" = "utf-16", openProject: (options: unknown) => ProjectResult = () => ({})) {
  const projects = new Map<string, unknown>();
  const decoder = new Decoder();
  const methods: Record<string, (params: any) => unknown> = {
    initialize: () => ({ positionEncoding, diagnosticSource }),
    openProject: (p) => (projects.set(p.projectHandle, p.options ?? {}), openProject(p.options)),
    closeProject: (p) => (projects.delete(p.projectHandle), null),
    transform: (p) => {
      try {
        return transform(p.content, p.fileName, projects.get(p.projectHandle));
      } catch (error) {
        // A crash disables the mapper for the whole tsc/LSP process; a diagnostic only fails this file.
        const messageText = `Internal mapper error: ${error instanceof Error ? error.message : error}`;
        return { text: "export {};\n", extension: ".ts", diagnostics: [{ messageText, start: 0, length: 0, code: 1 }] };
      }
    },
  };
  process.stdin.on("data", (chunk: Buffer) => {
    for (const { message } of decoder.push(chunk)) process.stdout.write(encode(reply(message)));
  });
  function reply({ id, method, params }: Message) {
    const handler = methods[method ?? ""];
    if (!handler) return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
    return { jsonrpc: "2.0", id, result: handler(params) };
  }
}
