/**
 * Snapshot export and offline diff utilities for GTM workspace auditing.
 */

import type { BuiltInVariable, Folder, Tag, Trigger, Variable } from "../api/client.ts";
import type { OutputFormat } from "./output.ts";
import { compileListFilters, scanRawCliArgs } from "./filter.ts";
import { formatLocalIsoDateTime } from "./modified.ts";

export const SNAPSHOT_SCHEMA_VERSION = 1 as const;

export interface SnapshotFolderRef {
  folderId: string;
  name: string;
}

export interface ReferencedTriggerSummary {
  triggerId: string;
  name: string;
  type?: string;
  builtIn?: boolean;
  parentFolderId?: string;
}

export interface SnapshotDocument {
  schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION;
  exportedAt: string;
  source: {
    accountId: string;
    containerId: string;
    workspaceId: string;
  };
  scope: {
    folderIds: string[];
    folderNames: string[];
    resolvedFolders: SnapshotFolderRef[];
  };
  tags: Tag[];
  triggers: Trigger[];
  variables: Variable[];
  referencedTriggers: ReferencedTriggerSummary[];
  referencedBuiltInVariables: string[];
}

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface ModifiedResourceDiff {
  id: string;
  name: string;
  changes: FieldChange[];
}

export interface ResourceSummaryRef {
  id: string;
  name: string;
  type?: string;
}

export interface ResourceKindDiff {
  added: ResourceSummaryRef[];
  removed: ResourceSummaryRef[];
  modified: ModifiedResourceDiff[];
  unchangedCount: number;
}

export interface SnapshotDiffResult {
  summary: {
    added: number;
    removed: number;
    modified: number;
    unchanged: number;
  };
  tags: ResourceKindDiff;
  triggers: ResourceKindDiff;
  variables: ResourceKindDiff;
  referencedTriggers: ResourceKindDiff;
  referencedBuiltInVariables: {
    added: string[];
    removed: string[];
  };
}

export interface DiffDisplayRow {
  status: "+" | "-" | "~";
  entity: "tag" | "trigger" | "variable" | "referenced-trigger" | "built-in-variable";
  id: string;
  name: string;
  changes: string;
}

// Well-known GTM built-in trigger IDs (not returned by workspaces.triggers.list)
const BUILT_IN_TRIGGERS = new Map<string, string>([
  ["2147479553", "All Pages"],
  ["2147479572", "Consent Initialization - All Pages"],
  ["2147479573", "Initialization - All Pages"],
]);

// Volatile metadata fields ignored by default when diffing two snapshots
const VOLATILE_METADATA_FIELDS = new Set([
  "fingerprint",
  "modified",
  "tagManagerUrl",
  "path",
  "accountId",
  "containerId",
  "workspaceId",
]);

const VARIABLE_REF_PATTERN = /\{\{([^{}]+)\}\}/g;

const VALID_DIFF_FORMATS = new Set<OutputFormat>(["json", "table", "compact"]);

const EXPORT_LONG_VALUE_FLAGS = new Set([
  "account-id",
  "container-id",
  "workspace-id",
  "folder-id",
  "folder-name",
  "output",
]);
const EXPORT_SHORT_VALUE_FLAGS = new Set(["a", "c", "w", "o"]);

const DIFF_LONG_VALUE_FLAGS = new Set(["output"]);
const DIFF_SHORT_VALUE_FLAGS = new Set(["o"]);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortByNameAndId<T extends { name?: string | null }>(
  items: T[],
  getId: (item: T) => string,
): T[] {
  return [...items].sort((a, b) => {
    const byName = compareStrings(a.name ?? "", b.name ?? "");
    if (byName !== 0) return byName;
    return compareStrings(getId(a), getId(b));
  });
}

// Non-evaluated metadata fields ignored when scanning `{{Variable}}` references
const NON_EVALUATED_REF_FIELDS = new Set([
  "notes",
  "tagManagerUrl",
  "path",
  "fingerprint",
  "modified",
  "accountId",
  "containerId",
  "workspaceId",
  "parentFolderId",
  "tagId",
  "triggerId",
  "variableId",
]);

