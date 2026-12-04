import assert from "node:assert/strict";
import { Command } from "@cliffy/command";
import {
  EXIT_CODE_ERROR,
  EXIT_CODE_NOT_FOUND,
  getExitCode,
  getExplicitHttpStatus,
  NotFoundError,
} from "./errors.ts";
import {
  fetchResourceForGet,
  findResourceByName,
  parseGetCommandArgs,
  type GetCommandSpec,
  type ResolvedGetTarget,
} from "./resource-lookup.ts";

const TAG_SPEC: GetCommandSpec = {
  idFlagName: "tag-id",
  idShortFlag: "t",
  resourceLabel: "Tag",
};

const TRIGGER_SPEC: GetCommandSpec = {
  idFlagName: "trigger-id",
  resourceLabel: "Trigger",
};

Deno.test("getExitCode returns 2 exclusively for NotFoundError and ignores arbitrary code: 404", () => {
  assert.equal(getExitCode(new NotFoundError('Tag not found: "Missing"')), EXIT_CODE_NOT_FOUND);

  // Non-HTTP errors with numeric code 404 or mismatched response.status must exit with 1
  const codeOnly404 = Object.assign(new Error("domain failure"), { code: 404 });
  const status500Code404 = Object.assign(new Error("server failure"), {
    code: 404,
    response: { status: 500 },
  });
  assert.equal(getExplicitHttpStatus(codeOnly404), undefined);
  assert.equal(getExplicitHttpStatus(status500Code404), 500);
  assert.equal(getExitCode(codeOnly404), EXIT_CODE_ERROR);
  assert.equal(getExitCode(status500Code404), EXIT_CODE_ERROR);

  assert.equal(getExitCode({ status: 403 }), EXIT_CODE_ERROR);
  assert.equal(getExitCode({ status: 500 }), EXIT_CODE_ERROR);
  assert.equal(getExitCode(new Error("Missing required options")), EXIT_CODE_ERROR);
  assert.equal(getExitCode("generic error"), EXIT_CODE_ERROR);
});

Deno.test("parseGetCommandArgs resolves mutually exclusive ID or name and validates edge cases", () => {
  // By ID
  assert.deepEqual(
    parseGetCommandArgs(["--tag-id", "123", "-o", "json"], { output: "json", id: "123" }, TAG_SPEC),
    { format: "json", by: "id", id: "123" }
  );
  assert.deepEqual(
    parseGetCommandArgs(["-t", " 456 "], { output: "table", id: " 456 " }, TAG_SPEC),
    { format: "table", by: "id", id: "456" }
  );

  // By exact name (preserves leading/trailing spaces and special characters)
  assert.deepEqual(
    parseGetCommandArgs(
      ["--name", " [XX]GA4-Click-Apply CTA "],
      { output: "table", name: " [XX]GA4-Click-Apply CTA " },
      TAG_SPEC
    ),
    { format: "table", by: "name", name: " [XX]GA4-Click-Apply CTA " }
  );

  // Value of -n looks like --tag-id=123 -> must NOT trigger mutual-exclusion error
  assert.deepEqual(
    parseGetCommandArgs(
      ["-n", "--tag-id=123", "-o", "json"],
      { output: "json", name: "--tag-id=123" },
      TAG_SPEC
    ),
    { format: "json", by: "name", name: "--tag-id=123" }
  );

  // Neither ID nor name
  assert.throws(
    () => parseGetCommandArgs([], { output: "table" }, TAG_SPEC),
    /Must specify either --tag-id or --name/
  );

  // Both ID and name
  assert.throws(
    () =>
      parseGetCommandArgs(
        ["--tag-id", "123", "--name", "My Tag"],
        { output: "table", id: "123", name: "My Tag" },
        TAG_SPEC
      ),
    /Cannot specify both --tag-id and --name/
  );
  assert.throws(
    () =>
      parseGetCommandArgs(
        ["-t", "123", "-n", "My Tag"],
        { output: "table", id: "123", name: "My Tag" },
        TAG_SPEC
      ),
    /Cannot specify both --tag-id and --name/
  );

  // Explicit empty values
  assert.throws(
    () => parseGetCommandArgs(["--name="], { output: "table" }, TAG_SPEC),
    /Invalid --name value/
  );
  assert.throws(
    () => parseGetCommandArgs(["--name", "   "], { output: "table", name: "   " }, TAG_SPEC),
    /Invalid --name value/
  );
  assert.throws(
    () => parseGetCommandArgs(["--tag-id="], { output: "table" }, TAG_SPEC),
    /Invalid --tag-id value/
  );

  // Duplicate options
  assert.throws(
    () =>
      parseGetCommandArgs(
        ["--name", "A", "-n", "B"],
        { output: "table", name: "B" },
        TAG_SPEC
      ),
    /Duplicate option "--name"/
  );
  assert.throws(
    () =>
      parseGetCommandArgs(
        ["--trigger-id", "1", "--trigger-id", "2"],
        { output: "table", id: "2" },
        TRIGGER_SPEC
      ),
    /Duplicate option "--trigger-id"/
  );
  assert.throws(
    () =>
      parseGetCommandArgs(
        ["-qo=", "--output=json", "--name", "A"],
        { output: "json", name: "A" },
        TAG_SPEC
      ),
    /Invalid --output value/
  );
});

