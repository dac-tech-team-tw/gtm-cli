import assert from "node:assert/strict";
import {
  extractKindArgs,
  extractOutputFormatArg,
  fetchFolderEntities,
  flattenFolderEntities,
  formatFolderEntitiesCompact,
  parseFolderEntitiesCommandArgs,
  parseFolderEntitiesOutputFormat,
  parseFolderEntityKinds,
  type FolderEntitiesApi,
} from "./folder-entities.ts";
import { formatFingerprintTable } from "./modified.ts";

function makeHttpError(status: number, message: string, reason?: string): Error {
  return Object.assign(new Error(message), {
    status,
    errors: reason ? [{ message, reason }] : undefined,
    response: {
      status,
      data: {
        error: {
          code: status,
          message,
          errors: reason ? [{ message, reason }] : undefined,
        },
      },
    },
  });
}

Deno.test("fetchFolderEntities merges tag, trigger, and variable arrays across pages", async () => {
  const seenTokens: Array<string | undefined> = [];
  const api: FolderEntitiesApi = {
    entities: ({ pageToken }) => {
      seenTokens.push(pageToken);
      if (!pageToken) {
        return Promise.resolve({
          data: {
            tag: [{ tagId: "1", name: "Tag 1" }],
            trigger: [{ triggerId: "10", name: "Trigger 1" }],
            nextPageToken: "page-2",
          },
        });
      }
      return Promise.resolve({
        data: {
          tag: [{ tagId: "2", name: "Tag 2" }],
          variable: [{ variableId: "20", name: "Var 1" }],
        },
      });
    },
    getFolder: () => Promise.reject(new Error("should not call getFolder")),
    listTags: () => Promise.reject(new Error("should not call listTags")),
    listTriggers: () => Promise.reject(new Error("should not call listTriggers")),
    listVariables: () => Promise.reject(new Error("should not call listVariables")),
  };

  const result = await fetchFolderEntities(
    api,
    "accounts/1/containers/2/workspaces/3/folders/42",
    "42"
  );

  assert.deepEqual(seenTokens, [undefined, "page-2"]);
  assert.deepEqual(result.tag.map((t) => t.tagId), ["1", "2"]);
  assert.deepEqual(result.trigger.map((t) => t.triggerId), ["10"]);
  assert.deepEqual(result.variable.map((v) => v.variableId), ["20"]);
});

Deno.test("fetchFolderEntities returns empty arrays for an empty folder", async () => {
  const api: FolderEntitiesApi = {
    entities: () => Promise.resolve({ data: {} }),
    getFolder: () => Promise.reject(new Error("should not call getFolder")),
    listTags: () => Promise.reject(new Error("should not call listTags")),
    listTriggers: () => Promise.reject(new Error("should not call listTriggers")),
    listVariables: () => Promise.reject(new Error("should not call listVariables")),
  };

  const result = await fetchFolderEntities(
    api,
    "accounts/1/containers/2/workspaces/3/folders/42",
    "42"
  );

  assert.deepEqual(result, { tag: [], trigger: [], variable: [] });
});

