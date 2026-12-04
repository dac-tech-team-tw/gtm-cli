/**
 * Variable commands
 */

import { Command } from "@cliffy/command";
import { Folder, getTagManagerClient, paginateAll, Variable } from "../api/mod.ts";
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

export const variablesCommand = new Command()
  .name("variables")
  .description("Manage GTM variables")
  .action(function () {
    this.showHelp();
  })
  // List variables
  .command("list")
  .description("List variables in a workspace (filters are applied client-side after fetching workspace variables)")
  .example(
    "Filter by folder union + name/type intersection",
    'gtm variables list --folder-id 123 --folder-name "^Team_" --name "GA4" --type c'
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
    "Filter by variable name (case-insensitive regex; escape special chars like \\[; repeatable)",
    { collect: true }
  )
  .option("--type <type:string>", "Filter by variable type (exact, case-insensitive; repeatable)", {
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

      const variables = await fetchFilteredResources(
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
          paginateAll<Variable>(
            (pageToken) =>
              tagmanager.accounts.containers.workspaces.variables.list({
                parent,
                pageToken,
              }),
            "variable"
          )
      );

      output(variables, format, {
        columns: ["variableId", "name", "type", "modified"],
        headers: ["Variable ID", "Name", "Type", "Modified"],
      });
    } catch (err) {
      handleError(err);
    }
  })
  // Get variable
  .command("get")
  .description(
    "Get details for a specific variable — provide exactly one of --variable-id or --name (case-sensitive exact match). Exit codes: 0 found, 2 not found, 1 other/validation error"
  )
  .example("Get by ID", "gtm variables get --variable-id 12")
  .example("Get by exact name", 'gtm -q variables get --name "GA4 Measurement ID" -o json')
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--variable-id <id:string>", "GTM Variable ID (mutually exclusive with --name)")
  .option("-n, --name <name:string>", "GTM Variable name, exact match (mutually exclusive with --variable-id)")
  .option("-o, --output <format:string>", "Output format (json, table, compact)", {
    default: "table",
  })
  .action(async function (options) {
    try {
      const spec = { idFlagName: "variable-id", resourceLabel: "Variable" };
      const target = parseGetCommandArgs(
        this.getRawArgs(),
        { output: options.output, id: options.variableId, name: options.name },
        spec
      );

      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      const tagmanager = await getTagManagerClient();
      const parent = `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}`;

      const variable = await fetchResourceForGet<Variable>(target, spec, {
        getById: async (id) => {
          const response = await tagmanager.accounts.containers.workspaces.variables.get({
            path: `${parent}/variables/${id}`,
          });
          return response.data;
        },
        listPage: async (pageToken) => {
          const response = await tagmanager.accounts.containers.workspaces.variables.list({
            parent,
            pageToken,
          });
          return {
            items: response.data.variable,
            nextPageToken: response.data.nextPageToken,
          };
        },
      });
      output(variable, target.format);
    } catch (err) {
      handleError(err);
    }
  })
  // Create variable
  .command("create")
  .description("Create a new variable")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("-n, --name <name:string>", "Variable name", { required: true })
  .option("--type <type:string>", "Variable type", { required: true })
  .option("--config <config:string>", "Variable configuration as JSON")
  .option("--config-file <path:string>", "Read variable configuration from a UTF-8 JSON file")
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

      const response = await tagmanager.accounts.containers.workspaces.variables.create({
        parent: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}`,
        requestBody,
      });

      success(`Variable created: ${response.data.variableId}`);
      output(response.data, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  })
  // Update variable
  .command("update")
  .description("Update a variable")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--variable-id <id:string>", "GTM Variable ID", { required: true })
  .option("-n, --name <name:string>", "New variable name")
  .option("--config <config:string>", "Variable configuration as JSON (merged with existing)")
  .option("--config-file <path:string>", "Read variable configuration from a UTF-8 JSON file (merged with existing)")
  .option("--fingerprint <fingerprint:string>", "Variable fingerprint for concurrency control")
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

      // Get current variable — the GTM update endpoint is a full-resource PUT,
      // so seed the body with the existing resource and overlay user changes on top.
      const current = await tagmanager.accounts.containers.workspaces.variables.get({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/variables/${options.variableId}`,
      });

      const requestBody: Record<string, unknown> = { ...current.data };
      delete requestBody.path;
      delete requestBody.accountId;
      delete requestBody.containerId;
      delete requestBody.workspaceId;
      delete requestBody.variableId;
      delete requestBody.fingerprint;
      delete requestBody.tagManagerUrl;

      if (options.name) {
        requestBody.name = options.name;
      }
      if (config !== undefined) {
        Object.assign(requestBody, config);
      }

      const response = await tagmanager.accounts.containers.workspaces.variables.update({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/variables/${options.variableId}`,
        fingerprint: options.fingerprint || current.data.fingerprint || undefined,
        requestBody,
      });

      success("Variable updated successfully");
      output(response.data!, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  })
  // Delete variable
  .command("delete")
  .description("Delete a variable")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--variable-id <id:string>", "GTM Variable ID", { required: true })
  .option("-f, --force", "Skip confirmation", { default: false })
  .action(async (options) => {
    try {
      const accountId = await getEffectiveValue(options.accountId, "defaultAccountId");
      const containerId = await getEffectiveValue(options.containerId, "defaultContainerId");
      const workspaceId = await getEffectiveValue(options.workspaceId, "defaultWorkspaceId");
      requireOptions({ accountId, containerId, workspaceId }, ["accountId", "containerId", "workspaceId"]);

      if (!options.force) {
        console.log("Warning: This will delete the variable from the workspace.");
        console.log("Use --force to skip this confirmation.");
        Deno.exit(1);
      }

      const tagmanager = await getTagManagerClient();
      await tagmanager.accounts.containers.workspaces.variables.delete({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/variables/${options.variableId}`,
      });

      success(`Variable ${options.variableId} deleted successfully`);
    } catch (err) {
      handleError(err);
    }
  })
  // Revert variable
  .command("revert")
  .description("Revert changes to a variable in the workspace")
  .option("-a, --account-id <id:string>", "GTM Account ID")
  .option("-c, --container-id <id:string>", "GTM Container ID")
  .option("-w, --workspace-id <id:string>", "GTM Workspace ID")
  .option("--variable-id <id:string>", "GTM Variable ID", { required: true })
  .option("--fingerprint <fingerprint:string>", "Variable fingerprint for concurrency control")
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
      const response = await tagmanager.accounts.containers.workspaces.variables.revert({
        path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}/variables/${options.variableId}`,
        fingerprint: options.fingerprint,
      });

      success("Variable reverted successfully");
      output(response.data, options.output as OutputFormat);
    } catch (err) {
      handleError(err);
    }
  });
