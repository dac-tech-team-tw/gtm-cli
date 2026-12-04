import assert from "node:assert/strict";
import { Command } from "@cliffy/command";
import {
  assertWritableCommand,
  type CommandTreeNode,
  createReadOnlyFetch,
  isMutatingCommandPath,
  isReadOnlyHttpRequestAllowed,
  MUTATING_SUBCOMMANDS,
  needsReadOnlyEnforcement,
  parseReadOnlyConfigValue,
  parseReadOnlyEnv,
  ReadOnlyError,
  resolveCommandPathFromArgs,
  resolveReadOnlyState,
} from "./read-only.ts";

Deno.test("parseReadOnlyEnv and parseReadOnlyConfigValue fail closed on empty/invalid values", () => {
  assert.equal(parseReadOnlyEnv(undefined), undefined);
  assert.equal(parseReadOnlyEnv("1"), true);
  assert.equal(parseReadOnlyEnv("TRUE"), true);
  assert.equal(parseReadOnlyEnv("0"), false);
  assert.equal(parseReadOnlyEnv("false"), false);
  assert.throws(() => parseReadOnlyEnv(""), /Invalid GTM_READ_ONLY value/);
  assert.throws(() => parseReadOnlyEnv("   "), /Invalid GTM_READ_ONLY value/);
  assert.throws(() => parseReadOnlyEnv("yes"), /Invalid GTM_READ_ONLY value/);
  assert.throws(() => parseReadOnlyEnv("2"), /Invalid GTM_READ_ONLY value/);

  assert.equal(parseReadOnlyConfigValue("true"), true);
  assert.equal(parseReadOnlyConfigValue("FALSE"), false);
  assert.throws(() => parseReadOnlyConfigValue("1"), /readOnly must be true or false/);
  assert.throws(() => parseReadOnlyConfigValue("yes"), /readOnly must be true or false/);
});

Deno.test("resolveReadOnlyState enforces precedence and rejects non-boolean config.readOnly", () => {
  assert.deepEqual(resolveReadOnlyState({}), { enabled: false, source: "default" });
  assert.deepEqual(resolveReadOnlyState({ configValue: true }), {
    enabled: true,
    source: "config",
  });
  // Env overrides config (both enabling and disabling)
  assert.deepEqual(resolveReadOnlyState({ configValue: true, envValue: "0" }), {
    enabled: false,
    source: "env",
  });
  assert.deepEqual(resolveReadOnlyState({ configValue: false, envValue: "1" }), {
    enabled: true,
    source: "env",
  });
  // Flag overrides env and config
  assert.deepEqual(resolveReadOnlyState({ cliFlag: true, envValue: "0", configValue: false }), {
    enabled: true,
    source: "flag",
  });
  // Invalid/empty env fails fast even when flag is set
  assert.throws(
    () => resolveReadOnlyState({ cliFlag: true, envValue: "invalid" }),
    /Invalid GTM_READ_ONLY value/,
  );
  assert.throws(
    () => resolveReadOnlyState({ envValue: "" }),
    /Invalid GTM_READ_ONLY value/,
  );
  // Hand-edited non-boolean config.readOnly (e.g. "true") must fail closed instead of allowing writes
  assert.throws(
    () => resolveReadOnlyState({ configValue: "true" }),
    /Invalid config value for "readOnly"/,
  );
  assert.throws(
    () => resolveReadOnlyState({ configValue: 1 }),
    /Invalid config value for "readOnly"/,
  );
});

Deno.test("needsReadOnlyEnforcement skips local-only commands so auth/config stay usable when config is broken", () => {
  assert.equal(needsReadOnlyEnforcement([]), false);
  assert.equal(needsReadOnlyEnforcement(["auth", "status"]), false);
  assert.equal(needsReadOnlyEnforcement(["auth", "logout"]), false);
  assert.equal(needsReadOnlyEnforcement(["auth", "login"]), false);
  assert.equal(needsReadOnlyEnforcement(["config", "get"]), false);
  assert.equal(needsReadOnlyEnforcement(["config", "set"]), false);
  assert.equal(needsReadOnlyEnforcement(["config", "unset"]), false);
  assert.equal(needsReadOnlyEnforcement(["upgrade"]), false);
  assert.equal(needsReadOnlyEnforcement(["agent", "guide"]), false);

  // Commands that call GTM API must enforce read-only state
  assert.equal(needsReadOnlyEnforcement(["config", "setup"]), true);
  assert.equal(needsReadOnlyEnforcement(["tags", "create"]), true);
  assert.equal(needsReadOnlyEnforcement(["tags", "list"]), true);
  assert.equal(needsReadOnlyEnforcement(["folders", "entities"]), true);
});