Deno.test("fetchFolderEntities falls back to filtered workspace lists when entities returns 404/403 but folder is readable", async () => {
  let fallbackStatus: number | undefined;
  const api: FolderEntitiesApi = {
    entities: () => Promise.reject(makeHttpError(404, "Not found or permission denied.")),
    getFolder: () => Promise.resolve({ data: { folderId: "42", name: "Team A" } }),
    listTags: (pageToken) =>
      Promise.resolve({
        data: !pageToken
          ? {
            tag: [
              { tagId: "1", name: "Keep 1", parentFolderId: "42" },
              { tagId: "2", name: "Other", parentFolderId: "99" },
            ],
            nextPageToken: "t2",
          }
          : {
            tag: [{ tagId: "3", name: "Keep 2", parentFolderId: "42" }],
          },
      }),
    listTriggers: () =>
      Promise.resolve({
        data: {
          trigger: [
            { triggerId: "10", name: "Keep Trigger", parentFolderId: "42" },
            { triggerId: "11", name: "Root Trigger" },
          ],
        },
      }),
    listVariables: () =>
      Promise.resolve({
        data: {
          variable: [{ variableId: "20", name: "Keep Var", parentFolderId: "42" }],
        },
      }),
  };

  const result = await fetchFolderEntities(
    api,
    "accounts/1/containers/2/workspaces/3/folders/42",
    "42",
    { onFallback: (status) => { fallbackStatus = status; } }
  );

  assert.equal(fallbackStatus, 404);
  assert.deepEqual(result.tag.map((t) => t.tagId), ["1", "3"]);
  assert.deepEqual(result.trigger.map((t) => t.triggerId), ["10"]);
  assert.deepEqual(result.variable.map((v) => v.variableId), ["20"]);
});

Deno.test("fetchFolderEntities does NOT fall back on 403 quota/rate-limit errors (legacy or RPC ErrorInfo)", async () => {
  const cases = [
    makeHttpError(403, "Quota exceeded for quota metric.", "rateLimitExceeded"),
    Object.assign(new Error("Rate limit exceeded via ErrorInfo."), {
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
    }),
  ];

  for (const quotaErr of cases) {
    let getFolderCalls = 0;
    let listTagsCalls = 0;
    let listTriggersCalls = 0;
    let listVariablesCalls = 0;

    const api: FolderEntitiesApi = {
      entities: () => Promise.reject(quotaErr),
      getFolder: () => {
        getFolderCalls++;
        return Promise.resolve({ data: { folderId: "42" } });
      },
      listTags: () => {
        listTagsCalls++;
        return Promise.resolve({ data: { tag: [] } });
      },
      listTriggers: () => {
        listTriggersCalls++;
        return Promise.resolve({ data: { trigger: [] } });
      },
      listVariables: () => {
        listVariablesCalls++;
        return Promise.resolve({ data: { variable: [] } });
      },
    };

    await assert.rejects(
      fetchFolderEntities(api, "accounts/1/containers/2/workspaces/3/folders/42", "42"),
      { message: quotaErr.message }
    );

    assert.equal(getFolderCalls, 0);
    assert.equal(listTagsCalls, 0);
    assert.equal(listTriggersCalls, 0);
    assert.equal(listVariablesCalls, 0);
  }
});

Deno.test("fetchFolderEntities rethrows original error when folder itself is not found", async () => {
  const api: FolderEntitiesApi = {
    entities: () => Promise.reject(makeHttpError(404, "Not found or permission denied.")),
    getFolder: () => Promise.reject(makeHttpError(404, "Folder does not exist.")),
    listTags: () => Promise.reject(new Error("should not call listTags")),
    listTriggers: () => Promise.reject(new Error("should not call listTriggers")),
    listVariables: () => Promise.reject(new Error("should not call listVariables")),
  };

  await assert.rejects(
    fetchFolderEntities(api, "accounts/1/containers/2/workspaces/3/folders/999", "999"),
    { message: "Not found or permission denied." }
  );
});

Deno.test("fetchFolderEntities rethrows non-403/404 errors without calling getFolder", async () => {
  const api: FolderEntitiesApi = {
    entities: () => Promise.reject(makeHttpError(500, "Internal Server Error")),
    getFolder: () => Promise.reject(new Error("should not call getFolder")),
    listTags: () => Promise.reject(new Error("should not call listTags")),
    listTriggers: () => Promise.reject(new Error("should not call listTriggers")),
    listVariables: () => Promise.reject(new Error("should not call listVariables")),
  };

  await assert.rejects(
    fetchFolderEntities(api, "accounts/1/containers/2/workspaces/3/folders/42", "42"),
    { message: "Internal Server Error" }
  );
});