Deno.test("findResourceByName returns exact match, throws NotFoundError on miss, and guards duplicates", () => {
  const tags = [
    { tagId: "1", name: "[XX]GA4-Click-Apply CTA" },
    { tagId: "2", name: "[xx]ga4-click-apply cta" },
  ];

  // Exact match (case-sensitive)
  assert.equal(findResourceByName(tags, "[XX]GA4-Click-Apply CTA", TAG_SPEC).tagId, "1");
  assert.equal(findResourceByName(tags, "[xx]ga4-click-apply cta", TAG_SPEC).tagId, "2");

  // Not found -> NotFoundError with exitCode 2
  assert.throws(
    () => findResourceByName(tags, "GA4-Click-Apply CTA", TAG_SPEC),
    (err: unknown) => {
      assert.ok(err instanceof NotFoundError);
      assert.equal(getExitCode(err), EXIT_CODE_NOT_FOUND);
      assert.ok(err.message.includes("Tag not found"));
      return true;
    }
  );

  // Duplicate names -> generic Error (exit code 1)
  const dupes = [
    { tagId: "1", name: "Same" },
    { tagId: "2", name: "Same" },
  ];
  assert.throws(
    () => findResourceByName(dupes, "Same", TAG_SPEC),
    (err: unknown) => {
      assert.ok(!(err instanceof NotFoundError));
      assert.equal(getExitCode(err), EXIT_CODE_ERROR);
      assert.ok(err instanceof Error && err.message.includes("Multiple tags matched"));
      return true;
    }
  );
});

Deno.test("Cliffy integration: tags get validates --tag-id / --name / -o through Command.parse", async () => {
  async function runThroughCliffy(args: string[]): Promise<ResolvedGetTarget> {
    let target: ResolvedGetTarget | undefined;
    const cmd = new Command()
      .name("get")
      .noExit()
      .option("-q, --quiet", "Quiet")
      .option("-v, --verbose", "Verbose")
      .option("-a, --account-id <id:string>", "Account ID")
      .option("-c, --container-id <id:string>", "Container ID")
      .option("-w, --workspace-id <id:string>", "Workspace ID")
      .option("-t, --tag-id <id:string>", "Tag ID")
      .option("-n, --name <name:string>", "Tag name")
      .option("-o, --output <format:string>", "Output format", { default: "table" })
      .action(function (options) {
        target = parseGetCommandArgs(
          this.getRawArgs(),
          { output: options.output, id: options.tagId, name: options.name },
          TAG_SPEC
        );
      });
    await cmd.parse(args);
    return target!;
  }

  assert.deepEqual(await runThroughCliffy(["--name", "GA4 Measurement ID", "-o", "json"]), {
    format: "json",
    by: "name",
    name: "GA4 Measurement ID",
  });
  await assert.rejects(runThroughCliffy([]), /Must specify either --tag-id or --name/);
  await assert.rejects(
    runThroughCliffy(["-t", "1", "-n", "X"]),
    /Cannot specify both --tag-id and --name/
  );
  await assert.rejects(runThroughCliffy(["--name="]), /Invalid --name value/);
  await assert.rejects(runThroughCliffy(["-o=", "--name", "X"]), /Invalid --output value/);
});

