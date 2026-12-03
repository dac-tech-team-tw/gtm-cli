/**
 * Debug / verbose HTTP logging utilities
 *
 * All debug output goes to stderr so stdout remains clean for JSON/piped output.
 * Sensitive headers, URL query parameters, JSON fields, and known credential values
 * are redacted across URLs, headers, bodies, and error messages.
 */

let verboseFlag = false;

const SENSITIVE_HEADER_PATTERN = /(authorization|cookie|api[-_]?key|token|secret)/i;

const SENSITIVE_QUERY_PARAMS = new Set([
  "access_token",
  "refresh_token",
  "id_token",
  "token",
  "key",
  "api_key",
  "apikey",
  "client_secret",
]);

const SENSITIVE_JSON_KEYS = new Set([
  "authorization",
  "proxy-authorization",
  "proxy_authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-goog-api-key",
  "access_token",
  "accesstoken",
  "refresh_token",
  "refreshtoken",
  "id_token",
  "idtoken",
  "client_secret",
  "clientsecret",
  "api_key",
  "apikey",
  "token",
]);

const MAX_DEBUG_BODY_LENGTH = 4096;

// Runtime registry of observed secret values (e.g. Bearer tokens, API keys)
// so that even if an API echoes them back in a free-text error message, they are scrubbed.
const registeredSecrets = new Set<string>();

/**
 * Enable or disable verbose debug logging explicitly (e.g. from CLI flag)
 */
export function setVerbose(enabled: boolean): void {
  verboseFlag = enabled;
}

/**
 * Check whether verbose debug logging is enabled via CLI flag or GTM_DEBUG env var
 */
export function isVerbose(): boolean {
  if (verboseFlag) {
    return true;
  }
  try {
    const envVal = Deno.env.get("GTM_DEBUG");
    return envVal === "1" || envVal?.toLowerCase() === "true";
  } catch {
    // --allow-env may not be granted in unit tests
    return false;
  }
}

/**
 * Register a sensitive credential value to be scrubbed from all debug/error text
 */
export function registerRedactedSecret(secret: string | undefined): void {
  if (!secret) return;
  const trimmed = secret.trim();
  if (trimmed.length >= 4) {
    registeredSecrets.add(trimmed);
  }
}

/**
 * Clear registered secrets (primarily for tests)
 */
export function clearRedactedSecrets(): void {
  registeredSecrets.clear();
}

function recordSensitiveHeaderSecret(name: string, value: string): void {
  const lower = name.toLowerCase();
  if (!SENSITIVE_HEADER_PATTERN.test(lower)) {
    return;
  }
  if (lower === "authorization" || lower === "proxy-authorization") {
    const match = value.match(/^\S+\s+(.+)$/);
    if (match) {
      registerRedactedSecret(match[1]);
    }
  }
  registerRedactedSecret(value);
}

/**
 * Redact a single header value if the header name is sensitive
 */
export function redactHeaderValue(name: string, value: string): string {
  const lower = name.toLowerCase();
  if (!SENSITIVE_HEADER_PATTERN.test(lower)) {
    return value;
  }

  if (lower === "authorization" || lower === "proxy-authorization") {
    const match = value.match(/^(\S+)\s+/);
    if (match) {
      return `${match[1]} <redacted>`;
    }
  }

  return "<redacted>";
}

/**
 * Convert any HeadersInit into a plain object with sensitive values redacted
 */
export function redactHeaders(headers?: HeadersInit): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headers) {
    return result;
  }

  const normalized = new Headers(headers);
  normalized.forEach((value, key) => {
    recordSensitiveHeaderSecret(key, value);
    result[key] = redactHeaderValue(key, value);
  });

  return result;
}

/**
 * Redact sensitive query parameters and credentials in a URL string
 */
export function redactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.password) {
      registerRedactedSecret(parsed.password);
      parsed.password = "<redacted>";
    }
    for (const [key, value] of parsed.searchParams.entries()) {
      if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
        registerRedactedSecret(value);
        parsed.searchParams.set(key, "<redacted>");
      }
    }
    return redactFreeText(parsed.toString());
  } catch {
    return redactFreeText(rawUrl);
  }
}

/**
 * Scrub registered secret values and inline Bearer tokens from arbitrary text
 */
