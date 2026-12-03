/**
 * Debug / verbose HTTP logging utilities
 *
 * All debug output goes to stderr so stdout remains clean for JSON/piped output.
 * Sensitive headers (Authorization, Cookie, API keys) and token fields are redacted.
 */

let verboseFlag = false;

const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
]);

const MAX_DEBUG_BODY_LENGTH = 4096;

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
 * Redact a single header value if the header name is sensitive
 */
export function redactHeaderValue(name: string, value: string): string {
  const lower = name.toLowerCase();
  if (!SENSITIVE_HEADERS.has(lower)) {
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
    result[key] = redactHeaderValue(key, value);
  });

  return result;
}

/**
 * Redact token-like fields from response/error text and truncate long bodies
 */
export function redactBodyText(text: string, maxLength = MAX_DEBUG_BODY_LENGTH): string {
  const redacted = text.replace(
    /("(?:access_token|refresh_token|id_token|client_secret)"\s*:\s*)"[^"]*"/gi,
    '$1"<redacted>"'
  );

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
    if (!checkEnabled()) {
      return baseFetch(input, init);
    }

    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const url = input instanceof Request ? input.url : String(input);
    const headers = redactHeaders(init?.headers ?? (input instanceof Request ? input.headers : undefined));

    log(`[debug] --> ${method} ${url}`);
    if (Object.keys(headers).length > 0) {
      log(`[debug]     headers: ${JSON.stringify(headers)}`);
    }

    const startedAt = Date.now();
    try {
      const response = await baseFetch(input, init);
      const elapsedMs = Date.now() - startedAt;
      log(`[debug] <-- ${response.status} ${response.statusText} (${elapsedMs}ms)`);

      if (!response.ok) {
        try {
          const bodyText = await response.clone().text();
          if (bodyText) {
            log(`[debug]     body: ${redactBodyText(bodyText)}`);
          }
        } catch {
          // Ignore body read errors in debug logger
        }
      }

      return response;
    } catch (err) {
      const elapsedMs = Date.now() - startedAt;
      const message = err instanceof Error ? err.message : String(err);
      log(`[debug] <-- network error (${elapsedMs}ms): ${message}`);
      throw err;
    }
  };
}
