import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { verifySlackRequest } from "../src/index.ts";

const SLACK_SIGNING_SECRET = "my-secret-string";
const JSON_BODY = JSON.stringify({ text: "Hello, world!" });
const FORM_BODY =
  "payload=%7B%22type%22%3A%22block_actions%22%2C%22user%22%3A%7B%22id%22%3A%22U12345%22%7D%7D";

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

const sign = async (secret: string, timestamp: string, body: string): Promise<string> => {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(`v0:${timestamp}:${body}`));
  const hex = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
  return `v0=${hex}`;
};

const createApp = () => {
  const app = new Hono<{ Bindings: { SLACK_SIGNING_SECRET: string } }>();
  app.use(verifySlackRequest());
  app.post("/slack/events", async (c) => c.json({ received: await c.req.text() }));
  return app;
};

type SendOptions = {
  body?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
};

const send = (app: ReturnType<typeof createApp>, options: SendOptions = {}) =>
  app.request(
    "/slack/events",
    {
      method: "POST",
      headers: options.headers ?? {},
      body: options.body ?? JSON_BODY,
    },
    options.env ?? { SLACK_SIGNING_SECRET },
  );

const signedHeaders = async (
  body: string,
  timestamp = String(nowSeconds()),
  secret = SLACK_SIGNING_SECRET,
): Promise<Record<string, string>> => ({
  "x-slack-signature": await sign(secret, timestamp, body),
  "x-slack-request-timestamp": timestamp,
});

describe("verifySlackRequest", () => {
  it("passes a JSON request with a valid signature and keeps the body readable", async () => {
    const res = await send(createApp(), { headers: await signedHeaders(JSON_BODY) });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: JSON_BODY });
  });

  it("passes a form-encoded request with a valid signature", async () => {
    const res = await send(createApp(), {
      body: FORM_BODY,
      headers: {
        ...(await signedHeaders(FORM_BODY)),
        "content-type": "application/x-www-form-urlencoded",
      },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: FORM_BODY });
  });

  it("accepts an uppercase hex signature", async () => {
    const headers = await signedHeaders(JSON_BODY);
    headers["x-slack-signature"] = `v0=${headers["x-slack-signature"]!.slice(3).toUpperCase()}`;

    const res = await send(createApp(), { headers });

    expect(res.status).toBe(200);
  });

  it("returns 500 when the signing secret is not set", async () => {
    const res = await send(createApp(), { headers: await signedHeaders(JSON_BODY), env: {} });

    expect(res.status).toBe(500);
    expect(await res.text()).toBe("Slack signing secret is not set");
  });

  it.each([
    ["x-slack-signature", "x-slack-request-timestamp"],
    ["x-slack-request-timestamp", "x-slack-signature"],
  ])("returns 400 when only %s is present", async (present, missing) => {
    const headers = await signedHeaders(JSON_BODY);
    delete headers[missing];

    const res = await send(createApp(), { headers });

    expect(headers[present]).toBeDefined();
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("Missing Slack signature or timestamp headers");
  });

  it.each(["not-a-number", "NaN", "1e9", "1700000000.5", "-1"])(
    "returns 400 when the timestamp is %j",
    async (timestamp) => {
      const res = await send(createApp(), {
        headers: {
          "x-slack-signature": await sign(SLACK_SIGNING_SECRET, timestamp, JSON_BODY),
          "x-slack-request-timestamp": timestamp,
        },
      });

      expect(res.status).toBe(400);
      expect(await res.text()).toBe("Invalid request timestamp");
    },
  );

  it.each([
    ["6 minutes in the past", -6 * 60],
    ["6 minutes in the future", 6 * 60],
  ])("returns 400 when the timestamp is %s", async (_, offset) => {
    const timestamp = String(nowSeconds() + offset);

    const res = await send(createApp(), { headers: await signedHeaders(JSON_BODY, timestamp) });

    expect(res.status).toBe(400);
    expect(await res.text()).toBe("Request timestamp is too old");
  });

  it("passes when the timestamp is 4 minutes old", async () => {
    const timestamp = String(nowSeconds() - 4 * 60);

    const res = await send(createApp(), { headers: await signedHeaders(JSON_BODY, timestamp) });

    expect(res.status).toBe(200);
  });

  it.each([
    ["a non-hex value", () => "v0=invalid_signature_string"],
    ["no v0= prefix", (valid: string) => valid.slice(3)],
    ["a v1= prefix", (valid: string) => `v1=${valid.slice(3)}`],
    ["an odd-length digest", (valid: string) => valid.slice(0, -1)],
    ["a truncated digest", (valid: string) => valid.slice(0, 35)],
    ["a digest with extra characters", (valid: string) => `${valid}00`],
  ])("returns 401 when the signature has %s", async (_, mutate) => {
    const headers = await signedHeaders(JSON_BODY);
    headers["x-slack-signature"] = mutate(headers["x-slack-signature"]!);

    const res = await send(createApp(), { headers });

    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Invalid Slack signature");
  });

  it("returns 401 when the request was signed with a different secret", async () => {
    const headers = await signedHeaders(JSON_BODY, String(nowSeconds()), "wrong-secret");

    const res = await send(createApp(), { headers });

    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Invalid Slack signature");
  });

  it("returns 401 when the body was changed after signing", async () => {
    const headers = await signedHeaders(JSON_BODY);

    const res = await send(createApp(), { headers, body: JSON.stringify({ text: "tampered" }) });

    expect(res.status).toBe(401);
  });
});