export function redactFreeText(text: string): string {
  let result = text;

  // Scrub any registered secrets FIRST (longest first) so generic regexes
  // cannot partially replace a prefix and leave the tail of a known secret exposed.
  if (registeredSecrets.size > 0) {
    const secrets = Array.from(registeredSecrets).sort((a, b) => b.length - a.length);
    for (const secret of secrets) {
      if (result.includes(secret)) {
        result = result.split(secret).join("<redacted>");
      }
      try {
        const encoded = encodeURIComponent(secret);
        if (encoded !== secret && result.includes(encoded)) {
          result = result.split(encoded).join("<redacted>");
        }
      } catch {
        // Ignore URIError for malformed UTF-16 lone surrogates; raw string was already scrubbed
      }
    }
  }

  // Scrub remaining Bearer / Basic credentials in free text
  result = result.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi, "$1 <redacted>");

  // Scrub remaining sensitive query parameter values in embedded URLs
  result = result.replace(
    /([?&](?:access_token|refresh_token|id_token|token|key|api_key|apikey|client_secret)=)([^&\s"']+)/gi,
    "$1<redacted>"
  );

  return result;
}

/**
 * Pre-scan a JSON value to register all sensitive field values before formatting any output.
 * This ensures secrets defined later in an object are also scrubbed from earlier fields
 * such as `error.message`.
 */
export function collectSecretsFromJson(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectSecretsFromJson(item);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_JSON_KEYS.has(k.toLowerCase()) && typeof v === "string") {
        recordSensitiveHeaderSecret(k, v);
      } else {
        collectSecretsFromJson(v);
      }
    }
  }
}

function redactJsonValueInternal(value: unknown): unknown {
  if (typeof value === "string") {
    return redactFreeText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactJsonValueInternal(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_JSON_KEYS.has(k.toLowerCase())) {
        if (typeof v === "string") {
          recordSensitiveHeaderSecret(k, v);
          out[k] = redactHeaderValue(k, v);
        } else {
          out[k] = "<redacted>";
        }
      } else {
        out[k] = redactJsonValueInternal(v);
      }
    }
    return out;
  }
  return value;
}

/**
 * Recursively redact sensitive fields in parsed JSON values (two-pass: collects secrets first)
 */
export function redactJsonValue(value: unknown): unknown {
  collectSecretsFromJson(value);
  return redactJsonValueInternal(value);
}

/**
 * Redact sensitive JSON fields, escaped string tokens, and known secrets from body text
 */
export function redactBodyText(text: string, maxLength = MAX_DEBUG_BODY_LENGTH): string {
  let redacted: string;

  try {
    const parsed = JSON.parse(text);
    redacted = JSON.stringify(redactJsonValue(parsed), null, 2);
  } catch {
    // Non-JSON or malformed JSON fallback: handle escaped quotes inside JSON-like strings
    redacted = text.replace(
      /("(?:access_token|refresh_token|id_token|client_secret|authorization|api_key|x-api-key|x-goog-api-key)"\s*:\s*)"(?:\\.|[^"\\])*"/gi,
      '$1"<redacted>"'
    );
    redacted = redactFreeText(redacted);
  }

  if (redacted.length > maxLength) {
    return `${redacted.slice(0, maxLength)}... (truncated, ${redacted.length} chars total)`;
  }

  return redacted;
}

export interface DebugFetchOptions {
  isEnabled?: () => boolean;
  log?: (line: string) => void;
}

/**
 * Wrap a fetch implementation to log HTTP requests and responses to stderr when verbose is enabled
 */
export function createDebugFetch(
  baseFetch: typeof fetch = fetch,
  options: DebugFetchOptions = {}
): typeof fetch {
  const checkEnabled = options.isEnabled ?? isVerbose;
  const log = options.log ?? ((line: string) => console.error(line));

  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const rawHeaders = init?.headers ?? (input instanceof Request ? input.headers : undefined);
    // Always register secrets from outgoing headers so formatApiError can scrub them even if verbose is toggled
    const headers = redactHeaders(rawHeaders);

    if (!checkEnabled()) {
      return baseFetch(input, init);
    }

    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = redactUrl(rawUrl);

    log(`[debug] --> ${method} ${url}`);
    if (Object.keys(headers).length > 0) {
      log(`[debug]     headers: ${JSON.stringify(headers)}`);
    }

    const startedAt = Date.now();
    try {
      const response = await baseFetch(input, init);
      const elapsedMs = Date.now() - startedAt;

      let bodyText = "";
      if (!response.ok) {
        try {
          bodyText = await response.clone().text();
          if (bodyText) {
            try {
              collectSecretsFromJson(JSON.parse(bodyText));
            } catch {
              // Non-JSON body; handled by redactBodyText below
            }
          }
        } catch {
          // Ignore body read errors in debug logger
        }
      }

      const safeStatusText = redactFreeText(response.statusText);
      log(`[debug] <-- ${response.status}${safeStatusText ? ` ${safeStatusText}` : ""} (${elapsedMs}ms)`);

      if (bodyText) {
        log(`[debug]     body: ${redactBodyText(bodyText)}`);
      }

      return response;
    } catch (err) {
      const elapsedMs = Date.now() - startedAt;
      const message = redactFreeText(err instanceof Error ? err.message : String(err));
      log(`[debug] <-- network error (${elapsedMs}ms): ${message}`);
      throw err;
    }
  };
}
