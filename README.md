# hono-slack-verify

A [Hono](https://hono.dev) middleware that verifies requests from Slack.

It checks the `x-slack-signature` and `x-slack-request-timestamp` headers as described in [Verifying requests from Slack](https://docs.slack.dev/authentication/verifying-requests-from-slack). It uses only the Web Crypto API, so it runs on Cloudflare Workers, Deno, Bun, and Node.js.

This package is unofficial and is not affiliated with Slack or Hono.

## Requirements

- Hono 4 or 5
- A runtime with the Web Crypto API (`crypto.subtle`)
- ESM. This package does not ship a CommonJS build.

## Install

```bash
npm install @kitsuyaazuma/hono-slack-verify
```

## Quick start

Set your Slack app's signing secret as the `SLACK_SIGNING_SECRET` binding. You can find it on the app's **Basic Information** page. The middleware reads it from `c.env.SLACK_SIGNING_SECRET`.

```ts
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { verifySlackRequest } from "@kitsuyaazuma/hono-slack-verify";

const app = new Hono<{ Bindings: { SLACK_SIGNING_SECRET: string } }>();

app.use("/slack/*", verifySlackRequest());

app.post("/slack/events", async (c) => {
  const payload = await c.req.json();
  return c.json({ ok: true });
});

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return err.getResponse();
  }
  return c.text("Internal Server Error", 500);
});

export default app;
```

The middleware reads a clone of the request, so handlers can still read the body.

## Responses

When verification fails, the middleware throws an `HTTPException`.

| Status | Message                                        | Cause                                                       |
| ------ | ---------------------------------------------- | ----------------------------------------------------------- |
| 500    | `Slack signing secret is not set`              | `SLACK_SIGNING_SECRET` is empty or missing.                 |
| 400    | `Missing Slack signature or timestamp headers` | A required header is missing.                               |
| 400    | `Invalid request timestamp`                    | The timestamp is not a whole number of seconds.             |
| 400    | `Request timestamp is too old`                 | The timestamp is more than 5 minutes from the current time. |
| 401    | `Invalid Slack signature`                      | The signature is malformed or does not match.               |

## Out of scope

- Event routing, acknowledgement, and the Slack Web API client. Use [slack-edge](https://github.com/slack-edge/slack-edge) for a full Slack app framework on edge runtimes.
- OAuth and multi-workspace installation
- Socket Mode

## License

MIT. See [LICENSE](LICENSE).
