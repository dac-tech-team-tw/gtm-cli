/**
 * Folder entities fetching with pagination and read-only fallback
 */

import type { Folder, FolderEntities, Tag, Trigger, Variable } from "../api/client.ts";
import { getHttpStatus, isQuotaOrRateLimitError } from "./errors.ts";

export interface FolderEntitiesResult {
  tag: Tag[];
  trigger: Trigger[];
  variable: Variable[];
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
 * tags/triggers/variables filtered by `parentFolderId`.
 */
export async function fetchFolderEntities(
  api: FolderEntitiesApi,
  folderPath: string,
  folderId: string,
  options?: {
    onFallback?: (status: number | undefined) => void;
  }
): Promise<FolderEntitiesResult> {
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
      if (data.tag) result.tag.push(...data.tag);
      if (data.trigger) result.trigger.push(...data.trigger);
      if (data.variable) result.variable.push(...data.variable);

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
      collectPages<Tag>((token) => api.listTags(token), "tag"),
      collectPages<Trigger>((token) => api.listTriggers(token), "trigger"),
      collectPages<Variable>((token) => api.listVariables(token), "variable"),
    ]);

    return {
      tag: allTags.filter((t) => t.parentFolderId === folderId),
      trigger: allTriggers.filter((t) => t.parentFolderId === folderId),
      variable: allVariables.filter((v) => v.parentFolderId === folderId),
    };
  }
}