Deno.test("fetchFolderEntities rejects on 403/404 during second page without falling back", async () => {
  let calls = 0;
  const api: FolderEntitiesApi = {
    entities: () => {
      calls++;
      if (calls === 1) {
        return Promise.resolve({
          data: { tag: [{ tagId: "1" }], nextPageToken: "page-2" },
        });
      }
      return Promise.reject(makeHttpError(404, "Page 2 failed"));
    },
    getFolder: () => Promise.reject(new Error("should not fall back on page 2")),
    listTags: () => Promise.reject(new Error("should not call listTags")),
    listTriggers: () => Promise.reject(new Error("should not call listTriggers")),
    listVariables: () => Promise.reject(new Error("should not call listVariables")),
  };

  await assert.rejects(
    fetchFolderEntities(api, "accounts/1/containers/2/workspaces/3/folders/42", "42"),
    { message: "Page 2 failed" }
  );
});

Deno.test("fetchFolderEntities rejects if fallback list fails mid-way without returning partial results", async () => {
  const api: FolderEntitiesApi = {
    entities: () => Promise.reject(makeHttpError(403, "Not found or permission denied.")),
    getFolder: () => Promise.resolve({ data: { folderId: "42", name: "Team A" } }),
    listTags: () => Promise.resolve({ data: { tag: [{ tagId: "1", parentFolderId: "42" }] } }),
    listTriggers: () => Promise.resolve({ data: { trigger: [] } }),
    listVariables: () => Promise.reject(makeHttpError(503, "Variables service unavailable")),
  };

  await assert.rejects(
    fetchFolderEntities(api, "accounts/1/containers/2/workspaces/3/folders/42", "42"),
    { message: "Variables service unavailable" }
  );
});

Deno.test("fetchFolderEntities detects repeated nextPageToken in both main and fallback pagination", async () => {
  const mainLoopApi: FolderEntitiesApi = {
    entities: () =>
      Promise.resolve({
        data: { tag: [{ tagId: "1" }], nextPageToken: "stuck-token" },
      }),
    getFolder: () => Promise.reject(new Error("should not call getFolder")),
    listTags: () => Promise.reject(new Error("should not call listTags")),
    listTriggers: () => Promise.reject(new Error("should not call listTriggers")),
    listVariables: () => Promise.reject(new Error("should not call listVariables")),
  };

  await assert.rejects(
    fetchFolderEntities(mainLoopApi, "accounts/1/containers/2/workspaces/3/folders/42", "42"),
    /Pagination loop detected/
  );

  const fallbackLoopApi: FolderEntitiesApi = {
    entities: () => Promise.reject(makeHttpError(404, "Not found or permission denied.")),
    getFolder: () => Promise.resolve({ data: { folderId: "42" } }),
    listTags: () =>
      Promise.resolve({
        data: { tag: [{ tagId: "1", parentFolderId: "42" }], nextPageToken: "stuck-tag-token" },
      }),
    listTriggers: () => Promise.resolve({ data: { trigger: [] } }),
    listVariables: () => Promise.resolve({ data: { variable: [] } }),
  };

  await assert.rejects(
    fetchFolderEntities(fallbackLoopApi, "accounts/1/containers/2/workspaces/3/folders/42", "42"),
    /Pagination loop detected/
  );
});

Deno.test("parseFolderEntityKinds supports defaults, singular/plural, comma-separated, and rejects invalid or prototype values", () => {
  assert.deepEqual(
    Array.from(parseFolderEntityKinds(undefined)),
    ["tag", "trigger", "variable"]
  );
  assert.deepEqual(
    Array.from(parseFolderEntityKinds(["Tags", "variable, triggers"])),
    ["tag", "variable", "trigger"]
  );
  assert.deepEqual(Array.from(parseFolderEntityKinds(["tag"])), ["tag"]);

  assert.throws(() => parseFolderEntityKinds([]), /Invalid --kind value/);
  assert.throws(() => parseFolderEntityKinds([""]), /Invalid --kind value/);
  assert.throws(() => parseFolderEntityKinds(["tag,"]), /Invalid --kind value/);
  assert.throws(() => parseFolderEntityKinds(["folder"]), /Invalid --kind value/);
  assert.throws(() => parseFolderEntityKinds(["constructor"]), /Invalid --kind value/);
  assert.throws(() => parseFolderEntityKinds(["__proto__"]), /Invalid --kind value/);
  assert.throws(() => parseFolderEntityKinds(["toString"]), /Invalid --kind value/);
});

