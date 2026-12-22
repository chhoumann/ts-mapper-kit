// MUTANT: decodes each stdin chunk to a string on its own, corrupting characters split across chunks.
import { encode } from "../../../../src/framing.ts";
import { transform } from "../../template/transform.ts";

let buffer = "";
process.stdin.on("data", (chunk: Buffer) => {
  buffer += chunk.toString("utf8");
  for (;;) {
    const header = /^Content-Length: (\d+)\r\n\r\n/.exec(buffer);
    if (!header) return;
    let end = header[0].length;
    for (let bytes = 0; bytes < Number(header[1]); end++) {
      if (end >= buffer.length) return;
      const point = buffer.codePointAt(end)!;
      if (point > 0xffff) end++;
      bytes += Buffer.byteLength(String.fromCodePoint(point));
    }
    const { id, method, params } = JSON.parse(buffer.slice(header[0].length, end));
    buffer = buffer.slice(end);
    const result = method === "initialize" ? { positionEncoding: "utf-16", diagnosticSource: "tmpl" }
      : method === "transform" ? transform(params.content, params.fileName, {}) : method === "closeProject" ? null : {};
    process.stdout.write(encode({ jsonrpc: "2.0", id, result }));
  }
});
