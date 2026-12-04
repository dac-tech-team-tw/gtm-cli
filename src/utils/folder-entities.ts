/**
 * Folder entities fetching, kind filtering, and table/compact formatting
 */

import type { Folder, FolderEntities, Tag, Trigger, Variable } from "../api/client.ts";
import { getHttpStatus, isQuotaOrRateLimitError } from "./errors.ts";
import { scanRawCliArgs } from "./filter.ts";
import { formatFingerprintTable, isModifiedSince, parseModifiedSince } from "./modified.ts";

export type FolderEntityKind = "tag" | "trigger" | "variable";

export const ALL_FOLDER_ENTITY_KINDS: readonly FolderEntityKind[] = [
  "tag",
  "trigger",
  "variable",
];

const KIND_ALIASES = new Map<string, FolderEntityKind>([
  ["tag", "tag"],
  ["tags", "tag"],
  ["trigger", "trigger"],
  ["triggers", "trigger"],
  ["variable", "variable"],
  ["variables", "variable"],
]);

const VALID_OUTPUT_FORMATS = new Set(["json", "table", "compact"]);

export interface FolderEntitiesResult {
  tag: Tag[];
  trigger: Trigger[];
  variable: Variable[];
}

export interface FolderEntityRow {
  entity: FolderEntityKind;
  id: string;
  name: string;
  type: string;
  fingerprint: string;
  modified: string;
}

export interface FolderEntitiesApi {
  entities: (params: { path: string; pageToken?: string }) => Promise<{ data: FolderEntities }>;
  getFolder: (params: { path: string }) => Promise<{ data: Folder }>;
  listTags: (
    pageToken?: string
  ) => Promise<{ data: { tag?: Tag[]; nextPageToken?: string | null } }>;
  listTriggers: (
    pageToken?: string
  ) => Promise<{ data: { trigger?: Trigger[]; nextPageToken?: string | null } }>;
  listVariables: (
    pageToken?: string
  ) => Promise<{ data: { variable?: Variable[]; nextPageToken?: string | null } }>;
}

/**
 * Extract `--kind` values from raw CLI args so explicit empty values (`--kind ""`, `--kind=`)
 * are preserved instead of being silently dropped by Cliffy's `{ collect: true }` string parser.
 */
export function extractKindArgs(
  rawArgs: string[],
  parsedKinds?: string[]
): string[] | undefined {
  const extracted: string[] = [];
  let sawFlag = false;

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg === "--") {
      break;
    }
    if (arg === "--kind") {
      sawFlag = true;
      extracted.push(rawArgs[i + 1] ?? "");
      i++;
    } else if (arg.startsWith("--kind=")) {
      sawFlag = true;
      extracted.push(arg.slice("--kind=".length));
    }
  }

  return sawFlag ? extracted : parsedKinds;
}

/**
 * Extract `-o`/`--output` value from raw CLI args so explicit empty values
 * (`--output=`, `-o=`, `-o ""`, `-qo=`, `-qo ""`) are preserved instead of falling back
 * to Cliffy's default.
 */
export function extractOutputFormatArg(
  rawArgs: string[],
  parsedOutput: string
): string {
  let extracted: string | undefined;

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg === "--") {
      break;
    }
    if (arg === "--output") {
      extracted = rawArgs[i + 1] ?? "";
      i++;
    } else if (arg.startsWith("--output=")) {
      extracted = arg.slice("--output=".length);
    } else if (/^-[qv]*o$/.test(arg)) {
      extracted = rawArgs[i + 1] ?? "";
      i++;
    } else if (/^-[qv]*o=/.test(arg)) {
      extracted = arg.slice(arg.indexOf("=") + 1);
    }
  }

  return extracted !== undefined ? extracted : parsedOutput;
}

/**
 * Validate output format for `folders entities` before making API calls.
 */
export function parseFolderEntitiesOutputFormat(
  format: string
): "json" | "table" | "compact" {
  if (!VALID_OUTPUT_FORMATS.has(format)) {
    throw new Error(
      `Invalid --output value: ${JSON.stringify(format)}. Valid values: json, table, compact`
    );
  }
  return format as "json" | "table" | "compact";
}

/**
 * Parse repeatable / comma-separated `--kind` values (accepts singular or plural).
 * Defaults to all three kinds when omitted.
 */
