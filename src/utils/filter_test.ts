import assert from "node:assert/strict";
import { Command } from "@cliffy/command";
import {
  applyResourceFilters,
  compileListFilters,
  fetchFilteredResources,
  parseListCommandArgs,
  resolveAllowedFolderIds,
  type ResolvedListCommandArgs,
} from "./filter.ts";

Deno.test("parseListCommandArgs parses options in a single pass without re-interpreting consumed flag values", () => {
  // Value of --folder-name looks like `--folder-id=20` -> MUST NOT be parsed as --folder-id!
  const res1 = parseListCommandArgs(
    ["--folder-name", "--folder-id=20", "-o", "json"],
    { output: "json", folderName: ["--folder-id=20"] }
  );
  assert.equal(res1.format, "json");
  assert.equal(res1.filters.folderIds.size, 0);
  assert.equal(res1.filters.folderNamePatterns.length, 1);
  assert.equal(res1.filters.folderNamePatterns[0].source, "--folder-id=20");

  // Value of --name looks like `--output=compact` -> MUST NOT override `-o json`!
  const res2 = parseListCommandArgs(
    ["-o", "json", "--name", "--output=compact"],
    { output: "json", name: ["--output=compact"] }
  );
  assert.equal(res2.format, "json");
  assert.equal(res2.filters.namePatterns.length, 1);
  assert.equal(res2.filters.namePatterns[0].source, "--output=compact");

  // Value of -a looks like `--type=html` -> MUST NOT be parsed as --type!
  const res3 = parseListCommandArgs(
    ["-a", "--type=html", "-o", "table"],
    { output: "table" }
  );
  assert.equal(res3.filters.types.size, 0);

  // Stop scanning after `--`
  const res4 = parseListCommandArgs(
    ["--name", "GA4", "--", "--output=compact", "--folder-id=99"],
    { output: "table", name: ["GA4"] }
  );
  assert.equal(res4.format, "table");
  assert.equal(res4.filters.folderIds.size, 0);
});

Deno.test("parseListCommandArgs rejects empty and duplicate output options across long, short, and combined flags", () => {
  assert.throws(
    () => parseListCommandArgs(["-qo=", "--output=json"], { output: "json" }),
    /Invalid --output value/
  );
  assert.throws(
    () => parseListCommandArgs(["--output=json", "-qo="], { output: "json" }),
    /Invalid --output value/
  );
  assert.throws(
    () => parseListCommandArgs(["-o", "json", "--output", "table"], { output: "table" }),
    /Duplicate option "--output"/
  );
  assert.throws(
    () => parseListCommandArgs(["-qo", "json", "-o", "compact"], { output: "compact" }),
    /Duplicate option "--output"/
  );
  assert.throws(
    () => parseListCommandArgs(["-qo", ""], { output: "table" }),
    /Invalid --output value/
  );
  assert.throws(
    () => parseListCommandArgs(["-o", "jsno"], { output: "jsno" }),
    /Invalid --output value/
  );

  // Valid combined short flag `-qo json`
  const valid = parseListCommandArgs(["-qo", "json"], { output: "json" });
  assert.equal(valid.format, "json");
});

