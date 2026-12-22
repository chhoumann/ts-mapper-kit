export interface ClientOptions {
  baseUrl: string;
  /** Milliseconds. */
  timeout?: number;
}

export interface Client {
  get(path: string): Promise<string>;
  /** Number of attempts, not a delay. */
  setRetries(count: number): void;
}

export function createClient(options: ClientOptions): Client {
  let retries = createClient.retry.attempts;
  return {
    get: async (path) => `${options.baseUrl}${path} (${retries})`,
    setRetries: (count) => void (retries = count),
  };
}

/** Default retry policy. */
createClient.retry = { attempts: 3, backoffMs: 250 };
