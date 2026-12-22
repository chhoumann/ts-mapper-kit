# Client guide 😀

<!--ts import { createClient, type Client } from "acme-client" -->

Café users: tune `createClient.retry`<!--ts--> before the first call, or call `Client#setRetries()`<!--ts--> later.

Unchecked inline code stays prose: `npm install`, `README.md`, `retry`, `foo.bar()`, `--runExternalCode`,
`createClient.nope`, ``a `nested` span``, `$HOME`, `{ "json": true }`, `C:\temp`, and an unpaired ` tick.
The syntax itself can be shown: `` `foo.bar`<!--ts--> ``.

```ts
import { createClient } from "acme-client";

const client = createClient({ baseUrl: "https://api.example.com" });
const body: string = await client.get("/users");
console.log(body.length);
```

Retries are a count, so a string is rejected:

```ts must-fail
import { createClient } from "acme-client";

createClient({ baseUrl: "https://api.example.com" }).setRetries("three");
```

Fences are isolated modules, so `client` can be declared again:

> ```typescript title="quoted.ts"
> import { createClient } from "acme-client";
> const client = createClient({ baseUrl: "/", timeout: 1_000 });
> client.setRetries(createClient.retry.attempts);
> ```

- In a list, with TypeScript's own line-level contract:

  ```ts
  import { createClient } from "acme-client";
  // @ts-expect-error baseUrl is required
  createClient({});
  ```

```ts no-check
this is ~~ not TypeScript
```

```bash
npm install acme-client
```

````md
```ts
const nested: string = 1; // shown as text, not checked
```
````
