import assert from "node:assert/strict";
import {
  buildSnapshot,
  diffSnapshots,
  extractTriggerReferences,
  extractVariableReferences,
  flattenDiffRows,
  parseDiffCommandArgs,
  parseExportCommandArgs,
  parseSnapshotJson,
  SNAPSHOT_SCHEMA_VERSION,
} from "./snapshot.ts";

Deno.test("extractVariableReferences finds nested {{Variable}} tokens and ignores notes", () => {
  const refs = extractVariableReferences({
    name: "Tag",
    notes: "Docs mention {{Ignored Note Var}}",
    parameter: [
      { key: "html", value: "<script>send({{Click URL}}, {{ Page Path }})</script>" },
      { key: "nested", list: [{ value: "{{GA4 ID}}" }, { value: "{{  }}" }] },
    ],
  });

  assert.deepEqual(Array.from(refs).sort(), ["Click URL", "GA4 ID", "Page Path"]);
});

Deno.test("extractTriggerReferences and buildSnapshot capture parameter triggerReference and variable enabling/disabling triggers", () => {
  const paramRefs = extractTriggerReferences({
    parameter: [
      { type: "triggerReference", value: "2147479553" },
      { type: "list", list: [{ type: "trigger_reference", value: "200" }] },
    ],
  });
  assert.deepEqual(Array.from(paramRefs).sort(), ["200", "2147479553"]);

  const snap = buildSnapshot({
    source: { accountId: "1", containerId: "2", workspaceId: "3" },
    scope: { folderIds: ["10"], folderNames: [], allowedFolderIds: new Set(["10"]) },
    folders: [{ folderId: "10", name: "Team_TW" }],
    tags: [
      {
        tagId: "1",
        name: "TagWithTriggerParam",
        type: "html",
        parentFolderId: "10",
        parameter: [{ type: "triggerReference", value: "2147479553" }],
      },
    ],
    triggers: [
      { triggerId: "200", name: "CrossFolderEnabling", type: "click", parentFolderId: "20" },
      { triggerId: "201", name: "CrossFolderDisabling", type: "click", parentFolderId: "20" },
    ],
    variables: [
      {
        variableId: "300",
        name: "MobileVar",
        type: "c",
        parentFolderId: "10",
        enablingTriggerId: ["200"],
        disablingTriggerId: ["201"],
      },
    ],
    builtInVariables: [],
    exportedAtMs: 1000,
  });

  assert.deepEqual(snap.referencedTriggers, [
    { triggerId: "200", name: "CrossFolderEnabling", type: "click", parentFolderId: "20" },
    { triggerId: "201", name: "CrossFolderDisabling", type: "click", parentFolderId: "20" },
    { triggerId: "2147479553", name: "All Pages", builtIn: true },
  ]);
});

