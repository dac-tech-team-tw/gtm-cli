/**
 * Read-only mode utilities:
 * - Resolves effective read-only state with strict precedence: `--read-only` flag > `GTM_READ_ONLY` env > `config.readOnly`
 * - Layer 1: Command-level guard blocking mutating GTM subcommands before any API call
 * - Layer 2: HTTP fetch guard blocking non-GET/HEAD requests to GTM API (except read-only `POST ...:entities`)
 */

export type ReadOnlySource = "flag" | "env" | "config" | "default";

export interface ReadOnlyState {
  enabled: boolean;
  source: ReadOnlySource;
}

export class ReadOnlyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReadOnlyError";
  }
}

let currentReadOnlyState: ReadOnlyState = { enabled: false, source: "default" };

// Local CLI commands that are never GTM container mutations
const LOCAL_CLI_COMMANDS = new Set(["auth", "config", "upgrade", "agent", "diff"]);

// Mutating subcommand names on GTM resource commands
export const MUTATING_SUBCOMMANDS = new Set([
  "create",
  "update",
  "delete",
  "revert",
  "publish",
  "sync",
  "preview",
  "enable",
  "disable",
  "set-latest",
  "undelete",
  "reauthorize",
  "link",
]);

// Explicitly allowlisted read-only POST endpoint in GTM API v2
const READ_ONLY_POST_PATH_PATTERN =
  /^\/tagmanager\/v2\/accounts\/[^/]+\/containers\/[^/]+\/workspaces\/[^/]+\/folders\/[^/]+:entities$/;

export function setReadOnlyState(state: ReadOnlyState): void {
  currentReadOnlyState = state;
}

export function getReadOnlyState(): ReadOnlyState {
  return currentReadOnlyState;
}

/**
 * Parse `GTM_READ_ONLY` strictly (`1`/`0`/`true`/`false`).
 * Only `undefined` means unset; empty or whitespace-only values fail closed.
 */
export function parseReadOnlyEnv(raw: string | undefined): boolean | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true") {
    return true;
  }
  if (normalized === "0" || normalized === "false") {
    return false;
  }
  throw new Error(
    `Invalid GTM_READ_ONLY value: ${JSON.stringify(raw)}. Expected 1, 0, true, or false.`,
  );
}

/**
 * Parse a `gtm config set readOnly <value>` string strictly (`true` or `false`).
 */
export function parseReadOnlyConfigValue(raw: string): boolean {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new Error(`readOnly must be true or false (got ${JSON.stringify(raw)})`);
}

/**
 * Resolve effective read-only state with precedence: CLI flag > GTM_READ_ONLY env > config.readOnly.
 * Fails closed on invalid `GTM_READ_ONLY` or non-boolean `config.readOnly` when config is effective.
 */
export function resolveReadOnlyState(params: {
  cliFlag?: boolean;
  envValue?: string;
  configValue?: unknown;
}): ReadOnlyState {
  // Always validate GTM_READ_ONLY if present (even empty string) so typos fail fast
  const parsedEnv = parseReadOnlyEnv(params.envValue);

  if (params.cliFlag === true) {
    return { enabled: true, source: "flag" };
  }
  if (parsedEnv !== undefined) {
    return { enabled: parsedEnv, source: "env" };
  }
  if (params.configValue !== undefined) {
    if (typeof params.configValue !== "boolean") {
      throw new Error(
        `Invalid config value for "readOnly": expected boolean (true or false), got ${
          JSON.stringify(params.configValue)
        }. Run "gtm config set readOnly true|false" to fix.`,
      );
    }
    if (params.configValue) {
      return { enabled: true, source: "config" };
    }
  }
  return { enabled: false, source: "default" };
}

/**
 * Determine whether a command path interacts with GTM API and therefore should
 * load/enforce read-only state. Purely local CLI commands (`auth`, `upgrade`, `agent`,
 * `config get/set/unset`, bare root help) are skipped so broken GTM config or env
 * never prevents checking auth status, logging out, or fixing config.
 */
export function needsReadOnlyEnforcement(commandPath: string[]): boolean {
  if (commandPath.length === 0) {
    return false;
  }
  const [group, subcommand] = commandPath;
  if (group === "config") {
    return subcommand === "setup";
  }
  return !LOCAL_CLI_COMMANDS.has(group);
}

/**
 * Check whether a command path (e.g. `["tags", "create"]`) is a mutating GTM command.
 */
export function isMutatingCommandPath(commandPath: string[]): boolean {
  if (commandPath.length < 2) {
    return false;
  }
  const [group, subcommand] = commandPath;
  if (LOCAL_CLI_COMMANDS.has(group)) {
    return false;
  }
  return MUTATING_SUBCOMMANDS.has(subcommand);
}

/**
 * Extract the non-flag command path tokens (e.g. `["tags", "create"]`) from CLI args
 * by walking Cliffy's command tree so option values are never mistaken for subcommands.
 */
