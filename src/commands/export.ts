/**
 * Export command - save a deterministic JSON audit snapshot of workspace/folder resources
 */

import { Command } from "@cliffy/command";
import { ensureDir } from "@std/fs";
import { dirname } from "@std/path";
import {
  BuiltInVariable,
  Folder,
  getTagManagerClient,
  paginateAll,
  Tag,
  Trigger,
  Variable,
} from "../api/mod.ts";
import { getEffectiveValue } from "../config/store.ts";
import { handleError, requireOptions, success } from "../utils/mod.ts";
import { buildSnapshot, parseExportCommandArgs } from "../utils/snapshot.ts";

export const exportCommand = new Command()
  .name("export")
  .description(
    "Export a JSON audit snapshot of workspace or folder resources (reads workspace folders, tags, triggers, variables, and built-in variables; filters client-side and includes cross-folder/built-in referenced trigger summaries)"
  )
  .example("Export specific folders", "gtm export --folder-id 123 --folder-id 456 -o snapshot.json")
  .example("Export folders by name regex", 'gtm export --folder-name "^Team_" -o snapshot.json')
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--folder-id <id:string>", "Filter by folder ID (repeatable; union with --folder-name)", {
    collect: true,
  })
  .option(
    "--folder-name <pattern:string>",
    "Filter by folder name (case-insensitive regex; repeatable)",
    { collect: true },
  )
  .option("-o, --output <file:string>", "Write snapshot JSON to file (defaults to stdout)")
  .action(async function (options) {
    try {
      const parsed = parseExportCommandArgs(this.getRawArgs(), {
        output: options.output,
        folderId: options.folderId,
        folderName: options.folderName,
      });

      const accountId = (await getEffectiveValue(options.accountId, "defaultAccountId"))?.trim();
      const containerId = (
        await getEffectiveValue(options.containerId, "defaultContainerId")
      )?.trim();
      const workspaceId = (
        await getEffectiveValue(options.workspaceId, "defaultWorkspaceId")
      )?.trim();
      requireOptions({ accountId, containerId, workspaceId }, [
        "accountId",
        "containerId",
        "workspaceId",
      ]);

      const tagmanager = await getTagManagerClient();
      const parent = `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}`;

      const [folders, tags, triggers, variables, builtInVariables] = await Promise.all([
        paginateAll<Folder>(
          (pageToken) =>
            tagmanager.accounts.containers.workspaces.folders.list({ parent, pageToken }),
          "folder",
        ),
        paginateAll<Tag>(
          (pageToken) => tagmanager.accounts.containers.workspaces.tags.list({ parent, pageToken }),
          "tag",
        ),
        paginateAll<Trigger>(
          (pageToken) =>
            tagmanager.accounts.containers.workspaces.triggers.list({ parent, pageToken }),
          "trigger",
        ),
        paginateAll<Variable>(
          (pageToken) =>
            tagmanager.accounts.containers.workspaces.variables.list({ parent, pageToken }),
          "variable",
        ),
        paginateAll<BuiltInVariable>(
          (pageToken) =>
            tagmanager.accounts.containers.workspaces.built_in_variables.list({
              parent,
              pageToken,
            }),
          "builtInVariable",
        ),
      ]);

      let allowedFolderIds: Set<string> | null = null;
      if (parsed.hasFolderFilter) {
        allowedFolderIds = new Set<string>(parsed.folderIds);
        if (parsed.folderNamePatterns.length > 0) {
          for (const folder of folders) {
            if (!folder.folderId || !folder.name) continue;
            if (parsed.folderNamePatterns.some((re) => re.test(folder.name!))) {
              allowedFolderIds.add(folder.folderId);
            }
          }
        }
      }

      const snapshot = buildSnapshot({
        source: {
          accountId: accountId!,
          containerId: containerId!,
          workspaceId: workspaceId!,
        },
        scope: {
          folderIds: parsed.folderIds,
          folderNames: parsed.folderNames,
          allowedFolderIds,
        },
        folders,
        tags,
        triggers,
        variables,
        builtInVariables,
      });

      const json = JSON.stringify(snapshot, null, 2) + "\n";

      if (parsed.outputFile) {
        const dir = dirname(parsed.outputFile);
        if (dir && dir !== ".") {
          await ensureDir(dir);
        }
        let existingMode: number | null = null;
        try {
          const stat = await Deno.stat(parsed.outputFile);
          existingMode = stat.mode !== null ? stat.mode & 0o777 : null;
        } catch (statErr) {
          if (!(statErr instanceof Deno.errors.NotFound)) {
            throw statErr;
          }
        }
        const tmpFile = `${parsed.outputFile}.tmp.${crypto.randomUUID()}`;
        try {
          await Deno.writeTextFile(
            tmpFile,
            json,
            existingMode !== null ? { mode: existingMode } : undefined,
          );
          if (existingMode !== null && Deno.build.os !== "windows") {
            await Deno.chmod(tmpFile, existingMode);
          }
          await Deno.rename(tmpFile, parsed.outputFile);
        } catch (writeErr) {
          await Deno.remove(tmpFile).catch(() => {});
          throw writeErr;
        }
        if (!(options as { quiet?: boolean }).quiet) {
          success(
            `Exported snapshot to ${parsed.outputFile} (${snapshot.tags.length} tags, ${snapshot.triggers.length} triggers, ${snapshot.variables.length} variables)`,
          );
        }
      } else {
        console.log(json.trimEnd());
      }
    } catch (err) {
      handleError(err);
    }
  });
