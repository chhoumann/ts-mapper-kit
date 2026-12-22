import type { TransformResult } from "../../../src/protocol.ts";

export type Transform = (content: string, fileName: string, options: any) => TransformResult;
