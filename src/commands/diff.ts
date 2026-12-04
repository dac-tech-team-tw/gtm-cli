/**
 * Diff command - offline comparison of two audit snapshot files created by `gtm export`
 */

import { Command } from "@cliffy/command";
import { handleError, output } from "../utils/mod.ts";
import {
  diffSnapshots,
  flattenDiffRows,
  parseDiffCommandArgs,
  parseSnapshotJson,
  type SnapshotDocument,
} from "../utils/snapshot.ts";

async function readSnapshotFile(filePath: string): Promise<SnapshotDocument> {
  let bytes: Uint8Array;
  try {
    bytes = await Deno.readFile(filePath);
  } catch (err) {
    if (err instanceof Deno.errors.NotFound) {
      throw new Error(`Snapshot file not found: ${JSON.stringify(filePath)}`);
    }
    throw err;
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`Snapshot file ${JSON.stringify(filePath)} is not valid UTF-8.`);
  }

  return parseSnapshotJson(text, filePath);
}

export const diffCommand = new Command()
  .name("diff")
  .description(
    "Offline comparison of two GTM audit snapshots created by `gtm export` (exits 0 on successful comparison even when differences exist; exits 1 on file/parse/argument errors)"
  )
  .example("Compare two snapshots", "gtm diff snapshot-2026-11.json snapshot-2026-12.json")
  .example("Output diff as JSON", "gtm diff before.json after.json -o json")
  .example("Minimal output for AI agents", "gtm diff before.json after.json -o compact")
  .arguments("<before:string> <after:string>")
  .option(
    "--include-metadata",
    "Include per-resource volatile metadata fields (fingerprint, modified, path, tagManagerUrl, accountId, containerId, workspaceId); top-level source/scope/exportedAt are not compared",
    {
      default: false,
    },
  )
  .option("-o, --output <format:string>", "Output format (json, table, compact)", {
    default: "table",
  })
  .action(async function (options, beforePath: string, afterPath: string) {
    try {
      const { format, includeMetadata } = parseDiffCommandArgs(this.getRawArgs(), {
        output: options.output,
        includeMetadata: options.includeMetadata,
      });

      const [beforeDoc, afterDoc] = await Promise.all([
        readSnapshotFile(beforePath),
        readSnapshotFile(afterPath),
      ]);

      const diff = diffSnapshots(beforeDoc, afterDoc, { includeMetadata });

      if (format === "json") {
        console.log(JSON.stringify(diff, null, 2));
        return;
      }

      const rows = flattenDiffRows(diff);
      if (format === "compact") {
        for (const row of rows) {
          console.log(`${row.status}\t${row.entity}\t${row.id}\t${row.name}\t${row.changes}`);
        }
        return;
      }

      if (rows.length === 0) {
        console.log("No differences found.");
        return;
      }

      output(rows, "table", {
        columns: ["status", "entity", "id", "name", "changes"],
        headers: ["Status", "Entity", "ID", "Name", "Changes"],
      });
    } catch (err) {
      handleError(err);
    }
  });
