import assert from "node:assert/strict";
import {
  applyResourceFilters,
  compileListFilters,
  extractLongFlagValues,
  resolveAllowedFolderIds,
} from "./filter.ts";

Deno.test("extractLongFlagValues extracts repeated and equals-form values and preserves empty strings", () => {
  assert.equal(extractLongFlagValues(["-o", "json"], "folder-id", undefined), undefined);
  assert.deepEqual(
    extractLongFlagValues(["--folder-id", "123", "--folder-id=456"], "folder-id", ["123", "456"]),
    ["123", "456"]
  );
  assert.deepEqual(extractLongFlagValues(["--folder-id="], "folder-id", undefined), [""]);
  assert.deepEqual(extractLongFlagValues(["--folder-id", ""], "folder-id", undefined), [""]);
  assert.deepEqual(
    extractLongFlagValues(["--name", "GA4", "--", "--name", "ignored"], "name", ["GA4"]),
    ["GA4"]
  );
});

Deno.test("compileListFilters validates empty values and invalid regex patterns", () => {
  const empty = compileListFilters({});
  assert.equal(empty.hasFolderFilter, false);
  assert.equal(empty.namePatterns.length, 0);
  assert.equal(empty.types.size, 0);

  const compiled = compileListFilters({
    folderIds: [" 123 ", "456"],
    folderNames: ["^Team_"],
    names: ["GA4-Click"],
    types: ["HTML", "gaawe"],
  });
  assert.equal(compiled.hasFolderFilter, true);
  assert.deepEqual(Array.from(compiled.folderIds), ["123", "456"]);
  assert.deepEqual(Array.from(compiled.types), ["html", "gaawe"]);

  assert.throws(() => compileListFilters({ folderIds: [""] }), /Invalid --folder-id value/);
  assert.throws(() => compileListFilters({ folderIds: ["   "] }), /Invalid --folder-id value/);
  assert.throws(() => compileListFilters({ folderNames: [""] }), /Invalid --folder-name value/);
  assert.throws(() => compileListFilters({ names: [""] }), /Invalid --name value/);
  assert.throws(() => compileListFilters({ types: [""] }), /Invalid --type value/);
  assert.throws(
    () => compileListFilters({ names: ["[unclosed"] }),
    /Invalid --name regex pattern/
  );
  assert.throws(
    () => compileListFilters({ folderNames: ["(unclosed"] }),
    /Invalid --folder-name regex pattern/
  );
});

Deno.test("resolveAllowedFolderIds skips folder fetch when unnecessary and resolves regex matches", async () => {
  let fetchCalls = 0;
  const fetchFolders = () => {
    fetchCalls++;
    return Promise.resolve([
      { folderId: "10", name: "Team_TW" },
      { folderId: "20", name: "team_jp" },
      { folderId: "30", name: "Global" },
    ]);
  };

  // No folder filter -> null, zero fetches
  const noFilter = compileListFilters({ names: ["GA4"] });
  assert.equal(await resolveAllowedFolderIds(noFilter, fetchFolders), null);
  assert.equal(fetchCalls, 0);

  // Only --folder-id -> Set, zero fetches
  const idOnly = compileListFilters({ folderIds: ["10", "99"] });
  assert.deepEqual(
    Array.from((await resolveAllowedFolderIds(idOnly, fetchFolders))!),
    ["10", "99"]
  );
  assert.equal(fetchCalls, 0);

  // --folder-name regex (case-insensitive) + --folder-id union
  const combined = compileListFilters({ folderIds: ["30"], folderNames: ["^Team_"] });
  const resolved = await resolveAllowedFolderIds(combined, fetchFolders);
  assert.equal(fetchCalls, 1);
  assert.deepEqual(Array.from(resolved!).sort(), ["10", "20", "30"]);

  // --folder-name matching nothing -> empty Set
  const none = compileListFilters({ folderNames: ["^NoSuchFolder$"] });
  const emptyResolved = await resolveAllowedFolderIds(none, fetchFolders);
  assert.equal(emptyResolved!.size, 0);
});

Deno.test("applyResourceFilters filters by folder IDs, name regex, type, and combinations", () => {
  const resources = [
    { id: "1", name: "[TW] GA4-Click-CTA", type: "gaawe", parentFolderId: "10" },
    { id: "2", name: "[TW] FB-BaseCode", type: "html", parentFolderId: "10" },
    { id: "3", name: "[JP] GA4-PageView", type: "gaawe", parentFolderId: "20" },
    { id: "4", name: "Root Custom HTML", type: "html" },
  ];

  // Folder filter excludes items without parentFolderId
  const f1 = compileListFilters({ folderIds: ["10"] });
  assert.deepEqual(
    applyResourceFilters(resources, f1, new Set(["10"])).map((r) => r.id),
    ["1", "2"]
  );

  // Name regex (case-insensitive)
  const f2 = compileListFilters({ names: ["ga4-click"] });
  assert.deepEqual(
    applyResourceFilters(resources, f2, null).map((r) => r.id),
    ["1"]
  );

  // Multiple names (OR)
  const f3 = compileListFilters({ names: ["BaseCode", "PageView"] });
  assert.deepEqual(
    applyResourceFilters(resources, f3, null).map((r) => r.id),
    ["2", "3"]
  );

  // Exact type (case-insensitive)
  const f4 = compileListFilters({ types: ["HTML"] });
  assert.deepEqual(
    applyResourceFilters(resources, f4, null).map((r) => r.id),
    ["2", "4"]
  );

  // Combined AND across folder + name + type
  const f5 = compileListFilters({
    folderIds: ["10", "20"],
    names: ["GA4"],
    types: ["gaawe"],
  });
  assert.deepEqual(
    applyResourceFilters(resources, f5, new Set(["10", "20"])).map((r) => r.id),
    ["1", "3"]
  );

  // Empty allowedFolderIds set matches nothing
  assert.deepEqual(applyResourceFilters(resources, f1, new Set()), []);
});
