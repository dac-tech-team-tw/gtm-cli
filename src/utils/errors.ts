/**
 * Error handling utilities
 */

import { colors } from "@cliffy/ansi/colors";
import {
  collectSecretsFromJson,
  isVerbose,
  redactBodyText,
  redactFreeText,
  redactJsonValue,
  redactUrl,
} from "./debug.ts";

interface GoogleApiErrorDetail {
  "@type"?: string;
  message?: string;
  reason?: string;
}

interface GaxiosLikeError {
  message?: string;
  status?: number;
  code?: number | string;
  errors?: GoogleApiErrorDetail[];
  config?: {
    method?: string;
    url?: string | URL;
  };
  response?: {
    status?: number;
    statusText?: string;
    data?: unknown;
  };
}

const QUOTA_ERROR_REASONS = new Set([
  "ratelimitexceeded",
  "userratelimitexceeded",
  "quotaexceeded",
  "dailylimitexceeded",
  "limitexceeded",
]);

/**
 * Extract HTTP status code from a Google API / gaxios error if present
 */
export function getHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }

  const err = error as GaxiosLikeError;
  if (typeof err.response?.status === "number") {
    return err.response.status;
  }
  if (typeof err.status === "number") {
    return err.status;
  }
  if (typeof err.code === "number") {
    return err.code;
  }
  return undefined;
}

/**
 * Detect whether a Google API error represents a quota or rate-limit failure
 * (GTM API commonly returns HTTP 403 with reason `rateLimitExceeded` / `quotaExceeded`,
 * or HTTP 429 / `RESOURCE_EXHAUSTED`).
 */
export function isQuotaOrRateLimitError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  const status = getHttpStatus(error);
  if (status === 429) {
    return true;
  }

  const err = error as GaxiosLikeError;
  const responseError = (err.response?.data as {
    error?: {
      status?: string;
      errors?: GoogleApiErrorDetail[];
      details?: GoogleApiErrorDetail[];
    };
  } | undefined)?.error;

  if (responseError?.status?.toUpperCase() === "RESOURCE_EXHAUSTED") {
    return true;
  }

  const allDetails: GoogleApiErrorDetail[] = [
    ...(Array.isArray(err.errors) ? err.errors : []),
    ...(Array.isArray(responseError?.errors) ? responseError.errors : []),
    ...(Array.isArray(responseError?.details) ? responseError.details : []),
  ];

  return allDetails.some((detail) => {
    if (
      typeof detail["@type"] === "string" &&
      detail["@type"].toLowerCase().includes("quotafailure")
    ) {
      return true;
    }
    if (typeof detail.reason === "string") {
      const normalized = detail.reason.replace(/[_-]/g, "").toLowerCase();
      return QUOTA_ERROR_REASONS.has(normalized);
    }
    return false;
  });
}

/**
 * Format an API error for display
 */
export function formatApiError(error: unknown, options?: { verbose?: boolean }): string {
  const verbose = options?.verbose ?? isVerbose();
  let baseMessage: string;

  if (error instanceof Error) {
    // Check for Google API errors
    const googleError = error as GaxiosLikeError;
    const responseData = googleError.response?.data as
      | { error?: { message?: string } }
      | undefined;

    if (googleError.errors && Array.isArray(googleError.errors) && googleError.errors.length > 0) {
      baseMessage = googleError.errors
        .map((e) => e.message ?? "")
        .filter(Boolean)
        .join("\n") || error.message;
    } else if (responseData?.error?.message) {
      baseMessage = responseData.error.message;
    } else {
      baseMessage = error.message;
    }
  } else if (typeof error === "string") {
    baseMessage = error;
  } else {
    baseMessage = String(error);
  }

  // Pre-collect any credentials nested in response data before formatting messages
  if (error && typeof error === "object") {
    const responseData = (error as GaxiosLikeError).response?.data;
    if (responseData !== undefined) {
      if (typeof responseData === "string") {
        try {
          collectSecretsFromJson(JSON.parse(responseData));
        } catch {
          // Non-JSON string; redactBodyText handles fallback
        }
      } else {
        collectSecretsFromJson(responseData);
      }
    }
  }

  baseMessage = redactFreeText(baseMessage);

  if (!verbose || !error || typeof error !== "object") {
    return baseMessage;
  }

  const gaxiosErr = error as GaxiosLikeError;
  const details: string[] = [];

  const status = getHttpStatus(error);
  const statusText = gaxiosErr.response?.statusText
    ? redactFreeText(gaxiosErr.response.statusText)
    : undefined;
  const method = gaxiosErr.config?.method?.toUpperCase();
  const url = gaxiosErr.config?.url ? redactUrl(String(gaxiosErr.config.url)) : undefined;

  if (status !== undefined || url) {
    const statusPart = status !== undefined
      ? `HTTP ${status}${statusText ? ` ${statusText}` : ""}`
      : "";
    const reqPart = method || url ? [method, url].filter(Boolean).join(" ") : "";
    const line = [statusPart, reqPart ? `(${reqPart})` : ""].filter(Boolean).join(" ");
    if (line) {
      details.push(line);
    }
  }

  if (gaxiosErr.response?.data !== undefined) {
    const serialized = typeof gaxiosErr.response.data === "string"
      ? redactBodyText(gaxiosErr.response.data)
      : redactBodyText(JSON.stringify(redactJsonValue(gaxiosErr.response.data), null, 2));
    details.push(`Response body:\n${serialized}`);
  }

  if (details.length === 0) {
    return baseMessage;
  }

  return `${baseMessage}\n${details.join("\n")}`;
}

export const EXIT_CODE_ERROR = 1;
export const EXIT_CODE_NOT_FOUND = 2;

/**
 * Error indicating a requested GTM resource was not found (exits with code 2).
 */
export class NotFoundError extends Error {
  readonly exitCode = EXIT_CODE_NOT_FOUND;

  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

/**
 * Extract explicit HTTP status code from a response/gaxios error (ignores arbitrary `error.code`).
 */
export function getExplicitHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }

  const err = error as GaxiosLikeError;
  if (typeof err.response?.status === "number") {
    return err.response.status;
  }
  if (typeof err.status === "number") {
    return err.status;
  }
  return undefined;
}

/**
 * Determine the CLI exit code for an error.
 * Returns 2 exclusively for NotFoundError, and 1 for all other errors.
 */
export function getExitCode(error: unknown): number {
  if (error instanceof NotFoundError) {
    return EXIT_CODE_NOT_FOUND;
  }
  return EXIT_CODE_ERROR;
}

/**
 * Handle command errors consistently
 */
export function handleError(error: unknown): never {
  const message = formatApiError(error);
  console.error(colors.red("Error:"), message);
  Deno.exit(getExitCode(error));
}

/**
 * Wrap an async function with error handling
 */
export function withErrorHandling<T extends unknown[], R>(
  fn: (...args: T) => Promise<R>
): (...args: T) => Promise<R> {
  return async (...args: T): Promise<R> => {
    try {
      return await fn(...args);
    } catch (error) {
      handleError(error);
    }
  };
}

/**
 * Validate required options
 */
export function requireOptions(
  options: Record<string, unknown>,
  required: string[]
): void {
  const missing = required.filter((key) => !options[key]);

  if (missing.length > 0) {
    const formatted = missing.map((k) => `--${k.replace(/([A-Z])/g, "-$1").toLowerCase()}`);
    throw new Error(`Missing required options: ${formatted.join(", ")}`);
  }
}
