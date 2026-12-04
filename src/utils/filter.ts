/**
 * Client-side filtering utilities for workspace resource list commands
 * (tags, triggers, variables).
 */

import type { Folder } from "../api/client.ts";
import type { OutputFormat } from "./output.ts";
import { isModifiedSince, parseModifiedSince } from "./modified.ts";

export interface FilterableResource {
  name?: string | null;
  type?: string | null;
  parentFolderId?: string | null;
  fingerprint?: string | null;
}

export interface RawListFilterOptions {
  folderIds?: string[];
  folderNames?: string[];
  names?: string[];
  types?: string[];
  modifiedSince?: string;
}

export interface CompiledListFilters {
  folderIds: Set<string>;
  folderNamePatterns: RegExp[];
  namePatterns: RegExp[];
  types: Set<string>;
  modifiedSinceMs: number | null;
  hasFolderFilter: boolean;
}

export interface ParsedListCommandOptions {
  output: string;
  folderId?: string[];
  folderName?: string[];
  name?: string[];
  type?: string[];
  modifiedSince?: string;
}

export interface ResolvedListCommandArgs {
  format: OutputFormat;
  filters: CompiledListFilters;
}

const VALID_OUTPUT_FORMATS = new Set<OutputFormat>(["json", "table", "compact"]);

// Long options that consume a value on `tags/triggers/variables/folders list`
const LONG_VALUE_FLAGS = new Set([
  "account-id",
  "container-id",
  "workspace-id",
  "folder-id",
  "folder-name",
  "name",
  "type",
  "modified-since",
  "output",
]);

// Short options that consume a value on `tags/triggers/variables list`
const SHORT_VALUE_FLAGS = new Set(["a", "c", "w", "o"]);

/**
 * Shared Cliffy-aligned single-pass raw CLI argument scanner.
 *
 * Lazily expands combined short flags (e.g. `-aqo=` -> `["-a", "-q", "-o="]`) only when
 * encountered as an unconsumed flag token, normalizes leading dashes (`--o`, `---name`),
 * skips values consumed by other flags, and stops at `--`.
 */
export function scanRawCliArgs(
  rawArgs: string[],
  longValueFlags: ReadonlySet<string>,
  shortValueFlags: ReadonlySet<string>,
  shortAliases: Readonly<Record<string, string>> = { o: "output" }
): Map<string, string[]> {
  const seen = new Map<string, string[]>();
  const record = (flag: string, value: string) => {
    const list = seen.get(flag) ?? [];
    list.push(value);
    seen.set(flag, list);
  };

  const tokens = [...rawArgs];

  for (let i = 0; i < tokens.length; i++) {
    const arg = tokens[i];
    if (arg === "--") {
      break;
    }

    if (!arg.startsWith("-") || arg === "-") {
      continue;
    }

    if (!arg.startsWith("--") && arg.length > 2) {
      const shortBody = arg.slice(1);
      const shortEqIdx = shortBody.indexOf("=");
      const shortFlags = shortEqIdx === -1 ? shortBody : shortBody.slice(0, shortEqIdx);
      const shortSuffix = shortEqIdx === -1 ? "" : shortBody.slice(shortEqIdx);
      if (!longValueFlags.has(shortFlags) && shortFlags.length > 1) {
        const expanded: string[] = [];
        for (let j = 0; j < shortFlags.length; j++) {
          const isLast = j === shortFlags.length - 1;
          expanded.push(`-${shortFlags[j]}${isLast ? shortSuffix : ""}`);
        }
        tokens.splice(i, 1, ...expanded);
        i--;
        continue;
      }
    }

    const body = arg.replace(/^-+/, "");
    if (!body) {
      continue;
    }

    const eqIdx = body.indexOf("=");
    const flagPart = eqIdx === -1 ? body : body.slice(0, eqIdx);
    const attachedVal = eqIdx === -1 ? undefined : body.slice(eqIdx + 1);

    if (longValueFlags.has(flagPart)) {
      if (attachedVal !== undefined) {
        record(flagPart, attachedVal);
      } else {
        record(flagPart, tokens[i + 1] ?? "");
        i++;
      }
      continue;
    }

    if (shortValueFlags.has(flagPart)) {
      const canonical = shortAliases[flagPart] ?? flagPart;
      if (attachedVal !== undefined) {
        record(canonical, attachedVal);
      } else {
        record(canonical, tokens[i + 1] ?? "");
        i++;
      }
    }
  }

  return seen;
}

/**
 * Single-pass scanner over raw CLI args for `tags/triggers/variables/folders list`.
 *
 * Properly skips values consumed by any option (so e.g. `--folder-name '--folder-id=20'`
 * or `--name '--output=compact'` is never misinterpreted as another option), preserves
 * explicit empty values (`--flag ""`, `--flag=`, `-qo=`), and catches duplicate `-o`/`--output`
 * and `--modified-since`.
 */
