/**
 * Tag commands
 */

import { Command } from "@cliffy/command";
import { Folder, getTagManagerClient, paginateAll, Tag } from "../api/mod.ts";
import { getEffectiveValue } from "../config/store.ts";
import { handleError, output, OutputFormat, success, requireOptions } from "../utils/mod.ts";
import { readJsonPayload } from "../utils/payload.ts";
import {
  fetchFilteredResources,
  parseListCommandArgs,
} from "../utils/filter.ts";
import {
  fetchResourceForGet,
  parseGetCommandArgs,
} from "../utils/resource-lookup.ts";

export const tagsCommand = new Command()
  .name("tags")
  .description("Manage GTM tags")
  .action(function () {
    this.showHelp();
  })
  // List tags
  .command("list")
  .description("List tags in a workspace (filters are applied client-side after fetching workspace tags)")
  .example(
    "Filter by folder union + name/type intersection",
    'gtm tags list --folder-id 123 --folder-name "^Team_" --name "GA4-Click" --type gaawe'
  )
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--folder-id <id:string>", "Filter by parent folder ID (repeatable; union with --folder-name)", {
    collect: true,
  })
  .option(
    "--folder-name <pattern:string>",
    "Filter by folder name (case-insensitive regex; escape special chars like \\[; repeatable)",
    { collect: true }
  )
  .option(
    "--name <pattern:string>",
    "Filter by tag name (case-insensitive regex; escape special chars like \\[; repeatable)",
    { collect: true }
  )
  .option("--type <type:string>", "Filter by tag type (exact, case-insensitive; repeatable)", {
    collect: true,
  })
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
      const parent = `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}`;

      const tags = await fetchFilteredResources(
        filters,
        () =>
          paginateAll<Folder>(
            (pageToken) =>
              tagmanager.accounts.containers.workspaces.folders.list({
                parent,
                pageToken,
              }),
            "folder"
          ),
        () =>
          paginateAll<Tag>(
            (pageToken) =>
              tagmanager.accounts.containers.workspaces.tags.list({
                parent,
                pageToken,
              }),
            "tag"
          )
      );

      output(tags, format, {
        columns: ["tagId", "name", "type", "paused", "modified"],
        headers: ["Tag ID", "Name", "Type", "Paused", "Modified"],
      });
    } catch (err) {
      handleError(err);
    }
  })
  // Get tag
  .command("get")
  .description(
    "Get details for a specific tag — provide exactly one of --tag-id or --name (case-sensitive exact match). Exit codes: 0 found, 2 not found, 1 other/validation error"
  )
  .example("Get by ID", "gtm tags get --tag-id 980")
  .example("Get by exact name", 'gtm -q tags get --name "[XX]GA4-Click-Apply CTA" -o json')
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("-t, --tag-id <id:string>", "GTM Tag ID (mutually exclusive with --name)")
  .option("-n, --name <name:string>", "GTM Tag name, exact match (mutually exclusive with --tag-id)")
  .option("-o, --output <format:string>", "Output format (json, table, compact)", {
    default: "table",
  })
  .action(async function (options) {
    try {
      const spec = { idFlagName: "tag-id", idShortFlag: "t", resourceLabel: "Tag" };
      const target = parseGetCommandArgs(
        this.getRawArgs(),
        { output: options.output, id: options.tagId, name: options.name },
        spec
      );

      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      const tagmanager = await getTagManagerClient();
      const parent = `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}`;

      const tag = await fetchResourceForGet<Tag>(target, spec, {
        getById: async (id) => {
          const response = await tagmanager.accounts.containers.workspaces.tags.get({
            path: `${parent}/tags/${id}`,
          });
          return response.data;
        },
        listPage: async (pageToken) => {
          const response = await tagmanager.accounts.containers.workspaces.tags.list({
            parent,
            pageToken,
          });
          return {
            items: response.data.tag,
            nextPageToken: response.data.nextPageToken,
          };
        },
      });
      output(tag, target.format);
    } catch (err) {
      handleError(err);
    }
  })
  // Create tag
  .command("create")
  .description("Create a new tag")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("-n, --name <name:string>", "Tag name", { required: true })
  .option("--type <type:string>", "Tag type", { required: true })
  .option("--config <config:string>", "Tag configuration as JSON")
  .option("--config-file <path:string>", "Read tag configuration from a UTF-8 JSON file")
  .option("--firing-trigger-id <ids:string>", "Comma-separated firing trigger IDs")
  .option("--blocking-trigger-id <ids:string>", "Comma-separated blocking trigger IDs")
  .option("--paused", "Create tag in paused state", { default: false })
  .option("-o, --output <format:string>", "Output format (json, table, compact)", {
    default: "table",
  })
  .action(async (options) => {
    try {
      const config = await readJsonPayload("--config", options.config, options.configFile);
      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      const tagmanager = await getTagManagerClient();

      const requestBody: Record<string, unknown> = {
        name: options.name,
        type: options.type,
        paused: options.paused,
      };

      if (config !== undefined) {
        Object.assign(requestBody, config);
      }

      if (options.firingTriggerId) {
        requestBody.firingTriggerId = options.firingTriggerId.split(",").map((id: string) => id.trim());
      }

      if (options.blockingTriggerId) {
        requestBody.blockingTriggerId = options.blockingTriggerId.split(",").map((id: string) => id.trim());
      }

      const response = await tagmanager.accounts.containers.workspaces.tags.create({
        parent: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}`,
        requestBody,
      });

      success(`Tag created: ${response.data.tagId}`);
      output(response.data, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  })
  // Update tag
  .command("update")
  .description("Update a tag")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("-t, --tag-id <id:string>", "GTM Tag ID", { required: true })
  .option("-n, --name <name:string>", "New tag name")
  .option("--config <config:string>", "Tag configuration as JSON (merged with existing)")
  .option("--config-file <path:string>", "Read tag configuration from a UTF-8 JSON file (merged with existing)")
  .option("--firing-trigger-id <ids:string>", "Comma-separated firing trigger IDs")
  .option("--blocking-trigger-id <ids:string>", "Comma-separated blocking trigger IDs")
  .option("--paused <paused:boolean>", "Set paused state")
  .option("--fingerprint <fingerprint:string>", "Tag fingerprint for concurrency control")
  .option("-o, --output <format:string>", "Output format (json, table, compact)", {
    default: "table",
  })
  .action(async (options) => {
    try {
      const config = await readJsonPayload("--config", options.config, options.configFile);
      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      const tagmanager = await getTagManagerClient();

      // Get current tag — the GTM update endpoint is a full-resource PUT,
      // so seed the body with the existing resource and overlay user changes on top.
      const current = await tagmanager.accounts.containers.workspaces.tags.get({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/tags/${options.tagId}`,
      });

      const requestBody: Record<string, unknown> = { ...current.data };
      delete requestBody.path;
      delete requestBody.accountId;
      delete requestBody.containerId;
      delete requestBody.workspaceId;
      delete requestBody.tagId;
      delete requestBody.fingerprint;
      delete requestBody.tagManagerUrl;

      if (options.name) {
        requestBody.name = options.name;
      }
      if (options.paused !== undefined) {
        requestBody.paused = options.paused;
      }
      if (config !== undefined) {
        Object.assign(requestBody, config);
      }
      if (options.firingTriggerId) {
        requestBody.firingTriggerId = options.firingTriggerId.split(",").map((id: string) => id.trim());
      }
      if (options.blockingTriggerId) {
        requestBody.blockingTriggerId = options.blockingTriggerId.split(",").map((id: string) => id.trim());
      }

      const response = await tagmanager.accounts.containers.workspaces.tags.update({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/tags/${options.tagId}`,
        fingerprint: options.fingerprint || current.data.fingerprint || undefined,
        requestBody,
      });

      success("Tag updated successfully");
      output(response.data!, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  })
  // Delete tag
  .command("delete")
  .description("Delete a tag")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("-t, --tag-id <id:string>", "GTM Tag ID", { required: true })
  .option("-f, --force", "Skip confirmation", { default: false })
  .action(async (options) => {
    try {
      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      if (!options.force) {
        console.log("Warning: This will delete the tag from the workspace.");
        console.log("Use --force to skip this confirmation.");
        Deno.exit(1);
      }

      const tagmanager = await getTagManagerClient();
      await tagmanager.accounts.containers.workspaces.tags.delete({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/tags/${options.tagId}`,
      });

      success(`Tag ${options.tagId} deleted successfully`);
    } catch (err) {
      handleError(err);
    }
  })
  // Revert tag
  .command("revert")
  .description("Revert changes to a tag in the workspace")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("-t, --tag-id <id:string>", "GTM Tag ID", { required: true })
  .option("--fingerprint <fingerprint:string>", "Tag fingerprint for concurrency control")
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
      const response = await tagmanager.accounts.containers.workspaces.tags.revert({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/tags/${options.tagId}`,
        fingerprint: options.fingerprint,
      });

      success("Tag reverted successfully");
      output(response.data, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  });