Deno.test("buildSnapshot produces deterministic sorted output with referenced triggers and built-in variables", () => {
  const snapshot = buildSnapshot({
    source: { accountId: "1", containerId: "2", workspaceId: "3" },
    scope: {
      folderIds: ["20", "10"],
      folderNames: ["^Team_"],
      allowedFolderIds: new Set(["10"]),
    },
    folders: [
      { folderId: "20", name: "Other" },
      { folderId: "10", name: "Team_TW" },
    ],
    tags: [
      {
        tagId: "2",
        name: "B Tag",
        type: "html",
        parentFolderId: "10",
        firingTriggerId: ["2147479553", "100", "200"],
        parameter: [{ key: "html", value: "{{Click URL}} {{Custom Var}}" }],
      },
      {
        tagId: "1",
        name: "A Tag",
        type: "gaawe",
        parentFolderId: "10",
        firingTriggerId: ["100"],
      },
      {
        tagId: "3",
        name: "Out of Scope Tag",
        type: "html",
        parentFolderId: "20",
      },
    ],
    triggers: [
      { triggerId: "100", name: "In-Folder Click", type: "click", parentFolderId: "10" },
      { triggerId: "200", name: "Shared Scroll", type: "scrollDepth", parentFolderId: "20" },
    ],
    variables: [
      { variableId: "300", name: "Custom Var", type: "c", parentFolderId: "10" },
      { variableId: "301", name: "Other Var", type: "c", parentFolderId: "20" },
    ],
    builtInVariables: [
      { name: "Click URL", type: "clickUrl" },
      { name: "Page Path", type: "pagePath" },
    ],
    exportedAtMs: Date.UTC(2026, 11, 4, 0, 0, 0),
  });

  assert.equal(snapshot.schemaVersion, SNAPSHOT_SCHEMA_VERSION);
  assert.deepEqual(snapshot.scope.folderIds, ["10", "20"]);
  assert.deepEqual(snapshot.scope.resolvedFolders, [{ folderId: "10", name: "Team_TW" }]);
  assert.deepEqual(snapshot.tags.map((t) => t.tagId), ["1", "2"]);
  assert.deepEqual(snapshot.triggers.map((t) => t.triggerId), ["100"]);
  assert.deepEqual(snapshot.variables.map((v) => v.variableId), ["300"]);

  // Trigger 100 is in-scope so excluded from referencedTriggers; 200 (cross-folder) and 2147479553 (All Pages) included
  assert.deepEqual(snapshot.referencedTriggers, [
    { triggerId: "200", name: "Shared Scroll", type: "scrollDepth", parentFolderId: "20" },
    { triggerId: "2147479553", name: "All Pages", builtIn: true },
  ]);

  // Only Click URL is both referenced and a built-in variable (Page Path unreferenced; Custom Var is user-defined)
  assert.deepEqual(snapshot.referencedBuiltInVariables, ["Click URL"]);
});

Deno.test("parseSnapshotJson strips UTF-8 BOM and rejects malformed snapshots", () => {
  const valid = JSON.stringify({
    schemaVersion: 1,
    exportedAt: "2026-12-04T00:00:00.000Z",
    source: { accountId: "1", containerId: "2", workspaceId: "3" },
    scope: { folderIds: [], folderNames: [], resolvedFolders: [] },
    tags: [],
    triggers: [],
    variables: [],
    referencedTriggers: [],
    referencedBuiltInVariables: [],
  });

  assert.equal(parseSnapshotJson("\uFEFF" + valid, "snap.json").schemaVersion, 1);
  assert.throws(() => parseSnapshotJson("not json", "bad.json"), /Invalid JSON in snapshot/);
  assert.throws(() => parseSnapshotJson("[]", "arr.json"), /expected a JSON object/);
  assert.throws(
    () =>
      parseSnapshotJson('{"schemaVersion":99,"tags":[],"triggers":[],"variables":[]}', "v99.json"),
    /Unsupported snapshot schemaVersion/,
  );
  assert.throws(
    () => parseSnapshotJson('{"schemaVersion":1,"tags":[]}', "missing.json"),
    /missing\.json.*"triggers" must be an array/,
  );
});