Deno.test("extractKindArgs preserves explicit empty --kind values and rejects them via parseFolderEntityKinds", () => {
  assert.equal(extractKindArgs(["--folder-id", "42"], undefined), undefined);
  assert.deepEqual(extractKindArgs(["--folder-id", "42", "--kind="], undefined), [""]);
  assert.deepEqual(extractKindArgs(["--folder-id", "42", "--kind", ""], undefined), [""]);
  assert.deepEqual(
    extractKindArgs(["--folder-id", "42", "--kind", "tag", "--kind", ""], ["tag"]),
    ["tag", ""]
  );
  assert.deepEqual(
    extractKindArgs(["--kind", "tags,variables", "--kind=trigger"], ["tags,variables", "trigger"]),
    ["tags,variables", "trigger"]
  );

  assert.throws(
    () => parseFolderEntityKinds(extractKindArgs(["--kind="], undefined)),
    /Invalid --kind value/
  );
  assert.throws(
    () => parseFolderEntityKinds(extractKindArgs(["--kind", ""], undefined)),
    /Invalid --kind value/
  );
  assert.throws(
    () => parseFolderEntityKinds(extractKindArgs(["--kind", "tag", "--kind", ""], ["tag"])),
    /Invalid --kind value/
  );
});

Deno.test("parseFolderEntitiesOutputFormat and extractOutputFormatArg validate formats and reject explicit empty values", () => {
  assert.equal(parseFolderEntitiesOutputFormat("table"), "table");
  assert.equal(parseFolderEntitiesOutputFormat("json"), "json");
  assert.equal(parseFolderEntitiesOutputFormat("compact"), "compact");
  assert.throws(() => parseFolderEntitiesOutputFormat("jsno"), /Invalid --output value/);
  assert.throws(() => parseFolderEntitiesOutputFormat(""), /Invalid --output value/);

  assert.equal(extractOutputFormatArg(["--folder-id", "42"], "table"), "table");
  assert.equal(extractOutputFormatArg(["--output="], "table"), "");
  assert.equal(extractOutputFormatArg(["-o="], "table"), "");
  assert.equal(extractOutputFormatArg(["-o", ""], "table"), "");
  assert.equal(extractOutputFormatArg(["-qo="], "table"), "");
  assert.equal(extractOutputFormatArg(["-qo", ""], "table"), "");
  assert.equal(extractOutputFormatArg(["-qvo", "json"], "json"), "json");
  assert.equal(extractOutputFormatArg(["--output", "json", "-o="], "json"), "");
  assert.throws(
    () => parseFolderEntitiesOutputFormat(extractOutputFormatArg(["--output="], "table")),
    /Invalid --output value/
  );
  assert.throws(
    () => parseFolderEntitiesOutputFormat(extractOutputFormatArg(["-qo", ""], "table")),
    /Invalid --output value/
  );
  assert.throws(
    () => parseFolderEntitiesOutputFormat(extractOutputFormatArg(["-qo="], "table")),
    /Invalid --output value/
  );
});

