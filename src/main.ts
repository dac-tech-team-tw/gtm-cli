/**
 * GTM CLI - Command-line interface for Google Tag Manager
 *
 * A full-featured CLI tool for managing Google Tag Manager resources.
 * Supports all GTM API operations including tags, triggers, variables,
 * containers, workspaces, and more.
 */

import { Command } from "@cliffy/command";
import { APP_DESCRIPTION, APP_NAME, APP_VERSION } from "./config/constants.ts";
import {
  authCommand,
  configCommand,
  accountsCommand,
  containersCommand,
  workspacesCommand,
  tagsCommand,
  triggersCommand,
  variablesCommand,
  foldersCommand,
  versionsCommand,
  versionHeadersCommand,
  environmentsCommand,
  builtInVariablesCommand,
  clientsCommand,
  templatesCommand,
  transformationsCommand,
  zonesCommand,
  destinationsCommand,
  gtagConfigsCommand,
  userPermissionsCommand,
  upgradeCommand,
  agentCommand,
  exportCommand,
  diffCommand,
} from "./commands/mod.ts";
import {
  printBanner,
  checkForUpdate,
  getUpgradeCommand,
  setVerbose,
  handleError,
  assertWritableCommand,
  needsReadOnlyEnforcement,
  resolveCommandPathFromArgs,
  resolveReadOnlyState,
  setReadOnlyState,
  type CommandTreeNode,
} from "./utils/mod.ts";
import { loadConfig } from "./config/store.ts";

// ANSI colors
const YELLOW = "\x1b[33m";
const CYAN = "\x1b[36m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

/**
 * Show update hint if a new version is available
 * Runs asynchronously to not block startup
 */
async function showUpdateHint(quiet: boolean): Promise<void> {
  if (quiet) return;

  try {
    const { updateAvailable, latestVersion, currentVersion } = await checkForUpdate();

    if (updateAvailable && latestVersion) {
      console.log("");
      console.log(`${YELLOW}💡 Update available: ${latestVersion} (current: ${currentVersion})${RESET}`);
      console.log(`   Run ${CYAN}${getUpgradeCommand()}${RESET} to update.`);
      console.log("");
    }
  } catch {
    // Silently ignore update check failures
  }
}

// Create main command
const main = new Command()
  .name(APP_NAME)
  .version(APP_VERSION)
  .description(APP_DESCRIPTION)
  .throwErrors()
  .meta("Maintainer", "dac-tech-team-tw")
  .meta("License", "MIT")
  .example("Login to GTM", "gtm auth login")
  .example("List accounts", "gtm accounts list")
  .example("List containers", "gtm containers list --account-id 123456")
  .example("List tags", "gtm tags list --folder-id 123 --modified-since 2026-11-23")
  .example("Get tag by name", 'gtm -q tags get --name "GA4-Click" -o json')
  .example("Create tag", 'gtm tags create --name "My Tag" --type html --config-file tag.json')
  .example("Export & diff", "gtm --read-only export --folder-id 123 -o snap.json && gtm diff old.json snap.json")
  .example("Setup defaults", "gtm config setup")
  .example("Publish version", "gtm versions publish --version-id 42")
  .example("Upgrade CLI", "gtm upgrade")
  .example("AI agent guide", "gtm agent guide")
  // Global options
  .globalOption("-q, --quiet", "Suppress non-essential output")
  .globalOption(
    "-v, --verbose",
    "Log HTTP method/URL/status and non-2xx error body to stderr, tokens redacted (or GTM_DEBUG=1|true)",
    {
      value: (val: boolean) => {
        setVerbose(val);
        return val;
      },
    }
  )
  .globalOption(
    "--read-only",
    "Block mutating GTM API operations with exit code 1 (precedence: --read-only > GTM_READ_ONLY=1|true|0|false > config readOnly; invalid/empty env fails closed)"
  )
  .globalOption("--no-color", "Disable colored output")
  .globalAction(async function (options) {
    const commandPath = resolveCommandPathFromArgs(
      this as unknown as CommandTreeNode,
      this.getRawArgs()
    );

    if (!needsReadOnlyEnforcement(commandPath)) {
      return;
    }

    const config = await loadConfig();
    const state = resolveReadOnlyState({
      cliFlag: options.readOnly === true,
      envValue: Deno.env.get("GTM_READ_ONLY"),
      configValue: config.readOnly,
    });
    setReadOnlyState(state);
    assertWritableCommand(commandPath, state);
  })
  // Default action shows banner and help
  .action(function (options) {
    if (!options.quiet) {
      printBanner(options.color !== false);
    }
    this.showHelp();
    // Show AI agent hint
    console.log("");
    console.log(`${DIM}🤖 AI/LLM agents: Run ${RESET}${CYAN}gtm agent guide${RESET}${DIM} for a comprehensive usage guide.${RESET}`);
    console.log("");
  })
  // Authentication commands
  .command("auth", authCommand)
  // Configuration commands
  .command("config", configCommand)
  // Account commands
  .command("accounts", accountsCommand)
  // Container commands
  .command("containers", containersCommand)
  // Workspace commands
  .command("workspaces", workspacesCommand)
  // Tag commands
  .command("tags", tagsCommand)
  // Trigger commands
  .command("triggers", triggersCommand)
  // Variable commands
  .command("variables", variablesCommand)
  // Folder commands
  .command("folders", foldersCommand)
  // Version commands
  .command("versions", versionsCommand)
  // Version header commands
  .command("version-headers", versionHeadersCommand)
  // Environment commands
  .command("environments", environmentsCommand)
  // Built-in variable commands
  .command("built-in-variables", builtInVariablesCommand)
  // Client commands (sGTM)
  .command("clients", clientsCommand)
  // Template commands
  .command("templates", templatesCommand)
  // Transformation commands
  .command("transformations", transformationsCommand)
  // Zone commands
  .command("zones", zonesCommand)
  // Destination commands
  .command("destinations", destinationsCommand)
  // Gtag config commands
  .command("gtag-configs", gtagConfigsCommand)
  // User permission commands
  .command("user-permissions", userPermissionsCommand)
  // Upgrade command
  .command("upgrade", upgradeCommand)
  // Agent resources (for AI/LLM integration)
  .command("agent", agentCommand)
  // Audit snapshot export & offline diff
  .command("export", exportCommand)
  .command("diff", diffCommand);

// Run CLI
if (import.meta.main) {
  // Parse args to get quiet flag for update hint
  const quietFlag = Deno.args.includes("-q") || Deno.args.includes("--quiet");
  const topCommand = resolveCommandPathFromArgs(
    main as unknown as CommandTreeNode,
    Deno.args
  )[0];
  const skipUpdateHint =
    topCommand === "upgrade" || topCommand === "diff" || topCommand === "export";

  try {
    await main.parse(Deno.args);
  } catch (err) {
    // Normalize Cliffy ValidationError (which otherwise exits with code 2) to exit code 1
    // so exit code 2 is reserved exclusively for NotFoundError.
    handleError(err);
  }

  // Show update hint after command completes (skip for upgrade, offline diff, and JSON export)
  if (!skipUpdateHint) {
    await showUpdateHint(quietFlag);
  }
}

export { main };
