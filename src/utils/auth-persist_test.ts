import { commitOAuthCredentials, writeFileAtomically } from "./auth-persist.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function assertEquals<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) {
    throw new Error(
      `${message ?? "Assertion failed"}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await Deno.makeTempDir({ prefix: "gtm-cli-auth-persist-" });
  try {
    await fn(dir);
  } finally {
    await Deno.chmod(dir, 0o700).catch(() => {});
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

Deno.test(
  "commitOAuthCredentials atomically replaces credentials and clears auth-method.json",
  async () => {
    await withTempDir(async (dir) => {
      const credsPath = `${dir}/credentials.json`;
      const methodPath = `${dir}/auth-method.json`;

      await Deno.writeTextFile(credsPath, "{corrupted-json");
      await Deno.writeTextFile(
        methodPath,
        JSON.stringify({ method: "service-account", serviceAccountEmail: "sa@example.com" }),
      );

      const nextPayload = JSON.stringify({ userEmail: "new@example.com" }, null, 2);
      await commitOAuthCredentials(credsPath, methodPath, nextPayload);

      assertEquals(await Deno.readTextFile(credsPath), nextPayload);

      let methodExists = true;
      try {
        await Deno.lstat(methodPath);
      } catch (err) {
        if (err instanceof Deno.errors.NotFound) {
          methodExists = false;
        } else {
          throw err;
        }
      }
      assertEquals(methodExists, false, "auth-method.json should be removed");

      if (Deno.build.os !== "windows") {
        const stat = await Deno.stat(credsPath);
        assertEquals(stat.mode !== null ? stat.mode & 0o777 : null, 0o600);
      }
    });
  },
);

Deno.test(
  "commitOAuthCredentials preserves both files when config directory is read-only",
  async () => {
    if (Deno.build.os === "windows") return;
    await withTempDir(async (dir) => {
      const credsPath = `${dir}/credentials.json`;
      const methodPath = `${dir}/auth-method.json`;
      const oldCreds = JSON.stringify({ userEmail: "old@example.com" });
      const oldMethod = JSON.stringify({ method: "service-account" });

      await Deno.writeTextFile(credsPath, oldCreds);
      await Deno.writeTextFile(methodPath, oldMethod);
      await Deno.chmod(credsPath, 0o600);
      await Deno.chmod(dir, 0o555);

      let threw = false;
      try {
        await commitOAuthCredentials(
          credsPath,
          methodPath,
          JSON.stringify({ userEmail: "new@example.com" }),
        );
      } catch {
        threw = true;
      } finally {
        await Deno.chmod(dir, 0o700);
      }

      assert(threw, "Expected permission error in read-only directory");
      assertEquals(await Deno.readTextFile(credsPath), oldCreds);
      assertEquals(await Deno.readTextFile(methodPath), oldMethod);
    });
  },
);

Deno.test(
  "commitOAuthCredentials rolls back credentials.json when removing auth-method.json fails",
  async () => {
    await withTempDir(async (dir) => {
      const credsPath = `${dir}/credentials.json`;
      const methodPath = `${dir}/auth-method.json`;
      const oldCreds = JSON.stringify({ userEmail: "old@example.com" });

      await Deno.writeTextFile(credsPath, oldCreds);
      // Make auth-method.json a non-empty directory so Deno.remove fails
      await Deno.mkdir(methodPath);
      await Deno.writeTextFile(`${methodPath}/nested`, "keep");

      let threw = false;
      try {
        await commitOAuthCredentials(
          credsPath,
          methodPath,
          JSON.stringify({ userEmail: "new@example.com" }),
        );
      } catch {
        threw = true;
      }

      assert(threw, "Expected remove failure for non-empty auth-method.json directory");
      assertEquals(
        await Deno.readTextFile(credsPath),
        oldCreds,
        "Previous credentials.json should be restored on rollback",
      );
    });
  },
);

Deno.test(
  "commitOAuthCredentials restores previous credentials in-place if directory turns read-only mid-commit",
  async () => {
    if (Deno.build.os === "windows") return;
    await withTempDir(async (dir) => {
      const credsPath = `${dir}/credentials.json`;
      const methodPath = `${dir}/auth-method.json`;
      const oldCreds = JSON.stringify({ userEmail: "old@example.com" });
      const oldMethod = JSON.stringify({ method: "service-account" });

      await Deno.writeTextFile(credsPath, oldCreds);
      await Deno.writeTextFile(methodPath, oldMethod);
      await Deno.chmod(credsPath, 0o600);

      let threw = false;
      try {
        await commitOAuthCredentials(
          credsPath,
          methodPath,
          JSON.stringify({ userEmail: "new@example.com" }),
          {
            rename: async (oldPath, newPath) => {
              await Deno.rename(oldPath, newPath);
              // Flip directory to read-only right after rename, before auth-method removal
              await Deno.chmod(dir, 0o500);
            },
          },
        );
      } catch {
        threw = true;
      } finally {
        await Deno.chmod(dir, 0o700);
      }

      assert(threw, "Expected remove failure when directory becomes read-only mid-commit");
      assertEquals(
        await Deno.readTextFile(credsPath),
        oldCreds,
        "In-place rollback should restore previous credentials.json",
      );
      assertEquals(await Deno.readTextFile(methodPath), oldMethod);
    });
  },
);

Deno.test(
  "commitOAuthCredentials scrubs newly created credentials in-place if directory turns read-only mid-commit",
  async () => {
    if (Deno.build.os === "windows") return;
    await withTempDir(async (dir) => {
      const credsPath = `${dir}/credentials.json`;
      const methodPath = `${dir}/auth-method.json`;
      const oldMethod = JSON.stringify({ method: "service-account" });
      await Deno.writeTextFile(methodPath, oldMethod);

      let threw = false;
      try {
        await commitOAuthCredentials(
          credsPath,
          methodPath,
          JSON.stringify({
            accessToken: "secret-access",
            refreshToken: "secret-refresh",
            userEmail: "new@example.com",
          }),
          {
            rename: async (oldPath, newPath) => {
              await Deno.rename(oldPath, newPath);
              await Deno.chmod(dir, 0o500);
            },
          },
        );
      } catch {
        threw = true;
      } finally {
        await Deno.chmod(dir, 0o700);
      }

      assert(threw, "Expected remove failure when directory becomes read-only mid-commit");
      const content = await Deno.readTextFile(credsPath);
      assertEquals(JSON.parse(content), null, "Scrubbed credentials.json should parse as null");
      assert(!content.includes("secret-access"), "Access token must not remain on disk");
      assert(!content.includes("secret-refresh"), "Refresh token must not remain on disk");
      assertEquals(await Deno.readTextFile(methodPath), oldMethod);
    });
  },
);

Deno.test(
  "commitOAuthCredentials reports rollback failure to stderr when both remove and in-place scrub fail",
  async () => {
    if (Deno.build.os === "windows") return;
    await withTempDir(async (dir) => {
      const credsPath = `${dir}/credentials.json`;
      const methodPath = `${dir}/auth-method.json`;
      const oldMethod = JSON.stringify({ method: "service-account" });
      await Deno.writeTextFile(methodPath, oldMethod);

      const loggedErrors: string[] = [];
      let caughtError: Error | null = null;
      try {
        await commitOAuthCredentials(
          credsPath,
          methodPath,
          JSON.stringify({ userEmail: "new@example.com" }),
          {
            rename: async (oldPath, newPath) => {
              await Deno.rename(oldPath, newPath);
              // Make both the file and directory read-only so neither remove nor scrub can succeed
              await Deno.chmod(newPath, 0o400);
              await Deno.chmod(dir, 0o500);
            },
            logError: (msg) => loggedErrors.push(msg),
          },
        );
      } catch (err) {
        caughtError = err instanceof Error ? err : new Error(String(err));
      } finally {
        await Deno.chmod(dir, 0o700);
        await Deno.chmod(credsPath, 0o600).catch(() => {});
      }

      assert(caughtError !== null, "Expected error when remove and scrub both fail");
      assert(
        loggedErrors.some((msg) => msg.includes("Rollback failed")),
        "Rollback failure should be logged to stderr",
      );
      assert(
        caughtError.message.includes("Rollback failed"),
        "Thrown error should mention rollback failure",
      );
    });
  },
);

Deno.test(
  "commitOAuthCredentials deletes newly written credentials.json on rollback if none existed before",
  async () => {
    await withTempDir(async (dir) => {
      const credsPath = `${dir}/credentials.json`;
      const methodPath = `${dir}/auth-method.json`;

      await Deno.mkdir(methodPath);
      await Deno.writeTextFile(`${methodPath}/nested`, "keep");

      let threw = false;
      try {
        await commitOAuthCredentials(
          credsPath,
          methodPath,
          JSON.stringify({ userEmail: "new@example.com" }),
        );
      } catch {
        threw = true;
      }

      assert(threw, "Expected remove failure");
      let credsExists = true;
      try {
        await Deno.lstat(credsPath);
      } catch (err) {
        if (err instanceof Deno.errors.NotFound) {
          credsExists = false;
        } else {
          throw err;
        }
      }
      assertEquals(credsExists, false, "credentials.json should be removed on rollback");
    });
  },
);

Deno.test(
  "writeFileAtomically leaves existing credentials untouched and cleans temp file when chmod fails",
  async () => {
    await withTempDir(async (dir) => {
      const credsPath = `${dir}/credentials.json`;
      const oldCreds = JSON.stringify({ userEmail: "old@example.com" });
      await Deno.writeTextFile(credsPath, oldCreds);

      let threw = false;
      try {
        await writeFileAtomically(
          credsPath,
          new TextEncoder().encode(JSON.stringify({ userEmail: "new@example.com" })),
          {
            isWindows: false,
            chmod: () => Promise.reject(new Deno.errors.PermissionDenied("chmod blocked")),
          },
        );
      } catch {
        threw = true;
      }

      assert(threw, "Expected chmod failure");
      assertEquals(await Deno.readTextFile(credsPath), oldCreds);

      const entries: string[] = [];
      for await (const entry of Deno.readDir(dir)) {
        entries.push(entry.name);
      }
      assertEquals(entries.length, 1, "Temp file should be cleaned up");
      assertEquals(entries[0], "credentials.json");
    });
  },
);