Deno.test("flattenFolderEntities and formatFolderEntitiesCompact produce summary rows in entity order", () => {
  const entities = {
    tag: [{ tagId: "980", name: "[JSO]FB-BaseCode-MA廣告", type: "html", fingerprint: "1001" }],
    trigger: [{ triggerId: "594", name: "[JSO]Scroll", type: "scrollDepth", fingerprint: "1002" }],
    variable: [{ variableId: "12", name: "GA4 ID", type: "c", fingerprint: "1003" }],
  };

  const allRows = flattenFolderEntities(entities);
  assert.deepEqual(allRows, [
    {
      entity: "tag",
      id: "980",
      name: "[JSO]FB-BaseCode-MA廣告",
      type: "html",
      fingerprint: "1001",
      modified: formatFingerprintTable("1001"),
    },
    {
      entity: "trigger",
      id: "594",
      name: "[JSO]Scroll",
      type: "scrollDepth",
      fingerprint: "1002",
      modified: formatFingerprintTable("1002"),
    },
    {
      entity: "variable",
      id: "12",
      name: "GA4 ID",
      type: "c",
      fingerprint: "1003",
      modified: formatFingerprintTable("1003"),
    },
  ]);

  assert.deepEqual(formatFolderEntitiesCompact(allRows), [
    "tag\t980\t[JSO]FB-BaseCode-MA廣告",
    "trigger\t594\t[JSO]Scroll",
    "variable\t12\tGA4 ID",
  ]);

  const onlyTags = flattenFolderEntities(entities, parseFolderEntityKinds(["tag"]));
  assert.deepEqual(onlyTags.map((r) => r.entity), ["tag"]);
});

Deno.test("fetchFolderEntities respects kinds in both main and fallback paths without calling unrequested list APIs", async () => {
  const mainApi: FolderEntitiesApi = {
    entities: () =>
      Promise.resolve({
        data: {
          tag: [{ tagId: "1", name: "T1" }],
          trigger: [{ triggerId: "2", name: "Tr1" }],
          variable: [{ variableId: "3", name: "V1" }],
        },
      }),
    getFolder: () => Promise.reject(new Error("should not call getFolder")),
    listTags: () => Promise.reject(new Error("should not call listTags")),
    listTriggers: () => Promise.reject(new Error("should not call listTriggers")),
    listVariables: () => Promise.reject(new Error("should not call listVariables")),
  };

  const mainFiltered = await fetchFolderEntities(
    mainApi,
    "accounts/1/containers/2/workspaces/3/folders/42",
    "42",
    { kinds: parseFolderEntityKinds(["tag"]) }
  );
  assert.deepEqual(mainFiltered.tag.map((t) => t.tagId), ["1"]);
  assert.deepEqual(mainFiltered.trigger, []);
  assert.deepEqual(mainFiltered.variable, []);

  let listTagsCalls = 0;
  let listTriggersCalls = 0;
  let listVariablesCalls = 0;

  const fallbackApi: FolderEntitiesApi = {
    entities: () => Promise.reject(makeHttpError(404, "Not found or permission denied.")),
    getFolder: () => Promise.resolve({ data: { folderId: "42" } }),
    listTags: () => {
      listTagsCalls++;
      return Promise.resolve({
        data: {
          tag: [
            { tagId: "1", name: "Keep", parentFolderId: "42" },
            { tagId: "2", name: "Skip", parentFolderId: "99" },
          ],
        },
      });
    },
    listTriggers: () => {
      listTriggersCalls++;
      return Promise.resolve({ data: { trigger: [] } });
    },
    listVariables: () => {
      listVariablesCalls++;
      return Promise.resolve({ data: { variable: [] } });
    },
  };

  const fallbackFiltered = await fetchFolderEntities(
    fallbackApi,
    "accounts/1/containers/2/workspaces/3/folders/42",
    "42",
    { kinds: parseFolderEntityKinds(["tag"]) }
  );
  assert.deepEqual(fallbackFiltered.tag.map((t) => t.tagId), ["1"]);
  assert.deepEqual(fallbackFiltered.trigger, []);
  assert.deepEqual(fallbackFiltered.variable, []);
  assert.equal(listTagsCalls, 1);
  assert.equal(listTriggersCalls, 0);
  assert.equal(listVariablesCalls, 0);
});