/**
 * Recursively extract all `{{Variable Name}}` references from evaluated GTM fields,
 * skipping documentation/metadata fields such as `notes`.
 */
export function extractVariableReferences(value: unknown, target = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    VARIABLE_REF_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = VARIABLE_REF_PATTERN.exec(value)) !== null) {
      const ref = match[1].trim();
      if (ref) {
        target.add(ref);
      }
    }
    return target;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      extractVariableReferences(item, target);
    }
    return target;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (NON_EVALUATED_REF_FIELDS.has(k)) {
        continue;
      }
      extractVariableReferences(v, target);
    }
  }
  return target;
}

/**
 * Recursively extract trigger IDs from GTM `Parameter` objects with
 * `type: "triggerReference"` (or `"trigger_reference"`).
 */
export function extractTriggerReferences(value: unknown, target = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) {
      extractTriggerReferences(item, target);
    }
    return target;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.type === "string" && typeof record.value === "string") {
      const normalizedType = record.type.replace(/[_-]/g, "").toLowerCase();
      if (normalizedType === "triggerreference") {
        const trimmed = record.value.trim();
        if (trimmed) {
          target.add(trimmed);
        }
      }
    }
    for (const v of Object.values(record)) {
      extractTriggerReferences(v, target);
    }
  }
  return target;
}

/**
 * Parse and validate CLI arguments for `gtm export`.
 */
export function parseExportCommandArgs(
  rawArgs: string[],
  parsed: { output?: string; folderId?: string[]; folderName?: string[] },
): {
  outputFile?: string;
  folderIds: string[];
  folderNames: string[];
  folderNamePatterns: RegExp[];
  hasFolderFilter: boolean;
} {
  const seen = scanRawCliArgs(rawArgs, EXPORT_LONG_VALUE_FLAGS, EXPORT_SHORT_VALUE_FLAGS);

  const outputValues = seen.get("output");
  let outputFile: string | undefined;
  if (outputValues && outputValues.length > 0) {
    for (const val of outputValues) {
      if (!val.trim()) {
        throw new Error(
          `Invalid --output value: ${JSON.stringify(val)}. File path cannot be empty.`,
        );
      }
    }
    if (outputValues.length > 1) {
      throw new Error('Duplicate option "--output" specified multiple times.');
    }
    outputFile = outputValues[0];
  } else if (parsed.output !== undefined) {
    if (!parsed.output.trim()) {
      throw new Error(
        `Invalid --output value: ${JSON.stringify(parsed.output)}. File path cannot be empty.`,
      );
    }
    outputFile = parsed.output;
  }

  const rawFolderIds = seen.has("folder-id") ? seen.get("folder-id") : parsed.folderId;
  const rawFolderNames = seen.has("folder-name") ? seen.get("folder-name") : parsed.folderName;

  const compiled = compileListFilters({
    folderIds: rawFolderIds,
    folderNames: rawFolderNames,
  });

  return {
    outputFile,
    folderIds: Array.from(compiled.folderIds).sort(compareStrings),
    folderNames: (rawFolderNames ?? []).slice().sort(compareStrings),
    folderNamePatterns: compiled.folderNamePatterns,
    hasFolderFilter: compiled.hasFolderFilter,
  };
}

/**
 * Parse and validate CLI arguments for `gtm diff`.
 */
export function parseDiffCommandArgs(
  rawArgs: string[],
  parsed: { output: string; includeMetadata?: boolean },
): {
  format: OutputFormat;
  includeMetadata: boolean;
} {
  const seen = scanRawCliArgs(rawArgs, DIFF_LONG_VALUE_FLAGS, DIFF_SHORT_VALUE_FLAGS);
  const outputValues = seen.get("output");

  let format: OutputFormat;
  if (outputValues && outputValues.length > 0) {
    for (const val of outputValues) {
      if (!VALID_DIFF_FORMATS.has(val as OutputFormat)) {
        throw new Error(
          `Invalid --output value: ${JSON.stringify(val)}. Valid values: json, table, compact`,
        );
      }
    }
    if (outputValues.length > 1) {
      throw new Error('Duplicate option "--output" specified multiple times.');
    }
    format = outputValues[0] as OutputFormat;
  } else {
    if (!VALID_DIFF_FORMATS.has(parsed.output as OutputFormat)) {
      throw new Error(
        `Invalid --output value: ${
          JSON.stringify(parsed.output)
        }. Valid values: json, table, compact`,
      );
    }
    format = parsed.output as OutputFormat;
  }

  return {
    format,
    includeMetadata: parsed.includeMetadata === true,
  };
}