Deno.test("diffSnapshots ignores volatile metadata by default and detects added, removed, and modified items", () => {
  const before = buildSnapshot({
    source: { accountId: "1", containerId: "2", workspaceId: "10" },
    scope: { folderIds: [], folderNames: [], allowedFolderIds: null },
    folders: [],
    tags: [
      {
        tagId: "1",
        name: "Unchanged",
        type: "html",
        fingerprint: "1000",
        workspaceId: "10",
        parameter: [{ key: "html", value: "<p>hi</p>" }],
      },
      {
        tagId: "2",
        name: "Will Modify",
        type: "html",
        fingerprint: "1000",
        parameter: [{ key: "html", value: "v1" }],
      },
      { tagId: "3", name: "Will Remove", type: "html", fingerprint: "1000" },
    ],
    triggers: [],
    variables: [],
    builtInVariables: [{ name: "Click URL", type: "clickUrl" }],
    exportedAtMs: 1000,
  });

  const after = buildSnapshot({
    source: { accountId: "1", containerId: "2", workspaceId: "11" },
    scope: { folderIds: [], folderNames: [], allowedFolderIds: null },
    folders: [],
    tags: [
      {
        tagId: "1",
        name: "Unchanged",
        type: "html",
        fingerprint: "2000", // only volatile metadata changed
        workspaceId: "11",
        parameter: [{ value: "<p>hi</p>", key: "html" }], // different key order, same value
      },
      {
        tagId: "2",
        name: "Renamed & Modified",
        type: "html",
        fingerprint: "2000",
        parameter: [{ key: "html", value: "v2 {{Click URL}}" }],
      },
      { tagId: "4", name: "Added Tag", type: "gaawe", fingerprint: "2000" },
    ],
    triggers: [],
    variables: [],
    builtInVariables: [{ name: "Click URL", type: "clickUrl" }],
    exportedAtMs: 2000,
  });

  const diff = diffSnapshots(before, after);
  assert.deepEqual(diff.summary, { added: 1, removed: 1, modified: 1, unchanged: 1 });
  assert.deepEqual(diff.tags.added.map((t) => t.id), ["4"]);
  assert.deepEqual(diff.tags.removed.map((t) => t.id), ["3"]);
  assert.equal(diff.tags.modified.length, 1);
  assert.deepEqual(
    diff.tags.modified[0].changes.map((c) => c.field),
    ["name", "parameter"],
  );
  assert.deepEqual(diff.referencedBuiltInVariables, { added: ["Click URL"], removed: [] });

  const rows = flattenDiffRows(diff);
  assert.deepEqual(
    rows.map((r) => `${r.status}:${r.entity}:${r.id || r.name}`),
    ["+:tag:4", "-:tag:3", "~:tag:2", "+:built-in-variable:Click URL"],
  );

  // With --include-metadata, tag 1 also reports fingerprint & workspaceId changes
  const diffWithMeta = diffSnapshots(before, after, { includeMetadata: true });
  assert.equal(diffWithMeta.summary.modified, 2);
  assert.equal(diffWithMeta.summary.unchanged, 0);
});

Deno.test("parseExportCommandArgs and parseDiffCommandArgs validate flags strictly", () => {
  const exp = parseExportCommandArgs(
    ["--folder-id", "123", "--folder-id", "456", "-o", "out.json"],
    { output: "out.json", folderId: ["123", "456"] },
  );
  assert.equal(exp.outputFile, "out.json");
  assert.deepEqual(exp.folderIds, ["123", "456"]);

  assert.throws(
    () => parseExportCommandArgs(["-o="], {}),
    /Invalid --output value/,
  );
  assert.throws(
    () => parseExportCommandArgs(["-o", "a.json", "--output", "b.json"], { output: "b.json" }),
    /Duplicate option "--output"/,
  );
  assert.throws(
    () => parseExportCommandArgs(["--folder-id="], {}),
    /Invalid --folder-id value/,
  );

  assert.deepEqual(
    parseDiffCommandArgs(["-o", "json"], { output: "json", includeMetadata: true }),
    {
      format: "json",
      includeMetadata: true,
    },
  );
  assert.throws(() => parseDiffCommandArgs(["-o="], { output: "table" }), /Invalid --output value/);
  assert.throws(
    () => parseDiffCommandArgs(["-o", "json", "--output", "table"], { output: "table" }),
    /Duplicate option "--output"/,
  );
});

