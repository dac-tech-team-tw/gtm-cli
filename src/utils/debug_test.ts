import assert from "node:assert/strict";
import {
  clearRedactedSecrets,
  createDebugFetch,
  redactBodyText,
  redactHeaders,
  redactHeaderValue,
  redactUrl,
  registerRedactedSecret,
} from "./debug.ts";
import { formatApiError, getHttpStatus, isQuotaOrRateLimitError } from "./errors.ts";

Deno.test("redactHeaderValue redacts Authorization, Cookie, and API key headers while preserving safe headers", () => {
  assert.equal(redactHeaderValue("Authorization", "Bearer ya29.secret-token"), "Bearer <redacted>");
  assert.equal(redactHeaderValue("authorization", "Basic dXNlcjpwYXNz"), "Basic <redacted>");
  assert.equal(redactHeaderValue("Cookie", "sid=abc123"), "<redacted>");
  assert.equal(redactHeaderValue("X-Api-Key", "secret-key"), "<redacted>");
  assert.equal(redactHeaderValue("X-Goog-Api-Key", "AIza-fake-key"), "<redacted>");
  assert.equal(redactHeaderValue("Content-Type", "application/json"), "application/json");
});

Deno.test("redactHeaders normalizes HeadersInit and redacts sensitive entries including x-goog-api-key", () => {
  clearRedactedSecrets();
  const redacted = redactHeaders({
    Authorization: "Bearer super-secret",
    "X-Goog-Api-Key": "AIza-secret-999",
    "User-Agent": "gtm-cli",
  });

  assert.equal(redacted["authorization"], "Bearer <redacted>");
  assert.equal(redacted["x-goog-api-key"], "<redacted>");
  assert.equal(redacted["user-agent"], "gtm-cli");
  clearRedactedSecrets();
});

Deno.test("redactUrl redacts access_token and key query parameters", () => {
  clearRedactedSecrets();
  const cleaned = redactUrl(
    "https://tagmanager.googleapis.com/tagmanager/v2/accounts/1?access_token=ya29.url-secret&key=AIzaUrlKey&pageToken=abc"
  );

  assert.ok(!cleaned.includes("ya29.url-secret"));
  assert.ok(!cleaned.includes("AIzaUrlKey"));
  assert.ok(cleaned.includes("pageToken=abc"));
  clearRedactedSecrets();
});

Deno.test("redactBodyText masks nested JSON credentials, escaped quotes, and truncates long payloads", () => {
  clearRedactedSecrets();
  const payload = JSON.stringify({
    access_token: "tok-123",
    refresh_token: "ref-456",
    client_secret: 'prefix"escaped-tail',
    nested: {
      authorization: "Bearer nested-bearer-secret",
      "x-goog-api-key": "nested-goog-key",
    },
    message: "ok",
  });

  const redacted = redactBodyText(payload);
  assert.ok(!redacted.includes("tok-123"));
  assert.ok(!redacted.includes("ref-456"));
  assert.ok(!redacted.includes("prefix"));
  assert.ok(!redacted.includes("escaped-tail"));
  assert.ok(!redacted.includes("nested-bearer-secret"));
  assert.ok(!redacted.includes("nested-goog-key"));
  assert.ok(redacted.includes('"message": "ok"'));

  const longText = "x".repeat(50);
  assert.equal(redactBodyText(longText, 10), "xxxxxxxxxx... (truncated, 50 chars total)");
  clearRedactedSecrets();
});

Deno.test("createDebugFetch passes through silently when disabled", async () => {
  clearRedactedSecrets();
  const logs: string[] = [];
  const wrapped = createDebugFetch(
    () => Promise.resolve(new Response("ok", { status: 200 })),
    { isEnabled: () => false, log: (line) => logs.push(line) }
  );

  const res = await wrapped("https://example.com/test", { method: "GET" });
  assert.equal(res.status, 200);
  assert.equal(logs.length, 0);
});

