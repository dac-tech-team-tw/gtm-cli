/**
 * Folder commands
 */

import { Command } from "@cliffy/command";
import { getTagManagerClient, paginateAll, Folder } from "../api/mod.ts";
import { getEffectiveValue } from "../config/store.ts";
import { handleError, output, OutputFormat, success, requireOptions } from "../utils/mod.ts";
import {
  fetchFolderEntities,
  flattenFolderEntities,
  formatFolderEntitiesCompact,
  parseFolderEntitiesCommandArgs,
} from "../utils/folder-entities.ts";
import { parseListCommandArgs } from "../utils/filter.ts";
import { isModifiedSince } from "../utils/modified.ts";

export const foldersCommand = new Command()
  .name("folders")
  .description("Manage GTM folders")
  .action(function () {
    this.showHelp();
  })
  // List folders
  .command("list")
  .description("List all folders in a workspace (shows local Modified time)")
  .example("Folders modified since a date", "gtm folders list --modified-since 2026-11-23")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option(
    "--modified-since <date:string>",
    "Filter by last modified time (YYYY-MM-DD or ISO-8601, inclusive)"
  )
  .option("-o, --output <format:string>", "Output format (json, table, compact)", {
    default: "table",
  })
  .action(async function (options) {
    try {
      const { format, filters } = parseListCommandArgs(this.getRawArgs(), options);

      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      const tagmanager = await getTagManagerClient();

      const allFolders = await paginateAll<Folder>(
        (pageToken) =>
          tagmanager.accounts.containers.workspaces.folders.list({
            parent: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}`,
            pageToken,
          }),
        "folder"
      );

      const folders = filters.modifiedSinceMs !== null
        ? allFolders.filter((f) => isModifiedSince(f.fingerprint, filters.modifiedSinceMs!))
        : allFolders;

      output(folders, format, {
        columns: ["folderId", "name", "notes", "modified"],
        headers: ["Folder ID", "Name", "Notes", "Modified"],
      });
    } catch (err) {
      handleError(err);
    }
  })
  // Get folder
  .command("get")
  .description("Get details for a specific folder")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--folder-id <id:string>", "GTM Folder ID", { required: true })
  .option("-o, --output <format:string>", "Output format (json, table, compact)", {
    default: "table",
  })
  .action(async (options) => {
    try {
      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      const tagmanager = await getTagManagerClient();
      const response = await tagmanager.accounts.containers.workspaces.folders.get({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/folders/${options.folderId}`,
      });

      output(response.data, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  })
  // Create folder
  .command("create")
  .description("Create a new folder")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("-n, --name <name:string>", "Folder name", { required: true })
  .option("--notes <notes:string>", "Folder notes")
  .option("-o, --output <format:string>", "Output format (json, table, compact)", {
    default: "table",
  })
  .action(async (options) => {
    try {
      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      const tagmanager = await getTagManagerClient();
      const response = await tagmanager.accounts.containers.workspaces.folders.create({
        parent: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}`,
        requestBody: {
          name: options.name,
          notes: options.notes,
        },
      });

      success(`Folder created: ${response.data.folderId}`);
      output(response.data, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  })
  // Update folder
  .command("update")
  .description("Update a folder")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--folder-id <id:string>", "GTM Folder ID", { required: true })
  .option("-n, --name <name:string>", "New folder name")
  .option("--notes <notes:string>", "New folder notes")
  .option("--fingerprint <fingerprint:string>", "Folder fingerprint for concurrency control")
  .option("-o, --output <format:string>", "Output format (json, table, compact)", {
    default: "table",
  })
  .action(async (options) => {
    try {
      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      const tagmanager = await getTagManagerClient();

      // Get current folder if fingerprint not provided
      let fingerprint = options.fingerprint as string | undefined;
      if (!fingerprint) {
        const current = await tagmanager.accounts.containers.workspaces.folders.get({
          path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/folders/${options.folderId}`,
        });
        fingerprint = current.data.fingerprint || undefined;
      }

      const requestBody: Record<string, unknown> = {};
      if (options.name) requestBody.name = options.name;
      if (options.notes !== undefined) requestBody.notes = options.notes;

      const response = await tagmanager.accounts.containers.workspaces.folders.update({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/folders/${options.folderId}`,
        fingerprint,
        requestBody,
      });

      success("Folder updated successfully");
      output(response.data, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  })
  // Delete folder
  .command("delete")
  .description("Delete a folder")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--folder-id <id:string>", "GTM Folder ID", { required: true })
  .option("-f, --force", "Skip confirmation", { default: false })
  .action(async (options) => {
    try {
      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      if (!options.force) {
        console.log("Warning: This will delete the folder from the workspace.");
        console.log("Use --force to skip this confirmation.");
        Deno.exit(1);
      }

      const tagmanager = await getTagManagerClient();
      await tagmanager.accounts.containers.workspaces.folders.delete({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/folders/${options.folderId}`,
      });

      success(`Folder ${options.folderId} deleted successfully`);
    } catch (err) {
      handleError(err);
    }
  })
  // Revert folder
  .command("revert")
  .description("Revert changes to a folder")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--folder-id <id:string>", "GTM Folder ID", { required: true })
  .option("--fingerprint <fingerprint:string>", "Folder fingerprint")
  .option("-o, --output <format:string>", "Output format (json, table, compact)", {
    default: "table",
  })
  .action(async (options) => {
    try {
      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      const tagmanager = await getTagManagerClient();
      const response = await tagmanager.accounts.containers.workspaces.folders.revert({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/folders/${options.folderId}`,
        fingerprint: options.fingerprint,
      });

      success("Folder reverted successfully");
      output(response.data, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  })
  // Get folder entities
  .command("entities")
  .description(
    "List all entities (tags, triggers, variables) in a folder (auto-paginated; if the first folders.entities call returns a non-quota 403/404 and folders.get succeeds, falls back to listing workspace resources of the selected --kind(s) and filtering by parentFolderId)"
  )
  .example("Table view of folder contents", "gtm folders entities --folder-id 123")
  .example(
    "Filter by kind and modified time",
    "gtm folders entities --folder-id 123 --kind tag,trigger --modified-since 2026-11-23"
  )
  .example("Minimal output for AI agents", "gtm folders entities --folder-id 123 -o compact")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--folder-id <id:string>", "GTM Folder ID", { required: true })
  .option(
    "--kind <kind:string>",
    "Filter entity kinds (tag, trigger, variable; repeatable or comma-separated)",
    { collect: true }
  )
  .option(
    "--modified-since <date:string>",
    "Filter by last modified time (YYYY-MM-DD or ISO-8601, inclusive)"
  )
  .option("-o, --output <format:string>", "Output format (json, table, compact)", {
    default: "table",
  })
  .action(async function (options) {
    try {
      const { format, kinds, modifiedSinceMs } = parseFolderEntitiesCommandArgs(
        this.getRawArgs(),
        options
      );
      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      const tagmanager = await getTagManagerClient();
      const parent = `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}`;
      const folderPath = `${parent}/folders/${options.folderId}`;

      const entities = await fetchFolderEntities(
        {
          entities: (params) =>
            tagmanager.accounts.containers.workspaces.folders.entities(params),
          getFolder: (params) =>
            tagmanager.accounts.containers.workspaces.folders.get(params),
          listTags: (pageToken) =>
            tagmanager.accounts.containers.workspaces.tags.list({ parent, pageToken }),
          listTriggers: (pageToken) =>
            tagmanager.accounts.containers.workspaces.triggers.list({ parent, pageToken }),
          listVariables: (pageToken) =>
            tagmanager.accounts.containers.workspaces.variables.list({ parent, pageToken }),
        },
        folderPath,
        options.folderId,
        {
          kinds,
          modifiedSinceMs,
          onFallback: (status) => {
            if (!(options as { quiet?: boolean }).quiet) {
              console.error(
                `Warning: folders.entities returned HTTP ${status}; falling back to listing workspace resources filtered by folderId ${options.folderId}.`
              );
            }
          },
        }
      );

      if (format === "json") {
        output(entities, "json");
      } else {
        const rows = flattenFolderEntities(entities, kinds);
        if (format === "compact") {
          for (const line of formatFolderEntitiesCompact(rows)) {
            console.log(line);
          }
        } else if (rows.length === 0) {
          console.log("No results found.");
        } else {
          output(rows, "table", {
            columns: ["entity", "id", "name", "type", "modified"],
            headers: ["Entity", "ID", "Name", "Type", "Modified"],
          });
        }
      }
    } catch (err) {
      handleError(err);
    }
  });