Deno.test("isMutatingCommandPath and assertWritableCommand block GTM writes and allow reads + local CLI commands", () => {
  for (const action of MUTATING_SUBCOMMANDS) {
    assert.equal(isMutatingCommandPath(["tags", action]), true);
    assert.throws(
      () => assertWritableCommand(["tags", action], { enabled: true, source: "flag" }),
      ReadOnlyError,
    );
  }

  // Read-only GTM commands
  for (
    const path of [
      ["tags", "list"],
      ["tags", "get"],
      ["folders", "entities"],
      ["versions", "live"],
      ["version-headers", "latest"],
      ["workspaces", "status"],
      ["containers", "snippet"],
    ]
  ) {
    assert.equal(isMutatingCommandPath(path), false);
    assertWritableCommand(path, { enabled: true, source: "config" });
  }

  // Local CLI commands (must remain usable even when readOnly = true in config)
  for (
    const path of [
      ["config", "set"],
      ["config", "unset"],
      ["config", "get"],
      ["auth", "login"],
      ["auth", "logout"],
      ["upgrade"],
      ["agent", "guide"],
    ]
  ) {
    assert.equal(isMutatingCommandPath(path), false);
    assertWritableCommand(path, { enabled: true, source: "config" });
  }

  // Disabled state allows mutations
  assertWritableCommand(["tags", "create"], { enabled: false, source: "default" });
});

Deno.test("resolveCommandPathFromArgs walks Cliffy command tree without confusing option values for subcommands", () => {
  const tags = new Command()
    .name("tags")
    .command("list")
    .option("--name <pattern:string>", "Name")
    .option("-o, --output <format:string>", "Output")
    .reset()
    .command("create")
    .option("-n, --name <name:string>", "Name");

  const root = new Command()
    .name("gtm-cli")
    .globalOption("--read-only", "Read-only")
    .globalOption("-q, --quiet", "Quiet")
    .command("tags", tags);

  const tree = root as unknown as CommandTreeNode;
  assert.deepEqual(resolveCommandPathFromArgs(tree, ["--read-only", "tags", "create", "-n", "X"]), [
    "tags",
    "create",
  ]);
  // Option value "create" after `--name` must NOT be mistaken for subcommand
  assert.deepEqual(
    resolveCommandPathFromArgs(tree, ["tags", "list", "--name", "create", "-qo", "json"]),
    ["tags", "list"],
  );
});

Deno.test("isReadOnlyHttpRequestAllowed and createReadOnlyFetch allow GET/HEAD/folders:entities and block mutations", async () => {
  const base =
    "https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/containers/2/workspaces/3";

  assert.equal(isReadOnlyHttpRequestAllowed("GET", `${base}/tags`), true);
  assert.equal(isReadOnlyHttpRequestAllowed("HEAD", `${base}/tags`), true);
  assert.equal(isReadOnlyHttpRequestAllowed("POST", `${base}/folders/42:entities`), true);
  assert.equal(
    isReadOnlyHttpRequestAllowed("POST", `${base}/folders/42:entities?pageToken=abc`),
    true,
  );

  // Mutating endpoints must all be blocked
  assert.equal(isReadOnlyHttpRequestAllowed("POST", `${base}/tags`), false);
  assert.equal(isReadOnlyHttpRequestAllowed("PUT", `${base}/tags/1`), false);
  assert.equal(isReadOnlyHttpRequestAllowed("DELETE", `${base}/tags/1`), false);
  assert.equal(isReadOnlyHttpRequestAllowed("POST", `${base}:quick_preview`), false);
  assert.equal(isReadOnlyHttpRequestAllowed("POST", `${base}:sync`), false);
  assert.equal(isReadOnlyHttpRequestAllowed("POST", `${base}/tags/1:revert`), false);
  assert.equal(
    isReadOnlyHttpRequestAllowed(
      "POST",
      "https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/containers/2/versions/5:publish",
    ),
    false,
  );

  let fetchCalls = 0;
  let lastRedirect: RequestRedirect | undefined;
  const mockFetch: typeof fetch = (_input, init) => {
    fetchCalls++;
    lastRedirect = init?.redirect;
    return Promise.resolve(new Response("{}", { status: 200 }));
  };

  const guarded = createReadOnlyFetch(mockFetch, () => ({ enabled: true, source: "env" }));

  // Allowed calls pass through; allowlisted POST enforces redirect: "error"
  await guarded(`${base}/tags`, { method: "GET" });
  assert.equal(lastRedirect, undefined);
  await guarded(`${base}/folders/42:entities`, { method: "POST" });
  assert.equal(lastRedirect, "error");
  assert.equal(fetchCalls, 2);

  // Blocked call rejects BEFORE reaching mockFetch
  await assert.rejects(
    guarded(`${base}/tags`, { method: "POST" }),
    (err: unknown) => err instanceof ReadOnlyError && err.message.includes("GTM_READ_ONLY"),
  );
  assert.equal(fetchCalls, 2);

  // When disabled, POST passes through
  const unguarded = createReadOnlyFetch(mockFetch, () => ({ enabled: false, source: "default" }));
  await unguarded(`${base}/tags`, { method: "POST" });
  assert.equal(fetchCalls, 3);
});