Deno.test("createDebugFetch and formatApiError never leak echoed tokens, URL secrets, or API keys", async () => {
  clearRedactedSecrets();
  const fakeToken = "ya29.echoed-secret-token-xyz";
  const fakeApiKey = "AIza-fake-goog-key-789";
  const fakeClientSecret = 'sec"ret-tail-42';

  const logs: string[] = [];
  const errorBody = {
    error: {
      code: 404,
      message: `Not found for token ${fakeToken}`,
      details: {
        authorization: `Bearer ${fakeToken}`,
        client_secret: fakeClientSecret,
      },
    },
  };
  const errorPayload = JSON.stringify(errorBody);

  const wrapped = createDebugFetch(
    () => Promise.resolve(new Response(errorPayload, { status: 404, statusText: "Not Found" })),
    { isEnabled: () => true, log: (line) => logs.push(line) }
  );

  const requestUrl =
    `https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/folders/2:entities?access_token=${fakeToken}`;
  const res = await wrapped(requestUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${fakeToken}`,
      "x-goog-api-key": fakeApiKey,
    },
  });

  assert.equal(res.status, 404);
  // Original response body must remain readable by caller
  assert.equal(await res.text(), errorPayload);

  const err = Object.assign(new Error(`Not found for token ${fakeToken}`), {
    status: 404,
    config: {
      method: "post",
      url: requestUrl,
    },
    response: {
      status: 404,
      statusText: "Not Found",
      data: errorBody,
    },
  });

  const verboseErr = formatApiError(err, { verbose: true });
  const normalErr = formatApiError(err, { verbose: false });
  const combinedStderr = [...logs, verboseErr, normalErr].join("\n");

  assert.ok(combinedStderr.includes("--> POST https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/folders/2:entities"));
  assert.ok(combinedStderr.includes("<-- 404 Not Found"));
  assert.ok(!combinedStderr.includes(fakeToken));
  assert.ok(!combinedStderr.includes(fakeApiKey));
  assert.ok(!combinedStderr.includes("ret-tail-42"));
  assert.ok(!combinedStderr.includes('sec"ret'));
  clearRedactedSecrets();
});

Deno.test("formatApiError includes HTTP status, redacted URL, and response body only in verbose mode", () => {
  clearRedactedSecrets();
  registerRedactedSecret("secret-in-msg");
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
  clearRedactedSecrets();
});

Deno.test("createDebugFetch and formatApiError redact statusText and secrets defined later in response details", async () => {
  clearRedactedSecrets();
  const requestToken = "ya29.status-text-secret-111";
  const detailSecret = "late-detail-client-secret-222";

  const logs: string[] = [];
  const errorBody = {
    error: {
      code: 403,
      message: `Echoed earlier: ${detailSecret}`,
      details: [{ client_secret: detailSecret }],
    },
  };
  const errorPayload = JSON.stringify(errorBody);

  const wrapped = createDebugFetch(
    () =>
      Promise.resolve(
        new Response(errorPayload, {
          status: 403,
          statusText: `Forbidden ${requestToken} ${detailSecret}`,
        })
      ),
    { isEnabled: () => true, log: (line) => logs.push(line) }
  );

  await wrapped("https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/folders/2:entities", {
    method: "POST",
    headers: { Authorization: `Bearer ${requestToken}` },
  });

  const err = Object.assign(new Error(`Echoed earlier: ${detailSecret}`), {
    status: 403,
    config: {
      method: "post",
      url: "https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/folders/2:entities",
    },
    response: {
      status: 403,
      statusText: `Forbidden ${requestToken} ${detailSecret}`,
      data: errorBody,
    },
  });

  // Check verbose ON
  const verboseOutput = [...logs, formatApiError(err, { verbose: true })].join("\n");
  assert.ok(!verboseOutput.includes(requestToken));
  assert.ok(!verboseOutput.includes(detailSecret));

  // Reset secrets and verify non-verbose mode ALSO pre-collects from response.data before returning baseMessage
  clearRedactedSecrets();
  const nonVerboseOutput = formatApiError(err, { verbose: false });
  assert.ok(!nonVerboseOutput.includes(detailSecret));
  clearRedactedSecrets();
});

Deno.test("formatApiError scrubs quoted secrets after Basic prefix and tolerates lone UTF-16 surrogates", () => {
  clearRedactedSecrets();
  const quotedSecret = 'head"tail-secret-999';
  const errWithQuoted = Object.assign(new Error(`Rejected Basic ${quotedSecret}`), {
    status: 400,
    response: {
      status: 400,
      statusText: "Bad Request",
      data: {
        error: {
          code: 400,
          message: `Rejected Basic ${quotedSecret}`,
          details: [{ client_secret: quotedSecret }],
        },
      },
    },
  });

  const verboseQuoted = formatApiError(errWithQuoted, { verbose: true });
  clearRedactedSecrets();
  const normalQuoted = formatApiError(errWithQuoted, { verbose: false });

  for (const out of [verboseQuoted, normalQuoted]) {
    assert.ok(!out.includes("tail-secret-999"));
    assert.ok(!out.includes(quotedSecret));
  }

  clearRedactedSecrets();
  const surrogateSecret = "bad\ud800surrogate-secret";
  const errWithSurrogate = Object.assign(
    new Error(`Invalid credential ${surrogateSecret}`),
    {
      status: 400,
      response: {
        status: 400,
        statusText: "Bad Request",
        data: {
          error: {
            code: 400,
            message: `Invalid credential ${surrogateSecret}`,
            details: [{ client_secret: surrogateSecret }],
          },
        },
      },
    }
  );

  const normalSurrogate = formatApiError(errWithSurrogate, { verbose: false });
  const verboseSurrogate = formatApiError(errWithSurrogate, { verbose: true });

  assert.ok(normalSurrogate.includes("Invalid credential <redacted>"));
  assert.ok(!normalSurrogate.includes(surrogateSecret));
  assert.ok(verboseSurrogate.includes("HTTP 400 Bad Request"));
  assert.ok(!verboseSurrogate.includes(surrogateSecret));
  clearRedactedSecrets();
});

Deno.test("isQuotaOrRateLimitError identifies 403 quota/rate-limit errors, Google RPC ErrorInfo, and 429 responses", () => {
  const rateLimit403 = Object.assign(new Error("Quota exceeded"), {
    status: 403,
    errors: [{ reason: "rateLimitExceeded", message: "Quota exceeded" }],
  });
  const resourceExhausted403 = Object.assign(new Error("Limit exceeded"), {
    response: {
      status: 403,
      data: { error: { code: 403, status: "RESOURCE_EXHAUSTED" } },
    },
  });
  const rpcErrorInfo403 = Object.assign(new Error("Quota exceeded"), {
    status: 403,
    response: {
      status: 403,
      data: {
        error: {
          code: 403,
          status: "PERMISSION_DENIED",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.ErrorInfo",
              reason: "RATE_LIMIT_EXCEEDED",
            },
          ],
        },
      },
    },
  });
  const rpcQuotaFailure403 = Object.assign(new Error("Quota failure"), {
    status: 403,
    response: {
      status: 403,
      data: {
        error: {
          code: 403,
          details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure" }],
        },
      },
    },
  });
  const permission403 = Object.assign(new Error("Not found or permission denied."), {
    status: 403,
    errors: [{ reason: "forbidden", message: "Not found or permission denied." }],
  });

  assert.equal(isQuotaOrRateLimitError(rateLimit403), true);
  assert.equal(isQuotaOrRateLimitError(resourceExhausted403), true);
  assert.equal(isQuotaOrRateLimitError(rpcErrorInfo403), true);
  assert.equal(isQuotaOrRateLimitError(rpcQuotaFailure403), true);
  assert.equal(isQuotaOrRateLimitError({ status: 429 }), true);
  assert.equal(isQuotaOrRateLimitError(permission403), false);
});
