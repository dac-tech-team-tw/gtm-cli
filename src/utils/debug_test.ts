import assert from "node:assert/strict";
import {
  createDebugFetch,
  redactBodyText,
  redactHeaders,
  redactHeaderValue,
} from "./debug.ts";
import { formatApiError, getHttpStatus } from "./errors.ts";

Deno.test("redactHeaderValue redacts Authorization and Cookie headers while preserving safe headers", () => {
  assert.equal(redactHeaderValue("Authorization", "Bearer ya29.secret-token"), "Bearer <redacted>");
  assert.equal(redactHeaderValue("authorization", "Basic dXNlcjpwYXNz"), "Basic <redacted>");
  assert.equal(redactHeaderValue("Cookie", "sid=abc123"), "<redacted>");
  assert.equal(redactHeaderValue("X-Api-Key", "secret-key"), "<redacted>");
  assert.equal(redactHeaderValue("Content-Type", "application/json"), "application/json");
});

Deno.test("redactHeaders normalizes HeadersInit and redacts sensitive entries", () => {
  const redacted = redactHeaders({
    Authorization: "Bearer super-secret",
    "User-Agent": "gtm-cli",
  });

  assert.equal(redacted["authorization"], "Bearer <redacted>");
  assert.equal(redacted["user-agent"], "gtm-cli");
});

Deno.test("redactBodyText masks token fields and truncates long payloads", () => {
  const raw = '{"access_token":"abc","refresh_token":"def","message":"ok"}';
  assert.equal(
    redactBodyText(raw),
    '{"access_token":"<redacted>","refresh_token":"<redacted>","message":"ok"}'
  );

  const longText = "x".repeat(50);
  assert.equal(redactBodyText(longText, 10), "xxxxxxxxxx... (truncated, 50 chars total)");
});

Deno.test("createDebugFetch passes through silently when disabled", async () => {
  const logs: string[] = [];
  const wrapped = createDebugFetch(
    () => Promise.resolve(new Response("ok", { status: 200 })),
    { isEnabled: () => false, log: (line) => logs.push(line) }
  );

  const res = await wrapped("https://example.com/test", { method: "GET" });
  assert.equal(res.status, 200);
  assert.equal(logs.length, 0);
});

Deno.test("createDebugFetch logs request, redacted headers, status, and error body when enabled", async () => {
  const logs: string[] = [];
  const errorPayload = JSON.stringify({
    error: { code: 404, message: "Not found or permission denied." },
  });
  const wrapped = createDebugFetch(
    () => Promise.resolve(new Response(errorPayload, { status: 404, statusText: "Not Found" })),
    { isEnabled: () => true, log: (line) => logs.push(line) }
  );

  const res = await wrapped("https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/folders/2:entities", {
    method: "POST",
    headers: { Authorization: "Bearer top-secret-token" },
  });

  assert.equal(res.status, 404);
  // Original response body must remain readable by caller
  assert.equal(await res.text(), errorPayload);

  const joined = logs.join("\n");
  assert.ok(joined.includes("--> POST https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/folders/2:entities"));
  assert.ok(joined.includes("Bearer <redacted>"));
  assert.ok(!joined.includes("top-secret-token"));
  assert.ok(joined.includes("<-- 404 Not Found"));
  assert.ok(joined.includes("Not found or permission denied."));
});

Deno.test("formatApiError includes HTTP status, URL, and response body only in verbose mode", () => {
  const err = Object.assign(new Error("Not found or permission denied."), {
    status: 404,
    config: {
      method: "post",
      url: "https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/folders/2:entities",
    },
    response: {
      status: 404,
      statusText: "Not Found",
      data: {
        error: {
          code: 404,
          message: "Not found or permission denied.",
          status: "NOT_FOUND",
        },
      },
    },
  });

  assert.equal(getHttpStatus(err), 404);
  assert.equal(formatApiError(err, { verbose: false }), "Not found or permission denied.");

  const verboseOutput = formatApiError(err, { verbose: true });
  assert.ok(verboseOutput.includes("Not found or permission denied."));
  assert.ok(verboseOutput.includes("HTTP 404 Not Found (POST https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/folders/2:entities)"));
  assert.ok(verboseOutput.includes('"status": "NOT_FOUND"'));
});