/**
 * Build a deterministic audit snapshot for the requested folder scope (or whole workspace).
 */
export function buildSnapshot(params: {
  source: { accountId: string; containerId: string; workspaceId: string };
  scope: {
    folderIds: string[];
    folderNames: string[];
    allowedFolderIds: Set<string> | null;
  };
  folders: Folder[];
  tags: Tag[];
  triggers: Trigger[];
  variables: Variable[];
  builtInVariables: BuiltInVariable[];
  exportedAtMs?: number;
}): SnapshotDocument {
  const { allowedFolderIds } = params.scope;

  const inScope = (parentFolderId?: string | null): boolean => {
    if (allowedFolderIds === null) return true;
    return typeof parentFolderId === "string" && allowedFolderIds.has(parentFolderId);
  };

  const scopedTags = sortByNameAndId(
    params.tags.filter((t) => inScope(t.parentFolderId)),
    (t) => t.tagId ?? "",
  );
  const scopedTriggers = sortByNameAndId(
    params.triggers.filter((t) => inScope(t.parentFolderId)),
    (t) => t.triggerId ?? "",
  );
  const scopedVariables = sortByNameAndId(
    params.variables.filter((v) => inScope(v.parentFolderId)),
    (v) => v.variableId ?? "",
  );

  // Resolve folder summaries for scope metadata
  const resolvedFolders: SnapshotFolderRef[] = params.folders
    .filter((f) => f.folderId && (allowedFolderIds === null || allowedFolderIds.has(f.folderId)))
    .map((f) => ({ folderId: f.folderId!, name: f.name ?? "" }))
    .sort((a, b) => compareStrings(a.folderId, b.folderId));

  // Collect triggers referenced by exported tags (built-in triggers + triggers outside folder scope)
  const scopedTriggerIds = new Set(scopedTriggers.map((t) => t.triggerId).filter(Boolean));
  const workspaceTriggerById = new Map<string, Trigger>();
  for (const tr of params.triggers) {
    if (tr.triggerId) {
      workspaceTriggerById.set(tr.triggerId, tr);
    }
  }

  const referencedTriggerIds = new Set<string>();
  const addTriggerRef = (id?: string | null) => {
    if (id && !scopedTriggerIds.has(id)) {
      referencedTriggerIds.add(id);
    }
  };

  for (const tag of scopedTags) {
    for (const id of tag.firingTriggerId ?? []) addTriggerRef(id);
    for (const id of tag.blockingTriggerId ?? []) addTriggerRef(id);
  }
  for (const variable of scopedVariables) {
    for (const id of variable.enablingTriggerId ?? []) addTriggerRef(id);
    for (const id of variable.disablingTriggerId ?? []) addTriggerRef(id);
  }

  const paramTriggerRefs = new Set<string>();
  extractTriggerReferences(scopedTags, paramTriggerRefs);
  extractTriggerReferences(scopedTriggers, paramTriggerRefs);
  extractTriggerReferences(scopedVariables, paramTriggerRefs);
  for (const id of paramTriggerRefs) {
    addTriggerRef(id);
  }

  const referencedTriggers: ReferencedTriggerSummary[] = [];
  for (const id of Array.from(referencedTriggerIds).sort(compareStrings)) {
    const builtInName = BUILT_IN_TRIGGERS.get(id);
    if (builtInName) {
      referencedTriggers.push({ triggerId: id, name: builtInName, builtIn: true });
      continue;
    }
    const wsTrigger = workspaceTriggerById.get(id);
    if (wsTrigger) {
      const entry: ReferencedTriggerSummary = {
        triggerId: id,
        name: wsTrigger.name ?? "",
      };
      if (wsTrigger.type) entry.type = wsTrigger.type;
      if (wsTrigger.parentFolderId) entry.parentFolderId = wsTrigger.parentFolderId;
      referencedTriggers.push(entry);
    } else {
      referencedTriggers.push({ triggerId: id, name: `(unknown trigger ${id})` });
    }
  }

  // Collect built-in variables referenced via `{{Name}}` inside exported resources
  const allRefs = new Set<string>();
  extractVariableReferences(scopedTags, allRefs);
  extractVariableReferences(scopedTriggers, allRefs);
  extractVariableReferences(scopedVariables, allRefs);

  const builtInVarNames = new Set(
    params.builtInVariables.map((bv) => bv.name).filter((n): n is string => Boolean(n)),
  );
  const referencedBuiltInVariables = Array.from(allRefs)
    .filter((ref) => builtInVarNames.has(ref))
    .sort(compareStrings);

  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    exportedAt: formatLocalIsoDateTime(params.exportedAtMs ?? Date.now()),
    source: { ...params.source },
    scope: {
      folderIds: [...params.scope.folderIds].sort(compareStrings),
      folderNames: [...params.scope.folderNames].sort(compareStrings),
      resolvedFolders,
    },
    tags: scopedTags,
    triggers: scopedTriggers,
    variables: scopedVariables,
    referencedTriggers,
    referencedBuiltInVariables,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateResourceArray(
  arr: unknown,
  fieldName: string,
  idField: string,
  sourceLabel: string,
): void {
  if (!Array.isArray(arr)) {
    throw new Error(
      `Invalid snapshot ${JSON.stringify(sourceLabel)}: "${fieldName}" must be an array.`,
    );
  }

  const seenIds = new Set<string>();
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    if (!isPlainObject(item)) {
      throw new Error(
        `Invalid snapshot ${JSON.stringify(sourceLabel)}: "${fieldName}[${i}]" must be an object.`,
      );
    }
    const id = item[idField];
    if (typeof id !== "string" || !id.trim()) {
      throw new Error(
        `Invalid snapshot ${
          JSON.stringify(sourceLabel)
        }: "${fieldName}[${i}].${idField}" must be a non-empty string.`,
      );
    }
    if (seenIds.has(id)) {
      throw new Error(
        `Invalid snapshot ${JSON.stringify(sourceLabel)}: duplicate ${idField} ${
          JSON.stringify(id)
        } at "${fieldName}[${i}]".`,
      );
    }
    if (item.name !== undefined && item.name !== null && typeof item.name !== "string") {
      throw new Error(
        `Invalid snapshot ${
          JSON.stringify(sourceLabel)
        }: "${fieldName}[${i}].name" must be a string.`,
      );
    }
    if (item.type !== undefined && item.type !== null && typeof item.type !== "string") {
      throw new Error(
        `Invalid snapshot ${
          JSON.stringify(sourceLabel)
        }: "${fieldName}[${i}].type" must be a string.`,
      );
    }
    seenIds.add(id);
  }
}