export function parseFolderEntityKinds(inputs?: string[]): Set<FolderEntityKind> {
  if (inputs === undefined) {
    return new Set(ALL_FOLDER_ENTITY_KINDS);
  }
  if (inputs.length === 0) {
    throw new Error('Invalid --kind value: "". Valid values: tag, trigger, variable');
  }

  const kinds = new Set<FolderEntityKind>();
  for (const rawInput of inputs) {
    const parts = rawInput.split(",");
    for (const part of parts) {
      const normalized = part.trim().toLowerCase();
      if (!normalized) {
        throw new Error(
          `Invalid --kind value: ${JSON.stringify(rawInput)}. Valid values: tag, trigger, variable`
        );
      }
      const mapped = KIND_ALIASES.get(normalized);
      if (!mapped) {
        throw new Error(
          `Invalid --kind value: ${JSON.stringify(part.trim())}. Valid values: tag, trigger, variable`
        );
      }
      kinds.add(mapped);
    }
  }

  return kinds;
}

/**
 * Flatten folder entities into summary rows for table and compact outputs.
 */
export function flattenFolderEntities(
  entities: FolderEntitiesResult,
  kinds?: Set<FolderEntityKind>
): FolderEntityRow[] {
  const activeKinds = kinds ?? new Set(ALL_FOLDER_ENTITY_KINDS);
  const rows: FolderEntityRow[] = [];

  if (activeKinds.has("tag")) {
    for (const tag of entities.tag) {
      rows.push({
        entity: "tag",
        id: tag.tagId ?? "",
        name: tag.name ?? "",
        type: tag.type ?? "",
        fingerprint: tag.fingerprint ?? "",
        modified: formatFingerprintTable(tag.fingerprint),
      });
    }
  }

  if (activeKinds.has("trigger")) {
    for (const trigger of entities.trigger) {
      rows.push({
        entity: "trigger",
        id: trigger.triggerId ?? "",
        name: trigger.name ?? "",
        type: trigger.type ?? "",
        fingerprint: trigger.fingerprint ?? "",
        modified: formatFingerprintTable(trigger.fingerprint),
      });
    }
  }

  if (activeKinds.has("variable")) {
    for (const variable of entities.variable) {
      rows.push({
        entity: "variable",
        id: variable.variableId ?? "",
        name: variable.name ?? "",
        type: variable.type ?? "",
        fingerprint: variable.fingerprint ?? "",
        modified: formatFingerprintTable(variable.fingerprint),
      });
    }
  }

  return rows;
}

/**
 * Format flattened folder entity rows as tab-separated compact lines: `<entity>\t<id>\t<name>`
 */
export function formatFolderEntitiesCompact(rows: FolderEntityRow[]): string[] {
  return rows.map((row) => `${row.entity}\t${row.id}\t${row.name}`);
}

async function collectPages<T>(
  fetchPage: (
    pageToken?: string
  ) => Promise<{ data: Record<string, unknown> & { nextPageToken?: string | null } }>,
  key: string
): Promise<T[]> {
  const items: T[] = [];
  const seenTokens = new Set<string>();
  let pageToken: string | undefined;

  do {
    const response = await fetchPage(pageToken);
    const pageItems = response.data?.[key] as T[] | undefined;
    if (pageItems) {
      items.push(...pageItems);
    }

    const nextToken = response.data?.nextPageToken || undefined;
    if (nextToken) {
      if (seenTokens.has(nextToken)) {
        throw new Error(`Pagination loop detected while listing ${key}: repeated nextPageToken`);
      }
      seenTokens.add(nextToken);
    }
    pageToken = nextToken;
  } while (pageToken);

  return items;
}

/**
 * Fetch all entities (tags, triggers, variables) in a folder with full pagination.
 *
 * If the GTM API `folders.entities` POST endpoint returns 403/404 (excluding quota/rate-limit
 * errors), verifies the folder exists via `folders.get` and falls back to listing workspace
 * tags/triggers/variables filtered by `parentFolderId` (only querying requested `kinds`).
 */
const FOLDER_ENTITIES_LONG_VALUE_FLAGS = new Set([
  "account-id",
  "container-id",
  "workspace-id",
  "folder-id",
  "kind",
  "modified-since",
  "output",
]);
const FOLDER_ENTITIES_SHORT_VALUE_FLAGS = new Set(["a", "c", "w", "o"]);

/**
 * Single-pass CLI argument parser for `folders entities`, aligning with Cliffy's
 * flag normalization and rejecting explicit empty or duplicate `-o` / `--modified-since`.
 */
