// LSP-style framing used by TS 7.1.2 content mappers: "Content-Length: N\r\n\r\n" + N bytes of UTF-8 JSON.
export type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any; result?: any; error?: any };

export function encode(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "latin1"), body]);
}

class FramingError extends Error {}

/** Incremental decoder. Bytes that are not a valid header (such as a stray console.log) throw FramingError. */
export class Decoder {
  #chunks: Buffer[] = [];
  #size = 0;
  #need = 0; // do not re-concat until this many bytes are buffered

  push(chunk: Buffer): { message: Message; body: string }[] {
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    if (this.#size < this.#need) return [];
    let buffer = Buffer.concat(this.#chunks);
    const out: { message: Message; body: string }[] = [];
    this.#need = 0;
    for (;;) {
      const split = buffer.indexOf("\r\n\r\n");
      const header = buffer.subarray(0, split < 0 ? buffer.length : split).toString("latin1");
      if (split < 0) {
        if (header && !"content-length:".startsWith(header.slice(0, 15).toLowerCase()) && !/^content-/i.test(header))
          throw new FramingError(`non-protocol bytes on stdout: ${JSON.stringify(header.slice(0, 80))}`);
        break;
      }
      const length = /^content-length: *(\d+)$/im.exec(header);
      if (!length || !/^content-/i.test(header)) throw new FramingError(`bad frame header: ${JSON.stringify(header.slice(0, 80))}`);
      const end = split + 4 + Number(length[1]);
      if (buffer.length < end) {
        this.#need = end;
        break;
      }
      const body = buffer.subarray(split + 4, end).toString("utf8");
      let message: Message;
      try {
        message = JSON.parse(body);
      } catch (error) {
        throw new FramingError(`frame body is not JSON (Content-Length ${length[1]}): ${String(error)}`);
      }
      out.push({ message, body });
      buffer = buffer.subarray(end);
    }
    this.#chunks = buffer.length ? [buffer] : [];
    this.#size = buffer.length;
    return out;
  }

  get pending(): number {
    return this.#size;
  }
}