Deno.test("fetchResourceForGet handles ID HTTP 404 vs non-HTTP code: 404, multi-page lookup, duplicates, and page failures", async () => {
  // By ID: explicit HTTP 404 -> NotFoundError (exit 2)
  await assert.rejects(
    fetchResourceForGet({ format: "json", by: "id", id: "999" }, TAG_SPEC, {
      getById: () =>
        Promise.reject(
          Object.assign(new Error("Not found"), { response: { status: 404 } })
        ),
      listPage: () => Promise.reject(new Error("should not call listPage")),
    }),
    (err: unknown) => err instanceof NotFoundError && getExitCode(err) === EXIT_CODE_NOT_FOUND
  );

  // By ID: numeric code: 404 without HTTP status -> NOT NotFoundError (exit 1)
  await assert.rejects(
    fetchResourceForGet({ format: "json", by: "id", id: "999" }, TAG_SPEC, {
      getById: () =>
        Promise.reject(Object.assign(new Error("domain failure"), { code: 404 })),
      listPage: () => Promise.reject(new Error("should not call listPage")),
    }),
    (err: unknown) => !(err instanceof NotFoundError) && getExitCode(err) === EXIT_CODE_ERROR
  );

  // By ID: response.status: 500 + code: 404 -> exit 1
  await assert.rejects(
    fetchResourceForGet({ format: "json", by: "id", id: "999" }, TAG_SPEC, {
      getById: () =>
        Promise.reject(
          Object.assign(new Error("server error"), { code: 404, response: { status: 500 } })
        ),
      listPage: () => Promise.reject(new Error("should not call listPage")),
    }),
    (err: unknown) => !(err instanceof NotFoundError) && getExitCode(err) === EXIT_CODE_ERROR
  );

  // By name: hits on page 2
  const page2Hit = await fetchResourceForGet(
    { format: "json", by: "name", name: "Target Tag" },
    TAG_SPEC,
    {
      getById: () => Promise.reject(new Error("should not call getById")),
      listPage: (token) =>
        Promise.resolve(
          !token
            ? { items: [{ tagId: "1", name: "Other" }], nextPageToken: "p2" }
            : { items: [{ tagId: "2", name: "Target Tag" }] }
        ),
    }
  );
  assert.equal((page2Hit as { tagId: string }).tagId, "2");

  // By name: cross-page duplicate name -> exit 1
  await assert.rejects(
    fetchResourceForGet({ format: "json", by: "name", name: "Dup" }, TAG_SPEC, {
      getById: () => Promise.reject(new Error("should not call getById")),
      listPage: (token) =>
        Promise.resolve(
          !token
            ? { items: [{ tagId: "1", name: "Dup" }], nextPageToken: "p2" }
            : { items: [{ tagId: "2", name: "Dup" }] }
        ),
    }),
    (err: unknown) => !(err instanceof NotFoundError) && getExitCode(err) === EXIT_CODE_ERROR
  );

  // By name: all pages complete with miss -> NotFoundError (exit 2)
  await assert.rejects(
    fetchResourceForGet({ format: "json", by: "name", name: "Ghost" }, TAG_SPEC, {
      getById: () => Promise.reject(new Error("should not call getById")),
      listPage: (token) =>
        Promise.resolve(
          !token
            ? { items: [{ tagId: "1", name: "A" }], nextPageToken: "p2" }
            : { items: [{ tagId: "2", name: "B" }] }
        ),
    }),
    (err: unknown) => err instanceof NotFoundError && getExitCode(err) === EXIT_CODE_NOT_FOUND
  );

  // By name: HTTP 404 on page 2 -> exit 1 (workspace/pagination error, NOT resource NotFound)
  await assert.rejects(
    fetchResourceForGet({ format: "json", by: "name", name: "Ghost" }, TAG_SPEC, {
      getById: () => Promise.reject(new Error("should not call getById")),
      listPage: (token) =>
        !token
          ? Promise.resolve({ items: [{ tagId: "1", name: "A" }], nextPageToken: "p2" })
          : Promise.reject(Object.assign(new Error("Workspace gone"), { response: { status: 404 } })),
    }),
    (err: unknown) => !(err instanceof NotFoundError) && getExitCode(err) === EXIT_CODE_ERROR
  );
});
