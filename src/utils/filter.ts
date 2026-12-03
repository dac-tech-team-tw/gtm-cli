/**
 * Client-side filtering utilities for workspace resource list commands
 * (tags, triggers, variables).
 */

import type { Folder } from "../api/client.ts";

export interface FilterableResource {
  name?: string | null;
  type?: string | null;
  parentFolderId?: string | null;
}

export interface RawListFilterOptions {
  folderIds?: string[];
  folderNames?: string[];
  names?: string[];
  types?: string[];
}

export interface CompiledListFilters {
  folderIds: Set<string>;
  folderNamePatterns: RegExp[];
  namePatterns: RegExp[];
  types: Set<string>;
  hasFolderFilter: boolean;
}

/**
 * Extract repeated long flag values from raw CLI args so explicit empty values
 * (`--flag ""`, `--flag=`) are preserved instead of being silently dropped by Cliffy.
 */
export function extractLongFlagValues(
  rawArgs: string[],
  flagName: string,
  parsedValues?: string[]
): string[] | undefined {
  const exact = `--${flagName}`;
  const prefix = `${exact}=`;
  const extracted: string[] = [];
  let sawFlag = false;

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg === "--") {
      break;
    }
    if (arg === exact) {
      sawFlag = true;
      extracted.push(rawArgs[i + 1] ?? "");
      i++;
    } else if (arg.startsWith(prefix)) {
      sawFlag = true;
      extracted.push(arg.slice(prefix.length));
    }
  }

  return sawFlag ? extracted : parsedValues;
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
  const cleaned = validateNonEmptyStrings(flagName, values);
  return cleaned.map((pattern) => {
    try {
      return new RegExp(pattern, "i");
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid --${flagName} regex pattern ${JSON.stringify(pattern)}: ${detail}`);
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

  return {
    folderIds,
    folderNamePatterns,
    namePatterns,
    types,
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

    return true;
  });
}
