/**
 * Trigger commands
 */

import { Command } from "@cliffy/command";
import { Folder, getTagManagerClient, paginateAll, Trigger } from "../api/mod.ts";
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

export const triggersCommand = new Command()
  .name("triggers")
  .description("Manage GTM triggers")
  .action(function () {
    this.showHelp();
  })
  // List triggers
  .command("list")
  .description("List triggers in a workspace (filters are applied client-side after fetching workspace triggers)")
  .example(
    "Filter by folder union + name/type intersection",
    'gtm triggers list --folder-id 123 --folder-name "^Team_" --name "Click" --type click'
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
    "Filter by trigger name (case-insensitive regex; escape special chars like \\[; repeatable)",
    { collect: true }
  )
  .option("--type <type:string>", "Filter by trigger type (exact, case-insensitive; repeatable)", {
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

      const triggers = await fetchFilteredResources(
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
          paginateAll<Trigger>(
            (pageToken) =>
              tagmanager.accounts.containers.workspaces.triggers.list({
                parent,
                pageToken,
              }),
            "trigger"
          )
      );

      output(triggers, format, {
        columns: ["triggerId", "name", "type", "modified"],
        headers: ["Trigger ID", "Name", "Type", "Modified"],
      });
    } catch (err) {
      handleError(err);
    }
  })
  // Get trigger
  .command("get")
  .description(
    "Get details for a specific trigger — provide exactly one of --trigger-id or --name (case-sensitive exact match). Exit codes: 0 found, 2 not found, 1 other/validation error"
  )
  .example("Get by ID", "gtm triggers get --trigger-id 594")
  .example("Get by exact name", 'gtm -q triggers get --name "Scroll Depth" -o json')
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--trigger-id <id:string>", "GTM Trigger ID (mutually exclusive with --name)")
  .option("-n, --name <name:string>", "GTM Trigger name, exact match (mutually exclusive with --trigger-id)")
  .option("-o, --output <format:string>", "Output format (json, table, compact)", {
    default: "table",
  })
  .action(async function (options) {
    try {
      const spec = { idFlagName: "trigger-id", resourceLabel: "Trigger" };
      const target = parseGetCommandArgs(
        this.getRawArgs(),
        { output: options.output, id: options.triggerId, name: options.name },
        spec
      );

      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      const tagmanager = await getTagManagerClient();
      const parent = `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}`;

      const trigger = await fetchResourceForGet<Trigger>(target, spec, {
        getById: async (id) => {
          const response = await tagmanager.accounts.containers.workspaces.triggers.get({
            path: `${parent}/triggers/${id}`,
          });
          return response.data;
        },
        listPage: async (pageToken) => {
          const response = await tagmanager.accounts.containers.workspaces.triggers.list({
            parent,
            pageToken,
          });
          return {
            items: response.data.trigger,
            nextPageToken: response.data.nextPageToken,
          };
        },
      });
      output(trigger, target.format);
    } catch (err) {
      handleError(err);
    }
  })
  // Create trigger
  .command("create")
  .description("Create a new trigger")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("-n, --name <name:string>", "Trigger name", { required: true })
  .option("--type <type:string>", "Trigger type", { required: true })
  .option("--config <config:string>", "Trigger configuration as JSON")
  .option("--config-file <path:string>", "Read trigger configuration from a UTF-8 JSON file")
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
      };

      if (config !== undefined) {
        Object.assign(requestBody, config);
      }

      const response = await tagmanager.accounts.containers.workspaces.triggers.create({
        parent: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}`,
        requestBody,
      });

      success(`Trigger created: ${response.data.triggerId}`);
      output(response.data, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  })
  // Update trigger
  .command("update")
  .description("Update a trigger")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--trigger-id <id:string>", "GTM Trigger ID", { required: true })
  .option("-n, --name <name:string>", "New trigger name")
  .option("--config <config:string>", "Trigger configuration as JSON (merged with existing)")
  .option("--config-file <path:string>", "Read trigger configuration from a UTF-8 JSON file (merged with existing)")
  .option("--fingerprint <fingerprint:string>", "Trigger fingerprint for concurrency control")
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

      // Get current trigger — the GTM update endpoint is a full-resource PUT,
      // so seed the body with the existing resource and overlay user changes on top.
      const current = await tagmanager.accounts.containers.workspaces.triggers.get({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/triggers/${options.triggerId}`,
      });

      const requestBody: Record<string, unknown> = { ...current.data };
      delete requestBody.path;
      delete requestBody.accountId;
      delete requestBody.containerId;
      delete requestBody.workspaceId;
      delete requestBody.triggerId;
      delete requestBody.fingerprint;
      delete requestBody.tagManagerUrl;

      if (options.name) {
        requestBody.name = options.name;
      }
      if (config !== undefined) {
        Object.assign(requestBody, config);
      }

      const response = await tagmanager.accounts.containers.workspaces.triggers.update({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/triggers/${options.triggerId}`,
        fingerprint: options.fingerprint || current.data.fingerprint || undefined,
        requestBody,
      });

      success("Trigger updated successfully");
      output(response.data!, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  })
  // Delete trigger
  .command("delete")
  .description("Delete a trigger")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--trigger-id <id:string>", "GTM Trigger ID", { required: true })
  .option("-f, --force", "Skip confirmation", { default: false })
  .action(async (options) => {
    try {
      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      if (!options.force) {
        console.log("Warning: This will delete the trigger from the workspace.");
        console.log("Use --force to skip this confirmation.");
        Deno.exit(1);
      }

      const tagmanager = await getTagManagerClient();
      await tagmanager.accounts.containers.workspaces.triggers.delete({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/triggers/${options.triggerId}`,
      });

      success(`Trigger ${options.triggerId} deleted successfully`);
    } catch (err) {
      handleError(err);
    }
  })
  // Revert trigger
  .command("revert")
  .description("Revert changes to a trigger in the workspace")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--trigger-id <id:string>", "GTM Trigger ID", { required: true })
  .option("--fingerprint <fingerprint:string>", "Trigger fingerprint for concurrency control")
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
      const response = await tagmanager.accounts.containers.workspaces.triggers.revert({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/triggers/${options.triggerId}`,
        fingerprint: options.fingerprint,
      });

      success("Trigger reverted successfully");
      output(response.data, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  });