Deno.test("fetchFolderEntities and parseFolderEntitiesCommandArgs filter by --modified-since and validate args", async () => {
  const cutoff = new Date(2026, 10, 23, 0, 0, 0, 0).getTime();
  const parsed = parseFolderEntitiesCommandArgs(
    ["--folder-id", "42", "--modified-since", "2026-11-23", "-o", "table"],
    { output: "table", modifiedSince: "2026-11-23" }
  );
  assert.equal(parsed.format, "table");
  assert.equal(parsed.modifiedSinceMs, cutoff);

  assert.throws(
    () =>
      parseFolderEntitiesCommandArgs(
        ["--modified-since=", "--modified-since=2026-11-23"],
        { output: "table", modifiedSince: "2026-11-23" }
      ),
    /Invalid --modified-since/
  );
  assert.throws(
    () =>
      parseFolderEntitiesCommandArgs(
        ["--modified-since", "2026-11-23", "--modified-since", "2026-11-24"],
        { output: "table", modifiedSince: "2026-11-24" }
      ),
    /Duplicate option "--modified-since"/
  );

  const api: FolderEntitiesApi = {
    entities: () =>
      Promise.resolve({
        data: {
          tag: [
            { tagId: "1", name: "Old", fingerprint: String(cutoff - 1000) },
            { tagId: "2", name: "New", fingerprint: String(cutoff + 1000) },
          ],
          trigger: [{ triggerId: "3", name: "Exact", fingerprint: String(cutoff) }],
          variable: [{ variableId: "4", name: "NoFP" }],
        },
      }),
    getFolder: () => Promise.reject(new Error("should not call getFolder")),
    listTags: () => Promise.reject(new Error("should not call listTags")),
    listTriggers: () => Promise.reject(new Error("should not call listTriggers")),
    listVariables: () => Promise.reject(new Error("should not call listVariables")),
  };

  const res = await fetchFolderEntities(
    api,
    "accounts/1/containers/2/workspaces/3/folders/42",
    "42",
    { modifiedSinceMs: cutoff }
  );
  assert.deepEqual(res.tag.map((t) => t.tagId), ["2"]);
  assert.deepEqual(res.trigger.map((t) => t.triggerId), ["3"]);
  assert.deepEqual(res.variable, []);

  // Also verify fallback path (403 -> folders.get -> paginated lists) applies modifiedSinceMs
  const fallbackApi: FolderEntitiesApi = {
    entities: () => Promise.reject(makeHttpError(403, "Not found or permission denied.")),
    getFolder: () => Promise.resolve({ data: { folderId: "42", name: "Team A" } }),
    listTags: () =>
      Promise.resolve({
        data: {
          tag: [
            { tagId: "1", name: "Old", parentFolderId: "42", fingerprint: String(cutoff - 1) },
            { tagId: "2", name: "Exact", parentFolderId: "42", fingerprint: String(cutoff) },
            { tagId: "3", name: "OtherFolder", parentFolderId: "99", fingerprint: String(cutoff + 10) },
          ],
        },
      }),
    listTriggers: () =>
      Promise.resolve({
        data: {
          trigger: [
            { triggerId: "10", name: "NewTr", parentFolderId: "42", fingerprint: String(cutoff + 5) },
          ],
        },
      }),
    listVariables: () =>
      Promise.resolve({
        data: {
          variable: [{ variableId: "20", name: "NoFP", parentFolderId: "42" }],
        },
      }),
  };

  const fallbackRes = await fetchFolderEntities(
    fallbackApi,
    "accounts/1/containers/2/workspaces/3/folders/42",
    "42",
    { modifiedSinceMs: cutoff }
  );
  assert.deepEqual(fallbackRes.tag.map((t) => t.tagId), ["2"]);
  assert.deepEqual(fallbackRes.trigger.map((t) => t.triggerId), ["10"]);
  assert.deepEqual(fallbackRes.variable, []);
});
