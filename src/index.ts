import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";

type VerifySlackRequestEnv = {
  Bindings: {
    SLACK_SIGNING_SECRET: string;
  };
};

const MAX_REQUEST_AGE_SECONDS = 60 * 5;
const TIMESTAMP_PATTERN = /^\d+$/;
const SIGNATURE_PATTERN = /^v0=([0-9a-f]{64})$/i;

const hexToBytes = (hex: string): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
};

export const verifySlackRequest =
  (): MiddlewareHandler<VerifySlackRequestEnv> => async (c, next) => {
    const signingSecret = c.env.SLACK_SIGNING_SECRET;
    if (!signingSecret) {
      throw new HTTPException(500, { message: "Slack signing secret is not set" });
    }

    const signatureHeader = c.req.header("x-slack-signature");
    const timestampHeader = c.req.header("x-slack-request-timestamp");
    if (!signatureHeader || !timestampHeader) {
      throw new HTTPException(400, {
        message: "Missing Slack signature or timestamp headers",
      });
    }

    if (!TIMESTAMP_PATTERN.test(timestampHeader)) {
      throw new HTTPException(400, { message: "Invalid request timestamp" });
    }
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - Number(timestampHeader)) > MAX_REQUEST_AGE_SECONDS) {
      throw new HTTPException(400, { message: "Request timestamp is too old" });
    }

    const signatureHex = SIGNATURE_PATTERN.exec(signatureHeader)?.[1];
    if (!signatureHex) {
      throw new HTTPException(401, { message: "Invalid Slack signature" });
    }

    const body = await c.req.raw.clone().text();
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(signingSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const isValid = await crypto.subtle.verify(
      "HMAC",
      key,
      hexToBytes(signatureHex),
      encoder.encode(`v0:${timestampHeader}:${body}`),
    );
    if (!isValid) {
      throw new HTTPException(401, { message: "Invalid Slack signature" });
    }

    await next();
  };