export function parseFolderEntitiesCommandArgs(
  rawArgs: string[],
  parsed: { output: string; kind?: string[]; modifiedSince?: string }
): {
  format: "json" | "table" | "compact";
  kinds: Set<FolderEntityKind>;
  modifiedSinceMs: number | null;
} {
  const seen = scanRawCliArgs(
    rawArgs,
    FOLDER_ENTITIES_LONG_VALUE_FLAGS,
    FOLDER_ENTITIES_SHORT_VALUE_FLAGS
  );

  const outputValues = seen.get("output");
  let format: "json" | "table" | "compact";
  if (outputValues && outputValues.length > 0) {
    for (const val of outputValues) {
      parseFolderEntitiesOutputFormat(val);
    }
    if (outputValues.length > 1) {
      throw new Error('Duplicate option "--output" specified multiple times.');
    }
    format = parseFolderEntitiesOutputFormat(outputValues[0]);
  } else {
    format = parseFolderEntitiesOutputFormat(parsed.output);
  }

  const kinds = parseFolderEntityKinds(seen.has("kind") ? seen.get("kind") : parsed.kind);

  const modifiedSinceValues = seen.get("modified-since");
  let modifiedSinceMs: number | null = null;
  if (modifiedSinceValues && modifiedSinceValues.length > 0) {
    for (const val of modifiedSinceValues) {
      parseModifiedSince(val);
    }
    if (modifiedSinceValues.length > 1) {
      throw new Error('Duplicate option "--modified-since" specified multiple times.');
    }
    modifiedSinceMs = parseModifiedSince(modifiedSinceValues[0]);
  } else if (parsed.modifiedSince !== undefined) {
    modifiedSinceMs = parseModifiedSince(parsed.modifiedSince);
  }

  return { format, kinds, modifiedSinceMs };
}

export async function fetchFolderEntities(
  api: FolderEntitiesApi,
  folderPath: string,
  folderId: string,
  options?: {
    kinds?: Set<FolderEntityKind>;
    modifiedSinceMs?: number | null;
    onFallback?: (status: number | undefined) => void;
  }
): Promise<FolderEntitiesResult> {
  const kinds = options?.kinds ?? new Set(ALL_FOLDER_ENTITY_KINDS);
  const modifiedSinceMs = options?.modifiedSinceMs ?? null;
  const matchesTime = (fp?: string | null) =>
    modifiedSinceMs === null || isModifiedSince(fp, modifiedSinceMs);
  const result: FolderEntitiesResult = {
    tag: [],
    trigger: [],
    variable: [],
  };

  const seenTokens = new Set<string>();
  let pageToken: string | undefined;
  let isFirstPage = true;

  try {
    do {
      const response = await api.entities({
        path: folderPath,
        pageToken,
      });
      const data = response.data || {};
      if (kinds.has("tag") && data.tag) {
        result.tag.push(...data.tag.filter((t) => matchesTime(t.fingerprint)));
      }
      if (kinds.has("trigger") && data.trigger) {
        result.trigger.push(...data.trigger.filter((t) => matchesTime(t.fingerprint)));
      }
      if (kinds.has("variable") && data.variable) {
        result.variable.push(...data.variable.filter((v) => matchesTime(v.fingerprint)));
      }

      const nextToken = data.nextPageToken || undefined;
      if (nextToken) {
        if (seenTokens.has(nextToken)) {
          throw new Error("Pagination loop detected while listing folder entities: repeated nextPageToken");
        }
        seenTokens.add(nextToken);
      }
      pageToken = nextToken;
      isFirstPage = false;
    } while (pageToken);

    return result;
  } catch (err) {
    const status = getHttpStatus(err);
    if (!isFirstPage || (status !== 403 && status !== 404) || isQuotaOrRateLimitError(err)) {
      throw err;
    }

    // Verify the folder actually exists and is readable before falling back
    try {
      await api.getFolder({ path: folderPath });
    } catch {
      throw err;
    }

    options?.onFallback?.(status);

    const [allTags, allTriggers, allVariables] = await Promise.all([
      kinds.has("tag") ? collectPages<Tag>((token) => api.listTags(token), "tag") : Promise.resolve([]),
      kinds.has("trigger")
        ? collectPages<Trigger>((token) => api.listTriggers(token), "trigger")
        : Promise.resolve([]),
      kinds.has("variable")
        ? collectPages<Variable>((token) => api.listVariables(token), "variable")
        : Promise.resolve([]),
    ]);

    return {
      tag: allTags.filter((t) => t.parentFolderId === folderId && matchesTime(t.fingerprint)),
      trigger: allTriggers.filter(
        (t) => t.parentFolderId === folderId && matchesTime(t.fingerprint)
      ),
      variable: allVariables.filter(
        (v) => v.parentFolderId === folderId && matchesTime(v.fingerprint)
      ),
    };
  }
}