/**
 * Parse and strictly validate a v1 snapshot JSON string loaded from disk.
 */
export function parseSnapshotJson(text: string, sourceLabel: string): SnapshotDocument {
  let parsed: unknown;
  try {
    const stripped = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    parsed = JSON.parse(stripped);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in snapshot ${JSON.stringify(sourceLabel)}: ${detail}`);
  }

  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid snapshot ${JSON.stringify(sourceLabel)}: expected a JSON object.`);
  }

  if (parsed.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported snapshot schemaVersion in ${
        JSON.stringify(sourceLabel)
      }: expected ${SNAPSHOT_SCHEMA_VERSION}, got ${JSON.stringify(parsed.schemaVersion)}.`,
    );
  }

  validateResourceArray(parsed.tags, "tags", "tagId", sourceLabel);
  validateResourceArray(parsed.triggers, "triggers", "triggerId", sourceLabel);
  validateResourceArray(parsed.variables, "variables", "variableId", sourceLabel);

  validateResourceArray(
    parsed.referencedTriggers,
    "referencedTriggers",
    "triggerId",
    sourceLabel,
  );
  const refs = parsed.referencedTriggers as Array<Record<string, unknown>>;
  for (let i = 0; i < refs.length; i++) {
    if (typeof refs[i].name !== "string") {
      throw new Error(
        `Invalid snapshot ${
          JSON.stringify(sourceLabel)
        }: "referencedTriggers[${i}].name" must be a string.`,
      );
    }
  }

  if (!Array.isArray(parsed.referencedBuiltInVariables)) {
    throw new Error(
      `Invalid snapshot ${
        JSON.stringify(sourceLabel)
      }: "referencedBuiltInVariables" must be an array of strings.`,
    );
  }
  for (let i = 0; i < parsed.referencedBuiltInVariables.length; i++) {
    const item = parsed.referencedBuiltInVariables[i];
    if (typeof item !== "string" || !item.trim()) {
      throw new Error(
        `Invalid snapshot ${
          JSON.stringify(sourceLabel)
        }: "referencedBuiltInVariables[${i}]" must be a non-empty string.`,
      );
    }
  }

  if (parsed.source !== undefined && !isPlainObject(parsed.source)) {
    throw new Error(
      `Invalid snapshot ${JSON.stringify(sourceLabel)}: "source" must be an object.`,
    );
  }

  if (parsed.scope !== undefined && !isPlainObject(parsed.scope)) {
    throw new Error(
      `Invalid snapshot ${JSON.stringify(sourceLabel)}: "scope" must be an object.`,
    );
  }

  return parsed as unknown as SnapshotDocument;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort(compareStrings)) {
      const val = (value as Record<string, unknown>)[key];
      if (val !== undefined) {
        out[key] = canonicalizeValue(val);
      }
    }
    return out;
  }
  return value;
}

function normalizeResourceForDiff(
  item: Record<string, unknown>,
  includeMetadata: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(item).sort(compareStrings)) {
    if (!includeMetadata && VOLATILE_METADATA_FIELDS.has(key)) {
      continue;
    }
    const val = item[key];
    if (val !== undefined) {
      out[key] = canonicalizeValue(val);
    }
  }
  return out;
}

function diffResourceList<T extends { name?: string | null; type?: string | null }>(
  beforeItems: T[],
  afterItems: T[],
  getId: (item: T) => string,
  includeMetadata: boolean,
): ResourceKindDiff {
  const keyOf = (item: T) => getId(item) || `name:${item.name ?? ""}`;

  const beforeMap = new Map<string, T>();
  for (const item of beforeItems) {
    beforeMap.set(keyOf(item), item);
  }

  const afterMap = new Map<string, T>();
  for (const item of afterItems) {
    afterMap.set(keyOf(item), item);
  }

  const added: ResourceSummaryRef[] = [];
  const removed: ResourceSummaryRef[] = [];
  const modified: ModifiedResourceDiff[] = [];
  let unchangedCount = 0;

  for (const [key, beforeItem] of beforeMap.entries()) {
    const afterItem = afterMap.get(key);
    if (!afterItem) {
      removed.push({
        id: getId(beforeItem),
        name: beforeItem.name ?? "",
        ...(beforeItem.type ? { type: beforeItem.type } : {}),
      });
      continue;
    }

    const normBefore = normalizeResourceForDiff(
      beforeItem as unknown as Record<string, unknown>,
      includeMetadata,
    );
    const normAfter = normalizeResourceForDiff(
      afterItem as unknown as Record<string, unknown>,
      includeMetadata,
    );

    const allKeys = Array.from(
      new Set([...Object.keys(normBefore), ...Object.keys(normAfter)]),
    ).sort(compareStrings);

    const changes: FieldChange[] = [];
    for (const field of allKeys) {
      const bStr = JSON.stringify(normBefore[field]);
      const aStr = JSON.stringify(normAfter[field]);
      if (bStr !== aStr) {
        changes.push({
          field,
          before: normBefore[field],
          after: normAfter[field],
        });
      }
    }

    if (changes.length > 0) {
      modified.push({
        id: getId(afterItem),
        name: afterItem.name ?? beforeItem.name ?? "",
        changes,
      });
    } else {
      unchangedCount++;
    }
  }

  for (const [key, afterItem] of afterMap.entries()) {
    if (!beforeMap.has(key)) {
      added.push({
        id: getId(afterItem),
        name: afterItem.name ?? "",
        ...(afterItem.type ? { type: afterItem.type } : {}),
      });
    }
  }

  const sortRef = (a: { name: string; id: string }, b: { name: string; id: string }) =>
    compareStrings(a.name, b.name) || compareStrings(a.id, b.id);

  added.sort(sortRef);
  removed.sort(sortRef);
  modified.sort(sortRef);

  return { added, removed, modified, unchangedCount };
}

/**
 * Diff two snapshot documents and return structured added/removed/modified changes.
 */
export function diffSnapshots(
  before: SnapshotDocument,
  after: SnapshotDocument,
  options?: { includeMetadata?: boolean },
): SnapshotDiffResult {
  const includeMetadata = options?.includeMetadata === true;

  const tags = diffResourceList(before.tags, after.tags, (t) => t.tagId ?? "", includeMetadata);
  const triggers = diffResourceList(
    before.triggers,
    after.triggers,
    (t) => t.triggerId ?? "",
    includeMetadata,
  );
  const variables = diffResourceList(
    before.variables,
    after.variables,
    (v) => v.variableId ?? "",
    includeMetadata,
  );
  const referencedTriggers = diffResourceList(
    before.referencedTriggers ?? [],
    after.referencedTriggers ?? [],
    (t) => t.triggerId ?? "",
    includeMetadata,
  );

  const beforeBiv = new Set(before.referencedBuiltInVariables ?? []);
  const afterBiv = new Set(after.referencedBuiltInVariables ?? []);
  const bivAdded = Array.from(afterBiv)
    .filter((n) => !beforeBiv.has(n))
    .sort(compareStrings);
  const bivRemoved = Array.from(beforeBiv)
    .filter((n) => !afterBiv.has(n))
    .sort(compareStrings);

  return {
    summary: {
      added: tags.added.length +
        triggers.added.length +
        variables.added.length +
        referencedTriggers.added.length,
      removed: tags.removed.length +
        triggers.removed.length +
        variables.removed.length +
        referencedTriggers.removed.length,
      modified: tags.modified.length +
        triggers.modified.length +
        variables.modified.length +
        referencedTriggers.modified.length,
      unchanged: tags.unchangedCount +
        triggers.unchangedCount +
        variables.unchangedCount +
        referencedTriggers.unchangedCount,
    },
    tags,
    triggers,
    variables,
    referencedTriggers,
    referencedBuiltInVariables: {
      added: bivAdded,
      removed: bivRemoved,
    },
  };
}

/**
 * Flatten a `SnapshotDiffResult` into display rows for `table` and `compact` outputs.
 */
export function flattenDiffRows(diff: SnapshotDiffResult): DiffDisplayRow[] {
  const rows: DiffDisplayRow[] = [];

  const pushKind = (
    entity: "tag" | "trigger" | "variable" | "referenced-trigger",
    kind: ResourceKindDiff,
  ) => {
    for (const item of kind.added) {
      rows.push({ status: "+", entity, id: item.id, name: item.name, changes: "(added)" });
    }
    for (const item of kind.removed) {
      rows.push({ status: "-", entity, id: item.id, name: item.name, changes: "(removed)" });
    }
    for (const item of kind.modified) {
      rows.push({
        status: "~",
        entity,
        id: item.id,
        name: item.name,
        changes: item.changes.map((c) => c.field).join(", "),
      });
    }
  };

  pushKind("tag", diff.tags);
  pushKind("trigger", diff.triggers);
  pushKind("variable", diff.variables);
  pushKind("referenced-trigger", diff.referencedTriggers);

  for (const name of diff.referencedBuiltInVariables.added) {
    rows.push({ status: "+", entity: "built-in-variable", id: "", name, changes: "(added)" });
  }
  for (const name of diff.referencedBuiltInVariables.removed) {
    rows.push({ status: "-", entity: "built-in-variable", id: "", name, changes: "(removed)" });
  }

  return rows;
}