Deno.test("parseSnapshotJson rejects duplicate IDs, missing IDs, and malformed referencedBuiltInVariables", () => {
  const base = {
    schemaVersion: 1,
    exportedAt: "2026-12-04T00:00:00.000Z",
    source: { accountId: "1", containerId: "2", workspaceId: "3" },
    scope: { folderIds: [], folderNames: [], resolvedFolders: [] },
    tags: [],
    triggers: [],
    variables: [],
    referencedTriggers: [],
    referencedBuiltInVariables: [],
  };

  // Duplicate tagId
  assert.throws(
    () =>
      parseSnapshotJson(
        JSON.stringify({ ...base, tags: [{ tagId: "1", name: "A" }, { tagId: "1", name: "B" }] }),
        "dup.json",
      ),
    /dup\.json.*duplicate tagId "1".*tags\[1\]/,
  );

  // Missing/empty tagId
  assert.throws(
    () => parseSnapshotJson(JSON.stringify({ ...base, tags: [{ name: "No ID" }] }), "noid.json"),
    /noid\.json.*tags\[0\]\.tagId/,
  );

  // referencedBuiltInVariables passed as string instead of string[]
  assert.throws(
    () =>
      parseSnapshotJson(
        JSON.stringify({ ...base, referencedBuiltInVariables: "Click URL" }),
        "biv.json",
      ),
    /biv\.json.*referencedBuiltInVariables.*array of strings/,
  );

  // Missing referencedTriggers or referencedBuiltInVariables must be rejected
  const { referencedTriggers: _rt, ...withoutRefTriggers } = base;
  assert.throws(
    () => parseSnapshotJson(JSON.stringify(withoutRefTriggers), "no-rt.json"),
    /no-rt\.json.*"referencedTriggers" must be an array/,
  );
  const { referencedBuiltInVariables: _rb, ...withoutRefBiv } = base;
  assert.throws(
    () => parseSnapshotJson(JSON.stringify(withoutRefBiv), "no-rb.json"),
    /no-rb\.json.*"referencedBuiltInVariables" must be an array/,
  );

  // Non-string name or type on resources must be rejected with field and index
  assert.throws(
    () =>
      parseSnapshotJson(
        JSON.stringify({ ...base, tags: [{ tagId: "1", name: 123 }] }),
        "bad-name.json",
      ),
    /bad-name\.json.*"tags\[0\]\.name" must be a string/,
  );
  assert.throws(
    () =>
      parseSnapshotJson(
        JSON.stringify({ ...base, triggers: [{ triggerId: "1", name: "T", type: { bad: true } }] }),
        "bad-type.json",
      ),
    /bad-type\.json.*"triggers\[0\]\.type" must be a string/,
  );
});

Deno.test("diffSnapshots detects referencedTriggers changes and includes them in summary and rows", () => {
  const makeSnap = (refTriggerName: string) =>
    buildSnapshot({
      source: { accountId: "1", containerId: "2", workspaceId: "3" },
      scope: { folderIds: ["10"], folderNames: [], allowedFolderIds: new Set(["10"]) },
      folders: [{ folderId: "10", name: "Team_TW" }],
      tags: [
        { tagId: "1", name: "Tag 1", type: "html", parentFolderId: "10", firingTriggerId: ["200"] },
      ],
      triggers: [{ triggerId: "200", name: refTriggerName, type: "click", parentFolderId: "20" }],
      variables: [],
      builtInVariables: [],
      exportedAtMs: 1000,
    });

  const before = makeSnap("Old Shared Trigger");
  const after = makeSnap("Renamed Shared Trigger");

  const diff = diffSnapshots(before, after);
  assert.equal(diff.summary.modified, 1);
  assert.equal(diff.referencedTriggers.modified.length, 1);
  assert.equal(diff.referencedTriggers.modified[0].id, "200");
  assert.deepEqual(
    diff.referencedTriggers.modified[0].changes.map((c) => c.field),
    ["name"],
  );

  const rows = flattenDiffRows(diff);
  assert.deepEqual(rows, [
    {
      status: "~",
      entity: "referenced-trigger",
      id: "200",
      name: "Renamed Shared Trigger",
      changes: "name",
    },
  ]);
});
