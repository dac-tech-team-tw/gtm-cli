/**
 * Resource lookup and CLI argument validation for `tags/triggers/variables get`
 * supporting mutually exclusive `--*-id` or `--name` queries.
 */

import type { OutputFormat } from "./output.ts";
import { formatApiError, getExplicitHttpStatus, NotFoundError } from "./errors.ts";
import { scanRawCliArgs } from "./filter.ts";

export interface GetCommandSpec {
  idFlagName: string; // e.g. "tag-id", "trigger-id", "variable-id"
  idShortFlag?: string; // e.g. "t" for tags get
  resourceLabel: string; // e.g. "Tag", "Trigger", "Variable"
}

export interface ParsedGetOptions {
  output: string;
  id?: string;
  name?: string;
}

export type ResolvedGetTarget =
  | { format: OutputFormat; by: "id"; id: string }
  | { format: OutputFormat; by: "name"; name: string };

const VALID_OUTPUT_FORMATS = new Set<OutputFormat>(["json", "table", "compact"]);

function validateSingleOutputFormat(
  outputValues: string[] | undefined,
  parsedOutput: string
): OutputFormat {
  if (outputValues && outputValues.length > 0) {
    for (const val of outputValues) {
      if (!VALID_OUTPUT_FORMATS.has(val as OutputFormat)) {
        throw new Error(
          `Invalid --output value: ${JSON.stringify(val)}. Valid values: json, table, compact`
        );
      }
    }
    if (outputValues.length > 1) {
      throw new Error('Duplicate option "--output" specified multiple times.');
    }
    return outputValues[0] as OutputFormat;
  }

  if (!VALID_OUTPUT_FORMATS.has(parsedOutput as OutputFormat)) {
    throw new Error(
      `Invalid --output value: ${JSON.stringify(parsedOutput)}. Valid values: json, table, compact`
    );
  }
  return parsedOutput as OutputFormat;
}

function resolveSingleNonEmptyFlag(
  flagName: string,
  rawValues: string[] | undefined,
  parsedValue: string | undefined,
  preserveWhitespace = false
): string | undefined {
  if (rawValues && rawValues.length > 0) {
    for (const val of rawValues) {
      if (!val.trim()) {
        throw new Error(`Invalid --${flagName} value: ${JSON.stringify(val)}. Value cannot be empty.`);
      }
    }
    if (rawValues.length > 1) {
      throw new Error(`Duplicate option "--${flagName}" specified multiple times.`);
    }
    return preserveWhitespace ? rawValues[0] : rawValues[0].trim();
  }

  if (parsedValue !== undefined) {
    if (!parsedValue.trim()) {
      throw new Error(
        `Invalid --${flagName} value: ${JSON.stringify(parsedValue)}. Value cannot be empty.`
      );
    }
    return preserveWhitespace ? parsedValue : parsedValue.trim();
  }

  return undefined;
}

/**
 * Single-pass CLI argument parser for `tags/triggers/variables get`.
 *
 * Enforces:
 * - Valid, non-empty, non-duplicate `-o`/`--output`
 * - Exactly one of `--<idFlagName>` or `-n`/`--name` (mutually exclusive, non-empty, non-duplicate)
 * - Exact whitespace preservation for `--name` (rejecting whitespace-only input)
 */
export function parseGetCommandArgs(
  rawArgs: string[],
  parsed: ParsedGetOptions,
  spec: GetCommandSpec
): ResolvedGetTarget {
  const longFlags = new Set([
    "account-id",
    "container-id",
    "workspace-id",
    spec.idFlagName,
    "name",
    "output",
  ]);
  const shortFlags = new Set(["a", "c", "w", "n", "o"]);
  const shortAliases: Record<string, string> = {
    o: "output",
    n: "name",
  };

  if (spec.idShortFlag) {
    shortFlags.add(spec.idShortFlag);
    shortAliases[spec.idShortFlag] = spec.idFlagName;
  }

  const seen = scanRawCliArgs(rawArgs, longFlags, shortFlags, shortAliases);

  const format = validateSingleOutputFormat(seen.get("output"), parsed.output);
  const id = resolveSingleNonEmptyFlag(spec.idFlagName, seen.get(spec.idFlagName), parsed.id, false);
  const name = resolveSingleNonEmptyFlag("name", seen.get("name"), parsed.name, true);

  if (id !== undefined && name !== undefined) {
    throw new Error(`Cannot specify both --${spec.idFlagName} and --name. Provide only one.`);
  }
  if (id === undefined && name === undefined) {
    throw new Error(`Must specify either --${spec.idFlagName} or --name.`);
  }

  if (id !== undefined) {
    return { format, by: "id", id };
  }
  return { format, by: "name", name: name! };
}

/**
 * Find a single workspace resource by exact name.
 * Throws `NotFoundError` (exit code 2) if not found.
 */
export function findResourceByName<T extends { name?: string | null }>(
  items: T[],
  name: string,
  spec: Pick<GetCommandSpec, "idFlagName" | "resourceLabel">
): T {
  const matches = items.filter((item) => item.name === name);
  if (matches.length === 0) {
    throw new NotFoundError(`${spec.resourceLabel} not found: ${JSON.stringify(name)}`);
  }
  if (matches.length > 1) {
    throw new Error(
      `Multiple ${spec.resourceLabel.toLowerCase()}s matched name ${JSON.stringify(name)}. Use --${spec.idFlagName} to select one.`
    );
  }
  return matches[0];
}

/**
 * Fetch a single workspace resource by ID or by exact name (paginating all pages).
 *
 * - By ID: converts explicit HTTP 404 responses into `NotFoundError` (exit code 2),
 *   preserving response/config metadata for `--verbose` diagnostics.
 * - By name: paginates all list pages and looks up exact match; throws `NotFoundError`
 *   only when all pages complete with zero matches (errors during pagination exit with 1).
 */
export async function fetchResourceForGet<T extends { name?: string | null }>(
  target: ResolvedGetTarget,
  spec: Pick<GetCommandSpec, "idFlagName" | "resourceLabel">,
  handlers: {
    getById: (id: string) => Promise<T>;
    listPage: (pageToken?: string) => Promise<{ items?: T[]; nextPageToken?: string | null }>;
  }
): Promise<T> {
  if (target.by === "id") {
    try {
      return await handlers.getById(target.id);
    } catch (err) {
      if (getExplicitHttpStatus(err) === 404) {
        const notFound = new NotFoundError(formatApiError(err, { verbose: false }));
        if (err && typeof err === "object") {
          const src = err as { status?: number; config?: unknown; response?: unknown };
          Object.assign(notFound, {
            status: src.status,
            config: src.config,
            response: src.response,
          });
        }
        throw notFound;
      }
      throw err;
    }
  }

  const allItems: T[] = [];
  const seenTokens = new Set<string>();
  let pageToken: string | undefined;

  do {
    const page = await handlers.listPage(pageToken);
    if (page.items) {
      allItems.push(...page.items);
    }
    const nextToken = page.nextPageToken || undefined;
    if (nextToken) {
      if (seenTokens.has(nextToken)) {
        throw new Error(
          `Pagination loop detected while listing ${spec.resourceLabel.toLowerCase()}s: repeated nextPageToken`
        );
      }
      seenTokens.add(nextToken);
    }
    pageToken = nextToken;
  } while (pageToken);

  return findResourceByName(allItems, target.name, spec);
}