export function parseListCommandArgs(
  rawArgs: string[],
  parsed: ParsedListCommandOptions
): ResolvedListCommandArgs {
  const seen = scanRawCliArgs(rawArgs, LONG_VALUE_FLAGS, SHORT_VALUE_FLAGS);

  const outputValues = seen.get("output");
  let formatRaw: string;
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
    formatRaw = outputValues[0];
  } else {
    if (!VALID_OUTPUT_FORMATS.has(parsed.output as OutputFormat)) {
      throw new Error(
        `Invalid --output value: ${JSON.stringify(parsed.output)}. Valid values: json, table, compact`
      );
    }
    formatRaw = parsed.output;
  }

  const modifiedSinceValues = seen.get("modified-since");
  let modifiedSinceRaw: string | undefined;
  if (modifiedSinceValues && modifiedSinceValues.length > 0) {
    for (const val of modifiedSinceValues) {
      // Validate each explicit value so an earlier empty/invalid one isn't masked
      parseModifiedSince(val);
    }
    if (modifiedSinceValues.length > 1) {
      throw new Error('Duplicate option "--modified-since" specified multiple times.');
    }
    modifiedSinceRaw = modifiedSinceValues[0];
  } else {
    modifiedSinceRaw = parsed.modifiedSince;
  }

  const filters = compileListFilters({
    folderIds: seen.has("folder-id") ? seen.get("folder-id") : parsed.folderId,
    folderNames: seen.has("folder-name") ? seen.get("folder-name") : parsed.folderName,
    names: seen.has("name") ? seen.get("name") : parsed.name,
    types: seen.has("type") ? seen.get("type") : parsed.type,
    modifiedSince: modifiedSinceRaw,
  });

  return {
    format: formatRaw as OutputFormat,
    filters,
  };
}

function validateNonEmptyStrings(flagName: string, values?: string[]): string[] {
  if (values === undefined) {
    return [];
  }
  if (values.length === 0) {
    throw new Error(`Invalid --${flagName} value: "". Value cannot be empty.`);
  }

  const cleaned: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new Error(`Invalid --${flagName} value: ${JSON.stringify(raw)}. Value cannot be empty.`);
    }
    cleaned.push(trimmed);
  }
  return cleaned;
}

function compileRegexPatterns(flagName: string, values?: string[]): RegExp[] {
  if (values === undefined) {
    return [];
  }
  if (values.length === 0) {
    throw new Error(`Invalid --${flagName} value: "". Value cannot be empty.`);
  }

  return values.map((raw) => {
    if (!raw.trim()) {
      throw new Error(`Invalid --${flagName} value: ${JSON.stringify(raw)}. Value cannot be empty.`);
    }
    try {
      // Preserve leading/trailing whitespace in the regex pattern itself (e.g. `^Foo `)
      return new RegExp(raw, "i");
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid --${flagName} regex pattern ${JSON.stringify(raw)}: ${detail}`);
    }
  });
}

/**
 * Validate and compile raw CLI list filter options before making any API calls.
 */
export function compileListFilters(options: RawListFilterOptions): CompiledListFilters {
  const folderIds = new Set(validateNonEmptyStrings("folder-id", options.folderIds));
  const folderNamePatterns = compileRegexPatterns("folder-name", options.folderNames);
  const namePatterns = compileRegexPatterns("name", options.names);
  const types = new Set(
    validateNonEmptyStrings("type", options.types).map((t) => t.toLowerCase())
  );
  const modifiedSinceMs = options.modifiedSince !== undefined
    ? parseModifiedSince(options.modifiedSince)
    : null;

  return {
    folderIds,
    folderNamePatterns,
    namePatterns,
    types,
    modifiedSinceMs,
    hasFolderFilter: folderIds.size > 0 || folderNamePatterns.length > 0,
  };
}

/**
 * Resolve folder IDs from explicit `--folder-id` values and `--folder-name` regex patterns
 * matched against the workspace's folders.
 *
 * Returns `null` when no folder filter was requested.
 * Returns a `Set<string>` (possibly empty) when a folder filter is active.
 */
export async function resolveAllowedFolderIds(
  filters: CompiledListFilters,
  fetchFolders: () => Promise<Folder[]>
): Promise<Set<string> | null> {
  if (!filters.hasFolderFilter) {
    return null;
  }

  const allowed = new Set<string>(filters.folderIds);

  if (filters.folderNamePatterns.length > 0) {
    const folders = await fetchFolders();
    for (const folder of folders) {
      if (!folder.folderId || !folder.name) {
        continue;
      }
      if (filters.folderNamePatterns.some((re) => re.test(folder.name!))) {
        allowed.add(folder.folderId);
      }
    }
  }

  return allowed;
}

/**
 * Filter workspace resources by resolved folder IDs, name patterns, and exact (case-insensitive) type.
 */
export function applyResourceFilters<T extends FilterableResource>(
  items: T[],
  filters: CompiledListFilters,
  allowedFolderIds: Set<string> | null
): T[] {
  return items.filter((item) => {
    if (allowedFolderIds !== null) {
      if (!item.parentFolderId || !allowedFolderIds.has(item.parentFolderId)) {
        return false;
      }
    }

    if (filters.namePatterns.length > 0) {
      const name = item.name ?? "";
      if (!filters.namePatterns.some((re) => re.test(name))) {
        return false;
      }
    }

    if (filters.types.size > 0) {
      const type = (item.type ?? "").toLowerCase();
      if (!filters.types.has(type)) {
        return false;
      }
    }

    if (filters.modifiedSinceMs !== null) {
      if (!isModifiedSince(item.fingerprint, filters.modifiedSinceMs)) {
        return false;
      }
    }

    return true;
  });
}

/**
 * End-to-end helper for filtered `tags/triggers/variables list`:
 * resolves folder filters (short-circuiting resource fetch if no folders match) and applies filters.
 */
export async function fetchFilteredResources<T extends FilterableResource>(
  filters: CompiledListFilters,
  fetchFolders: () => Promise<Folder[]>,
  fetchResources: () => Promise<T[]>
): Promise<T[]> {
  const allowedFolderIds = await resolveAllowedFolderIds(filters, fetchFolders);
  if (allowedFolderIds !== null && allowedFolderIds.size === 0) {
    return [];
  }
  const items = await fetchResources();
  return applyResourceFilters(items, filters, allowedFolderIds);
}