export interface CommandTreeNode {
  getCommands(global?: boolean): CommandTreeNode[];
  getName(): string;
  getAliases(): string[];
  getOptions(): Array<{ name: string; aliases?: string[]; flags?: string[]; args?: unknown[] }>;
  getGlobalOptions(): Array<
    { name: string; aliases?: string[]; flags?: string[]; args?: unknown[] }
  >;
}

function collectValueFlags(node: CommandTreeNode): { long: Set<string>; short: Set<string> } {
  const long = new Set<string>();
  const short = new Set<string>();
  const allOptions = [...node.getOptions(), ...node.getGlobalOptions()];

  for (const opt of allOptions) {
    const takesValue = Array.isArray(opt.args) && opt.args.length > 0;
    if (!takesValue) continue;
    const flags = [opt.name, ...(opt.aliases ?? []), ...(opt.flags ?? [])];
    for (const f of flags) {
      const clean = f.replace(/^-+/, "");
      if (!clean) continue;
      if (clean.length === 1) {
        short.add(clean);
      } else {
        long.add(clean);
      }
    }
  }
  return { long, short };
}

export function resolveCommandPathFromArgs(
  root: CommandTreeNode,
  rawArgs: string[],
): string[] {
  const path: string[] = [];
  let current: CommandTreeNode = root;
  let valueFlags = collectValueFlags(current);

  const tokens = [...rawArgs];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--") {
      break;
    }
    if (token.startsWith("-") && token !== "-") {
      if (!token.startsWith("--") && token.length > 2) {
        const shortBody = token.slice(1);
        const eqIdx = shortBody.indexOf("=");
        const shortFlags = eqIdx === -1 ? shortBody : shortBody.slice(0, eqIdx);
        const suffix = eqIdx === -1 ? "" : shortBody.slice(eqIdx);
        if (!valueFlags.long.has(shortFlags) && shortFlags.length > 1) {
          const expanded: string[] = [];
          for (let j = 0; j < shortFlags.length; j++) {
            expanded.push(`-${shortFlags[j]}${j === shortFlags.length - 1 ? suffix : ""}`);
          }
          tokens.splice(i, 1, ...expanded);
          i--;
          continue;
        }
      }

      const body = token.replace(/^-+/, "");
      const eqIdx = body.indexOf("=");
      const flagName = eqIdx === -1 ? body : body.slice(0, eqIdx);
      if (eqIdx === -1 && (valueFlags.long.has(flagName) || valueFlags.short.has(flagName))) {
        i++;
      }
      continue;
    }

    const next = current
      .getCommands()
      .find((cmd) => cmd.getName() === token || cmd.getAliases().includes(token));
    if (next) {
      path.push(next.getName());
      current = next;
      valueFlags = collectValueFlags(current);
    }
  }

  return path;
}

function formatSourceLabel(source: ReadOnlySource): string {
  switch (source) {
    case "flag":
      return "--read-only flag";
    case "env":
      return "GTM_READ_ONLY env var";
    case "config":
      return "config (readOnly = true)";
    default:
      return "read-only mode";
  }
}

/**
 * Throw `ReadOnlyError` if read-only mode is enabled and `commandPath` is mutating.
 */
export function assertWritableCommand(commandPath: string[], state: ReadOnlyState): void {
  if (!state.enabled) {
    return;
  }
  if (isMutatingCommandPath(commandPath)) {
    throw new ReadOnlyError(
      `Read-only mode is active (${formatSourceLabel(state.source)}): "${
        commandPath.join(" ")
      }" is blocked.`,
    );
  }
}

/**
 * Determine whether an HTTP request is permitted in read-only mode.
 * Allows GET/HEAD and the explicitly allowlisted read-only `POST .../folders/{id}:entities` endpoint.
 */
export function isReadOnlyHttpRequestAllowed(method: string, rawUrl: string): boolean {
  const upper = method.toUpperCase();
  if (upper === "GET" || upper === "HEAD") {
    return true;
  }
  if (upper === "POST") {
    try {
      const parsed = new URL(rawUrl);
      return READ_ONLY_POST_PATH_PATTERN.test(parsed.pathname);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Wrap a fetch implementation as a defense-in-depth HTTP guard when read-only mode is active.
 */
export function createReadOnlyFetch(
  baseFetch: typeof fetch = fetch,
  getState: () => ReadOnlyState = getReadOnlyState,
): typeof fetch {
  return (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const state = getState();
    if (state.enabled) {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      const rawUrl = input instanceof Request ? input.url : String(input);

      if (!isReadOnlyHttpRequestAllowed(method, rawUrl)) {
        return Promise.reject(
          new ReadOnlyError(
            `Read-only mode is active (${
              formatSourceLabel(state.source)
            }): blocked ${method} request.`,
          ),
        );
      }

      // Prevent redirects on allowlisted POST (:entities) from forwarding POST to an unallowlisted path
      if (method === "POST") {
        return baseFetch(input, { ...init, redirect: "error" });
      }
    }
    return baseFetch(input, init);
  };
}