Deno.test("compileListFilters preserves leading/trailing whitespace in regex patterns while rejecting whitespace-only input", () => {
  const filters = compileListFilters({
    names: ["^Foo "],
    folderNames: [" Team_$"],
  });

  assert.equal(filters.namePatterns[0].test("Foo bar"), true);
  assert.equal(filters.namePatterns[0].test("Foobar"), false);
  assert.equal(filters.folderNamePatterns[0].test("My Team_"), true);
  assert.equal(filters.folderNamePatterns[0].test("Team_"), false);

  assert.throws(() => compileListFilters({ folderIds: [""] }), /Invalid --folder-id value/);
  assert.throws(() => compileListFilters({ folderIds: ["   "] }), /Invalid --folder-id value/);
  assert.throws(() => compileListFilters({ folderNames: ["   "] }), /Invalid --folder-name value/);
  assert.throws(() => compileListFilters({ names: ["  \t "] }), /Invalid --name value/);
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

Deno.test("applyResourceFilters and fetchFilteredResources handle union/intersection and short-circuit on empty folder match", async () => {
  const folders = [
    { folderId: "10", name: "Team_TW" },
    { folderId: "20", name: "Team_JP" },
  ];
  const resources = [
    { id: "1", name: "[TW] GA4-Click-CTA", type: "gaawe", parentFolderId: "10" },
    { id: "2", name: "[TW] FB-BaseCode", type: "html", parentFolderId: "10" },
    { id: "3", name: "[JP] GA4-PageView", type: "gaawe", parentFolderId: "20" },
    { id: "4", name: "Root Custom HTML", type: "html" },
  ];

  // Short-circuit: folder-name matches nothing -> resource fetcher MUST NOT be called
  let resourceCalls = 0;
  const noMatchFilters = compileListFilters({ folderNames: ["^NoSuchFolder$"] });
  const emptyResult = await fetchFilteredResources(
    noMatchFilters,
    () => Promise.resolve(folders),
    () => {
      resourceCalls++;
      return Promise.resolve(resources);
    }
  );
  assert.deepEqual(emptyResult, []);
  assert.equal(resourceCalls, 0);

  // Folder-name misses, but explicit --folder-id is provided -> still fetches and keeps explicit ID
  const unionFilters = compileListFilters({
    folderIds: ["20"],
    folderNames: ["^NoSuchFolder$"],
    names: ["GA4"],
    types: ["gaawe"],
  });
  const unionResult = await fetchFilteredResources(
    unionFilters,
    () => Promise.resolve(folders),
    () => {
      resourceCalls++;
      return Promise.resolve(resources);
    }
  );
  assert.equal(resourceCalls, 1);
  assert.deepEqual(unionResult.map((r) => r.id), ["3"]);

  // Direct applyResourceFilters checks
  const f1 = compileListFilters({ folderIds: ["10"] });
  assert.deepEqual(
    applyResourceFilters(resources, f1, new Set(["10"])).map((r) => r.id),
    ["1", "2"]
  );
  const f2 = compileListFilters({ names: ["BaseCode", "PageView"] });
  assert.deepEqual(
    applyResourceFilters(resources, f2, null).map((r) => r.id),
    ["2", "3"]
  );
  const f3 = compileListFilters({ types: ["HTML"] });
  assert.deepEqual(
    applyResourceFilters(resources, f3, null).map((r) => r.id),
    ["2", "4"]
  );
});

Deno.test("Cliffy integration: parseListCommandArgs stays aligned with Cliffy flag spellings (--o=, ---folder-name, -qo=)", async () => {
  async function runThroughCliffy(args: string[]): Promise<ResolvedListCommandArgs> {
    let resolved: ResolvedListCommandArgs | undefined;
    const cmd = new Command()
      .name("list")
      .noExit()
      .option("-q, --quiet", "Quiet")
      .option("-v, --verbose", "Verbose")
      .option("-a, --account-id <id:string>", "Account ID")
      .option("-c, --container-id <id:string>", "Container ID")
      .option("-w, --workspace-id <id:string>", "Workspace ID")
      .option("--folder-id <id:string>", "Folder ID", { collect: true })
      .option("--folder-name <pattern:string>", "Folder name", { collect: true })
      .option("--name <pattern:string>", "Name", { collect: true })
      .option("--type <type:string>", "Type", { collect: true })
      .option("-o, --output <format:string>", "Output format", { default: "table" })
      .action(function (options) {
        resolved = parseListCommandArgs(this.getRawArgs(), options);
      });
    await cmd.parse(args);
    return resolved!;
  }

  // `--o= --output=json` must fail with Invalid --output value
  await assert.rejects(
    runThroughCliffy(["--o=", "--output=json"]),
    /Invalid --output value/
  );

  // `-qo= --output=json` must fail with Invalid --output value
  await assert.rejects(
    runThroughCliffy(["-qo=", "--output=json"]),
    /Invalid --output value/
  );

  // `-aqo= --output=json` (Cliffy expands to `-a -q -o=`) must fail with Invalid --output value
  await assert.rejects(
    runThroughCliffy(["-aqo=", "--output=json"]),
    /Invalid --output value/
  );

  // `-ao=json` (Cliffy expands to `-a -o=json`, so `-a` consumes `-o=json` and output stays default table)
  const aoJson = await runThroughCliffy(["-ao=json"]);
  assert.equal(aoJson.format, "table");

  // `--name -aqo=` must consume `-aqo=` as the regex pattern without expanding it
  const nameWithShortCluster = await runThroughCliffy(["--name", "-aqo=", "-o", "json"]);
  assert.equal(nameWithShortCluster.format, "json");
  assert.equal(nameWithShortCluster.filters.namePatterns[0].source, "-aqo=");

  // `---folder-name '--folder-id=20' -o json` must treat `--folder-id=20` as folder-name value, NOT folder-id
  const tripleDash = await runThroughCliffy(["---folder-name", "--folder-id=20", "-o", "json"]);
  assert.equal(tripleDash.format, "json");
  assert.equal(tripleDash.filters.folderIds.size, 0);
  assert.equal(tripleDash.filters.folderNamePatterns.length, 1);
  assert.equal(tripleDash.filters.folderNamePatterns[0].source, "--folder-id=20");

  // `-o json --name '--output=compact'` must keep json format
  const outputInName = await runThroughCliffy(["-o", "json", "--name", "--output=compact"]);
  assert.equal(outputInName.format, "json");
  assert.equal(outputInName.filters.namePatterns[0].source, "--output=compact");

  // `--name '^Foo '` preserves trailing space through Cliffy
  const trailingSpace = await runThroughCliffy(["--name", "^Foo "]);
  assert.equal(trailingSpace.filters.namePatterns[0].test("Foo bar"), true);
  assert.equal(trailingSpace.filters.namePatterns[0].test("Foobar"), false);
});

Deno.test("parseListCommandArgs and applyResourceFilters support --modified-since validation and filtering", () => {
  const cutoff = new Date(2026, 10, 23, 0, 0, 0, 0).getTime();
  const resolved = parseListCommandArgs(
    ["--modified-since", "2026-11-23", "-o", "table"],
    { output: "table", modifiedSince: "2026-11-23" }
  );
  assert.equal(resolved.filters.modifiedSinceMs, cutoff);

  const items = [
    { id: "old", name: "Old", fingerprint: String(cutoff - 5000) },
    { id: "exact", name: "Exact", fingerprint: String(cutoff) },
    { id: "new", name: "New", fingerprint: String(cutoff + 5000) },
    { id: "missing", name: "Missing" },
  ];
  assert.deepEqual(
    applyResourceFilters(items, resolved.filters, null).map((i) => i.id),
    ["exact", "new"]
  );

  assert.throws(
    () =>
      parseListCommandArgs(
        ["--modified-since=", "--modified-since=2026-11-23"],
        { output: "table", modifiedSince: "2026-11-23" }
      ),
    /Invalid --modified-since/
  );
  assert.throws(
    () =>
      parseListCommandArgs(
        ["--modified-since", "2026-11-23", "--modified-since", "2026-11-24"],
        { output: "table", modifiedSince: "2026-11-24" }
      ),
    /Duplicate option "--modified-since"/
  );
  assert.throws(
    () =>
      parseListCommandArgs(
        ["--modified-since", "2026-02-30"],
        { output: "table", modifiedSince: "2026-02-30" }
      ),
    /Invalid --modified-since/
  );
});
