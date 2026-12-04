/**
 * Atomic credential persistence and auth-method switch helpers.
 * Keeps OAuth login commits rollback-safe so failed logins do not silently
 * leave partially overwritten credentials alongside a stale auth-method.json.
 */

import { ensureDir } from "@std/fs";
import { dirname } from "@std/path";

export interface AuthPersistOps {
  ensureDir?: (dir: string) => Promise<void>;
  writeFile?: (
    path: string,
    data: Uint8Array,
    options?: Deno.WriteFileOptions,
  ) => Promise<void>;
  readFile?: (path: string) => Promise<Uint8Array>;
  chmod?: (path: string, mode: number) => Promise<void>;
  rename?: (oldPath: string, newPath: string) => Promise<void>;
  remove?: (path: string) => Promise<void>;
  lstat?: (path: string) => Promise<Deno.FileInfo>;
  logError?: (message: string) => void;
  isWindows?: boolean;
}

const DEFAULT_CREDENTIAL_MODE = 0o600;

/**
 * Atomically write a secret file with 0600 permissions (on Unix).
 * Writes to a sibling temp file, sets mode before rename, and cleans up on error.
 */
export async function writeFileAtomically(
  filePath: string,
  content: Uint8Array,
  ops: AuthPersistOps = {},
): Promise<void> {
  const ensureDirFn = ops.ensureDir ?? ensureDir;
  const writeFileFn = ops.writeFile ?? Deno.writeFile;
  const chmodFn = ops.chmod ?? Deno.chmod;
  const renameFn = ops.rename ?? Deno.rename;
  const removeFn = ops.remove ?? Deno.remove;
  const isWindows = ops.isWindows ?? (Deno.build.os === "windows");

  await ensureDirFn(dirname(filePath));
  const tmpPath = `${filePath}.tmp.${crypto.randomUUID()}`;

  try {
    await writeFileFn(tmpPath, content, { mode: DEFAULT_CREDENTIAL_MODE });
    if (!isWindows) {
      await chmodFn(tmpPath, DEFAULT_CREDENTIAL_MODE);
    }
    await renameFn(tmpPath, filePath);
  } catch (err) {
    await removeFn(tmpPath).catch(() => {});
    throw err;
  }
}

/**
 * Restore previous credentials bytes during rollback.
 * Prefers atomic replacement, falling back to an in-place write when the
 * parent directory has become read-only while credentials.json remains writable.
 */
async function restoreCredentialsFile(
  credentialsPath: string,
  previousCredentials: Uint8Array,
  ops: AuthPersistOps,
): Promise<void> {
  try {
    await writeFileAtomically(credentialsPath, previousCredentials, ops);
  } catch {
    const writeFileFn = ops.writeFile ?? Deno.writeFile;
    const chmodFn = ops.chmod ?? Deno.chmod;
    const isWindows = ops.isWindows ?? (Deno.build.os === "windows");
    await writeFileFn(credentialsPath, previousCredentials);
    if (!isWindows) {
      await chmodFn(credentialsPath, DEFAULT_CREDENTIAL_MODE);
    }
  }
}

/**
 * Remove a newly created credentials.json during rollback.
 * If unlink fails (e.g. parent directory turned read-only mid-commit while the
 * file itself remains 0600 writable), scrubs the file in-place with JSON `null`
 * so no tokens or usable OAuth session remain on disk.
 */
async function removeOrScrubNewCredentials(
  credentialsPath: string,
  ops: AuthPersistOps,
): Promise<void> {
  const removeFn = ops.remove ?? Deno.remove;
  try {
    await removeFn(credentialsPath);
  } catch (removeErr) {
    if (removeErr instanceof Deno.errors.NotFound) {
      return;
    }
    const writeFileFn = ops.writeFile ?? Deno.writeFile;
    const chmodFn = ops.chmod ?? Deno.chmod;
    const isWindows = ops.isWindows ?? (Deno.build.os === "windows");
    await writeFileFn(credentialsPath, new TextEncoder().encode("null"));
    if (!isWindows) {
      await chmodFn(credentialsPath, DEFAULT_CREDENTIAL_MODE);
    }
  }
}

/**
 * Atomically persist OAuth credentials and remove any saved auth-method.json.
 * If removing auth-method.json fails, rolls back credentials.json to its
 * previous bytes (or removes/scrubs it if it did not previously exist). If
 * rollback itself fails, logs the rollback failure to stderr and surfaces it
 * in the thrown error.
 */
export async function commitOAuthCredentials(
  credentialsPath: string,
  authMethodPath: string,
  serializedCredentials: string,
  ops: AuthPersistOps = {},
): Promise<void> {
  const readFileFn = ops.readFile ?? Deno.readFile;
  const removeFn = ops.remove ?? Deno.remove;
  const lstatFn = ops.lstat ?? Deno.lstat;
  const logError = ops.logError ?? ((msg: string) => console.error(msg));

  let hasAuthMethod = true;
  try {
    await lstatFn(authMethodPath);
  } catch (err) {
    if (err instanceof Deno.errors.NotFound) {
      hasAuthMethod = false;
    } else {
      throw err;
    }
  }

  let previousCredentials: Uint8Array | null = null;
  if (hasAuthMethod) {
    try {
      previousCredentials = await readFileFn(credentialsPath);
    } catch (err) {
      if (!(err instanceof Deno.errors.NotFound)) {
        throw err;
      }
    }
  }

  const encoded = new TextEncoder().encode(serializedCredentials);
  await writeFileAtomically(credentialsPath, encoded, ops);

  if (hasAuthMethod) {
    try {
      await removeFn(authMethodPath);
    } catch (err) {
      if (!(err instanceof Deno.errors.NotFound)) {
        try {
          if (previousCredentials !== null) {
            await restoreCredentialsFile(credentialsPath, previousCredentials, ops);
          } else {
            await removeOrScrubNewCredentials(credentialsPath, ops);
          }
        } catch (rollbackErr) {
          const primaryMsg = err instanceof Error ? err.message : String(err);
          const rollbackMsg = rollbackErr instanceof Error
            ? rollbackErr.message
            : String(rollbackErr);
          const detail =
            `Rollback failed after auth-method cleanup error (${rollbackMsg}); local auth files may be inconsistent.`;
          logError(detail);
          throw new Error(`${primaryMsg} (${detail})`, { cause: err });
        }
        throw err;
      }
    }
  }
}
