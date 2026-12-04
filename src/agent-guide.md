# AI Agent Guide to gtm CLI

## Table of Contents
1. [Quick Start](#quick-start)
2. [Core Concepts](#core-concepts)
3. [Configuration Management](#configuration-management)
4. [Common Workflows](#common-workflows)
5. [Variables](#variables)
6. [Triggers](#triggers)
7. [Tags](#tags)
8. [Custom Templates](#custom-templates)
9. [Performance Optimization](#performance-optimization)
10. [Troubleshooting](#troubleshooting)
11. [Complete Examples](#complete-examples)

---

## Quick Start

### Initial Setup
```bash
# Authenticate
gtm auth login

# List accounts to get IDs
gtm accounts list

# List containers for an account
gtm containers list --account-id 123456

# List workspaces
gtm workspaces list --account-id 123456 --container-id 789012

# Set defaults to avoid repeating IDs
gtm config set defaultAccountId 123456
gtm config set defaultContainerId 789012
gtm config set defaultWorkspaceId 2
```

### Verify Configuration
```bash
gtm config get
```

---

## Core Concepts

### Resource Structure
```
Account
└── Container
    └── Workspace
        ├── Tags
        ├── Triggers
        ├── Variables
        ├── Templates
        └── Folders
```

### ID Types
- **Account ID**: Numeric (e.g., `2596355618`)
- **Container ID**: Numeric (e.g., `240161374`)
- **Workspace ID**: Numeric (e.g., `2`)
- **Tag/Trigger/Variable ID**: Numeric, auto-assigned sequentially

### Output Formats
```bash
# Table (default, human-readable)
gtm tags list

# JSON (for programmatic parsing)
gtm tags list -o json

# Compact (minimal output)
gtm tags list -o compact
```

---

## Configuration Management

### Essential Commands
```bash
# View current config
gtm config get

# Set defaults (recommended for AI agents)
gtm config set defaultAccountId YOUR_ACCOUNT_ID
gtm config set defaultContainerId YOUR_CONTAINER_ID
gtm config set defaultWorkspaceId YOUR_WORKSPACE_ID
gtm config set readOnly true      # Optional: lock CLI to read-only mode (true|false)
# For programmatic JSON parsing on commands with format selection (list/get/diff/etc.), pass `-q -o json` explicitly.
# Note: on `gtm export`, `-o <file>` specifies a file path (omit `-o` to write snapshot JSON to stdout).

# Get specific config value
gtm config get defaultAccountId
```

### Best Practice for AI Agents
**Always set defaults at the start of your session** to avoid repetitive `--account-id`, `--container-id`, `--workspace-id` flags.

---

## Common Workflows

### 1. Discovery & Inspection

#### List & Filter Resources
```bash
# List tags (table shows local Modified time; JSON derives `modified` when `fingerprint` is valid)
# Note: filtering is applied client-side after fetching the workspace's resources of that kind.
gtm tags list

# Filter by folder ID/name (union), name regex, type, or modified time (local midnight, inclusive;
# items without a valid fingerprint are excluded by --modified-since)
gtm tags list --folder-id 123 --folder-id 456
gtm tags list --folder-name "^Team_" --name "GA4-Click" --type gaawe
gtm tags list --modified-since 2026-11-23

# List entities inside a folder (default table; -o compact saves agent context)
# If the first folders.entities call returns a non-quota 403/404 and folders.get succeeds,
# falls back to listing workspace resources of the selected --kind(s) filtered by parentFolderId.
gtm folders entities --folder-id 123
gtm folders entities --folder-id 123 --kind tag,trigger --modified-since 2026-11-23
gtm folders entities --folder-id 123 -o compact

# Get a specific resource — provide exactly one of ID or --name (case-sensitive exact match).
# Exit codes: 0 found, 2 not found (HTTP 404 by ID or no exact match by name), 1 other/validation error.
gtm tags get --tag-id 5
gtm -q tags get --name "[XX]GA4-Click-Apply CTA" -o json
gtm -q variables get --name "GA4 Measurement ID" -o json

# List triggers, variables, and custom templates
gtm triggers list
gtm variables list
gtm templates list
```

#### Read-Only Auditing, Snapshots & Diff
```bash
# Enforce read-only mode (blocks mutating GTM operations with exit code 1; only blocks mutations, not reads).
# Precedence: --read-only > GTM_READ_ONLY (1|true|0|false; 0/false overrides config) > config readOnly (true|false).
# Empty or invalid GTM_READ_ONLY fails closed with exit code 1 even when --read-only is passed.
GTM_READ_ONLY=1 gtm tags list --folder-id 123

# Export audit snapshot (reads workspace folders/tags/triggers/variables/built-in variables and filters client-side;
# includes cross-folder and built-in referenced trigger summaries in referencedTriggers)
gtm --read-only export --folder-id 123 --folder-id 456 -o snapshot-2026-12.json

# Offline diff between two audit snapshots (exits 0 on success even with differences; exits 1 on file/parse/arg error).
# Note: --include-metadata only includes per-resource volatile fields; top-level source/scope/exportedAt are not compared.
gtm diff snapshot-2026-11.json snapshot-2026-12.json
gtm diff snapshot-2026-11.json snapshot-2026-12.json -o compact
gtm diff snapshot-2026-11.json snapshot-2026-12.json -o json

# Debug HTTP method/URL/status and non-2xx error body on stderr (tokens redacted; or GTM_DEBUG=1|true)
gtm -v folders entities --folder-id 123
```

#### Inspect Existing Resources
```bash
# Get full tag details (including configuration)
gtm tags get --tag-id 27 -o json

# This shows the exact structure needed for creating similar tags
```

**AI Agent Tip**: Always inspect an existing resource before creating a similar one to understand the exact parameter structure.

### 2. Creating Resources in Parallel

**Critical for Performance**: The CLI supports parallel operations. Use multiple commands in a single message when operations are independent.

```bash
# Save each event's trigger configuration in its own JSON file first.
gtm triggers create --name "CE - event1" --type CUSTOM_EVENT --config-file event1.json &
gtm triggers create --name "CE - event2" --type CUSTOM_EVENT --config-file event2.json &
gtm triggers create --name "CE - event3" --type CUSTOM_EVENT --config-file event3.json &
wait
```

### 3. Working with JSON Configurations

Write JSON to a UTF-8 file with your file-writing tool, then pass its path. This avoids shell escaping and command-line length limits. UTF-8 BOMs are accepted.

In Windows PowerShell 5.1, use `Set-Content -Encoding UTF8` to write payload files. The default `Set-Content` encoding and `>` redirection can produce non-UTF-8 files.

Use `--config-file` for resource configuration, `--container-access-file` for the JSON array of container permissions, and `--template-data-file` for raw `.tpl` content. Do not combine a file flag with its inline counterpart.

Save as `currency.json`:

```json
{
  "parameter": [
    {
      "type": "TEMPLATE",
      "key": "name",
      "value": "ecommerce.currency"
    }
  ]
}
```

```bash
gtm variables create --name "DLV - Currency" --type v --config-file currency.json
```

---

## Variables

### Variable Types
| Type | Description | Example Use Case |
|------|-------------|------------------|
| `c` | Constant | Pixel IDs, API keys |
| `v` | Data Layer Variable | ecommerce.currency |
| `jsm` | Custom JavaScript | Data transformations |
| `u` | URL Variable | Page path, hostname |
| `k` | 1st Party Cookie | User preferences |

### Creating Variables

#### Constant Variable

Save as `pixel-id.json`:

```json
{
    "parameter": [
      {
        "type": "TEMPLATE",
        "key": "value",
        "value": "1234567890123456"
      }
    ]
}
```

```bash
gtm variables create --name "Meta Pixel ID" --type c --config-file pixel-id.json
```

#### Data Layer Variable

Save as `dlv-currency.json`:

```json
{
    "parameter": [
      {
        "type": "INTEGER",
        "key": "dataLayerVersion",
        "value": "2"
      },
      {
        "type": "BOOLEAN",
        "key": "setDefaultValue",
        "value": "false"
      },
      {
        "type": "TEMPLATE",
        "key": "name",
        "value": "ecommerce.currency"
      }
    ]
}
```

```bash
gtm variables create --name "DLV - ecommerce.currency" --type v --config-file dlv-currency.json
```

#### Custom JavaScript Variable

Save as `content-ids.json`:

```json
{
  "parameter": [
    {
      "type": "TEMPLATE",
      "key": "javascript",
      "value": "function() {\n  var items = {{DLV - ecommerce.items}};\n  if (!items || !Array.isArray(items)) return [];\n  \n  return items.map(function(item) {\n    return item.item_id || '';\n  });\n}"
    }
  ]
}
```

```bash
gtm variables create --name "CJS - Meta Pixel Content IDs" --type jsm --config-file content-ids.json
```

### Common Variable Patterns

#### GA4 Ecommerce Variables
```bash
# Save one JSON configuration per variable before running.
gtm variables create --name "DLV - ecommerce.currency" --type v --config-file dlv-currency.json &
gtm variables create --name "DLV - ecommerce.value" --type v --config-file dlv-value.json &
gtm variables create --name "DLV - ecommerce.items" --type v --config-file dlv-items.json &
gtm variables create --name "DLV - ecommerce.transaction_id" --type v --config-file dlv-transaction-id.json &
wait
```

---

## Triggers

### Trigger Types
| Type | Description | Common Use |
|------|-------------|------------|
| `PAGEVIEW` | Page View | All Pages, specific URLs |
| `CUSTOM_EVENT` | Custom Event | dataLayer events |
| `CLICK` | Click | Button clicks, link clicks |
| `FORM_SUBMISSION` | Form Submit | Form tracking |
| `WINDOW_LOADED` | Window Loaded | Delayed initialization |

### Creating Triggers

#### All Pages Trigger
```bash
gtm triggers create --name "All Pages" --type PAGEVIEW
```

#### Custom Event Trigger

Save as `purchase.json`:

```json
{
    "customEventFilter": [
      {
        "type": "EQUALS",
        "parameter": [
          {
            "type": "TEMPLATE",
            "key": "arg0",
            "value": "{{_event}}"
          },
          {
            "type": "TEMPLATE",
            "key": "arg1",
            "value": "purchase"
          }
        ]
      }
    ]
}
```

```bash
gtm triggers create --name "CE - purchase" --type CUSTOM_EVENT --config-file purchase.json
```

**Critical**: Custom event triggers MUST use `{{_event}}` as `arg0`, not a custom variable.

### Bulk Creating GA4 Ecommerce Triggers
```bash
# Save one JSON configuration per event, using purchase.json above as the pattern.
for event in view_item add_to_cart begin_checkout purchase add_payment_info; do
  gtm triggers create \
    --name "CE - ${event}" \
    --type CUSTOM_EVENT \
    --config-file "${event}.json" &
done
wait
```

---

## Tags

### Tag Types
| Type | Description | Example |
|------|-------------|---------|
| `html` | Custom HTML | Pixels, scripts |
| `cvt_{containerId}_{templateId}` | Custom Template | Community templates |
| `ua` | Universal Analytics | UA tags (legacy) |
| `gaawe` | GA4 Config/Event | GA4 tracking |

### Creating Tags

#### Custom HTML Tag

Save as `custom-pixel.json`:

```json
{
    "parameter": [
      {
        "type": "TEMPLATE",
        "key": "html",
        "value": "<script>console.log(\"Hello\");</script>"
      },
      {
        "type": "BOOLEAN",
        "key": "supportDocumentWrite",
        "value": "false"
      }
    ]
}
```

```bash
gtm tags create --name "Custom Pixel" --type html --firing-trigger-id 20 --config-file custom-pixel.json
```

#### Custom Template Tag (CRITICAL)

**Discovery**: Custom template tags use the format `cvt_{containerId}_{templateId}`

```bash
# Step 1: Find your template ID
gtm templates list

# Output example:
# Template ID: 26
# Name: Facebook Pixel
```

Save as `meta-pixel-base.json`:

```json
{
    "parameter": [
      {
        "type": "TEMPLATE",
        "key": "pixelIds",
        "value": "{{Meta Pixel ID}}"
      },
      {
        "type": "TEMPLATE",
        "key": "inheritEventName",
        "value": "override"
      },
      {
        "type": "TEMPLATE",
        "key": "eventName",
        "value": "standard"
      },
      {
        "type": "TEMPLATE",
        "key": "eventNameStandard",
        "value": "PageView"
      }
    ]
}
```

```bash
# Step 2: Create tag using cvt_{containerId}_{templateId}.
# Here, 240161374 is the container ID and 26 is the template ID.
gtm tags create --name "Meta Pixel - Base" --type cvt_240161374_26 --firing-trigger-id 20 --config-file meta-pixel-base.json
```

**How to Discover Template Type Format**:
1. Ask user to create a sample tag in GTM UI using the template
2. Inspect the tag: `gtm tags get --tag-id SAMPLE_TAG_ID -o json`
3. Look at the `"type"` field - it will show the correct format
4. Use that format for all subsequent tag creations

### Tag Management

#### Multiple Firing Triggers
```bash
gtm tags create \
  --name "Multi-Trigger Tag" \
  --type html \
  --firing-trigger-id 20,21,22 \
  --config-file custom-pixel.json
```

#### Blocking Triggers
```bash
gtm tags create \
  --name "Blocked Tag" \
  --type html \
  --firing-trigger-id 20 \
  --blocking-trigger-id 25 \
  --config-file custom-pixel.json
```

#### Delete Tags
```bash
# With confirmation
gtm tags delete --tag-id 27

# Skip confirmation (for automation)
gtm tags delete --tag-id 27 --force
```

---

## Custom Templates

### Importing Templates

#### From File
```bash
# Download template file
curl -fsSL "https://raw.githubusercontent.com/facebookarchive/GoogleTagManager-WebTemplate-For-FacebookPixel/refs/heads/main/template.tpl" -o "Facebook Pixel.tpl"

# Create a custom template from the local file (not a Gallery import).
gtm templates create --name "Facebook Pixel" --template-data-file "Facebook Pixel.tpl"
```

#### Listing Templates
```bash
gtm templates list

# Get template details
gtm templates get --template-id 26 -o json
```

### Using Custom Templates

**Critical Pattern**:
1. Import template → Get template ID
2. Note container ID from config
3. Use format: `cvt_{containerId}_{templateId}` as tag type

```bash
# Example workflow
TEMPLATE_ID=$(gtm templates list -o json | jq -r '.[0].templateId')
CONTAINER_ID=$(gtm config get defaultContainerId | awk '{print $NF}')
TAG_TYPE="cvt_${CONTAINER_ID}_${TEMPLATE_ID}"

gtm tags create \
  --name "Template Tag" \
  --type "$TAG_TYPE" \
  --firing-trigger-id 20 \
  --config-file meta-pixel-base.json
```

---

## Performance Optimization

### 1. Set Defaults First
```bash
# Do this at session start
gtm config set defaultAccountId 123456
gtm config set defaultContainerId 789012
gtm config set defaultWorkspaceId 2
```

**Impact**: Eliminates 3 parameters from every command, reducing token usage and command length.

### 2. Parallel Operations

**Rule**: If operations are independent, run them in parallel.

```bash
# Good: Parallel execution (prepare each configuration file first).
gtm variables create --name "Var1" --type c --config-file var1.json &
gtm variables create --name "Var2" --type c --config-file var2.json &
gtm variables create --name "Var3" --type c --config-file var3.json &
wait

# Bad: Sequential execution
gtm variables create --name "Var1" --type c --config-file var1.json
gtm variables create --name "Var2" --type c --config-file var2.json
gtm variables create --name "Var3" --type c --config-file var3.json
```

**When NOT to parallelize**:
- When one resource depends on another's ID
- When order matters (rare in GTM)

### 3. Use JSON Output for Parsing
```bash
# Instead of parsing table output
gtm tags list -o json | jq -r '.[].tagId'

# Get specific field
gtm tags get --tag-id 27 -o json | jq -r '.type'
```

### 4. Batch Similar Operations

Use loops and parallel execution:
```bash
# Create multiple similar triggers from previously saved event configuration files.
events=("view_item" "add_to_cart" "begin_checkout" "purchase")
for event in "${events[@]}"; do
  gtm triggers create \
    --name "CE - ${event}" \
    --type CUSTOM_EVENT \
    --config-file "${event}.json" &
done
wait
```

---

## Troubleshooting

### Common Errors and Solutions

#### 1. "Unknown entity type (template public ID: ...)"
**Problem**: Incorrect tag type for custom template
**Solution**: Use format `cvt_{containerId}_{templateId}`

```bash
# Wrong
gtm tags create --type "cvt_26" ...

# Wrong
gtm tags create --type "26" ...

# Correct
gtm tags create --type "cvt_240161374_26" ...
```

#### 2. "Custom-event trigger must have exactly one custom-event filter"
**Problem**: Missing or malformed customEventFilter
**Solution**: Include proper customEventFilter structure

```bash
# Correct structure
{
  "customEventFilter": [
    {
      "type": "EQUALS",
      "parameter": [
        {"type": "TEMPLATE", "key": "arg0", "value": "{{_event}}"},
        {"type": "TEMPLATE", "key": "arg1", "value": "event_name"}
      ]
    }
  ]
}
```

#### 3. "The value must not be empty"
**Problem**: Empty parameter value in config
**Solution**: Ensure all parameter values are provided

```bash
# Wrong
{"type": "TEMPLATE", "key": "value", "value": ""}

# Correct
{"type": "TEMPLATE", "key": "value", "value": "actual_value"}
```

#### 4. "Tag references an unknown trigger"
**Problem**: Trigger ID doesn't exist
**Solution**: List triggers first to get correct IDs

```bash
# Get trigger IDs
gtm triggers list

# Use correct ID
gtm tags create --firing-trigger-id CORRECT_ID ...
```

#### 5. "Bad escaped character in JSON"
**Problem**: The shell changed quotes or backslashes in inline JSON.
**Solution**: Write valid JSON to a UTF-8 file and pass `--config-file path/to/config.json`. Do not substitute the file contents back into the command line.

### Debugging Workflow

```bash
# 1. Verify configuration
gtm config get

# 2. List existing resources to understand structure
gtm tags get --tag-id WORKING_TAG_ID -o json

# 3. Test with the pixel-id.json example above
gtm variables create --name "Test" --type c --config-file pixel-id.json

# 4. Check output format
gtm tags list -o json | jq '.'

# 5. Verify IDs exist
gtm triggers list | grep "Trigger ID"
```

---

## Complete Examples

### Example 1: GA4 Ecommerce Setup with Meta Pixel

Save `pixel-id.json` and the `dlv-*.json` files as described under Variables. Save a configuration file for each custom event as described under Triggers. Start with `meta-pixel-base.json` from the custom template tag example. To enable data layer mapping and advanced matching, add `enableDataLayerMapping` and `enableEdvancedMatching` as BOOLEAN parameters with value `"true"`. Save the following as `meta-pixel-event.json`:

```json
{
  "parameter": [
    {"type": "TEMPLATE", "key": "pixelIds", "value": "{{Meta Pixel ID}}"},
    {"type": "TEMPLATE", "key": "inheritEventName", "value": "inherit"},
    {"type": "BOOLEAN", "key": "enableDataLayerMapping", "value": "true"},
    {"type": "BOOLEAN", "key": "enableEdvancedMatching", "value": "true"}
  ]
}
```

```bash
#!/bin/bash

# 1. Setup
gtm config set defaultAccountId 2596355618
gtm config set defaultContainerId 240161374
gtm config set defaultWorkspaceId 2

# 2. Create constant variable for Pixel ID (set the actual ID in pixel-id.json)
gtm variables create --name "Meta Pixel ID" --type c --config-file pixel-id.json

# 3. Create data layer variables in parallel
gtm variables create --name "DLV - ecommerce.currency" --type v \
  --config-file dlv-currency.json &

gtm variables create --name "DLV - ecommerce.value" --type v \
  --config-file dlv-value.json &

gtm variables create --name "DLV - ecommerce.items" --type v \
  --config-file dlv-items.json &

wait

# 4. Create triggers in parallel
for event in view_item add_to_cart begin_checkout purchase; do
  gtm triggers create \
    --name "CE - ${event}" \
    --type CUSTOM_EVENT \
    --config-file "${event}.json" &
done

# Create PageView trigger
gtm triggers create --name "All Pages" --type PAGEVIEW &

wait

# 5. Import Meta Pixel template
curl -fsSL "https://raw.githubusercontent.com/facebookarchive/GoogleTagManager-WebTemplate-For-FacebookPixel/refs/heads/main/template.tpl" -o "Facebook Pixel.tpl"
gtm templates create --name "Facebook Pixel" --template-data-file "Facebook Pixel.tpl"

# 6. Get template ID and create tag type
TEMPLATE_ID=$(gtm templates list -o json | jq -r '.[0].templateId')
CONTAINER_ID=240161374
TAG_TYPE="cvt_${CONTAINER_ID}_${TEMPLATE_ID}"

# 7. Get trigger IDs
ALL_PAGES_ID=$(gtm triggers list -o json | jq -r '.[] | select(.name=="All Pages") | .triggerId')
VIEW_ITEM_ID=$(gtm triggers list -o json | jq -r '.[] | select(.name=="CE - view_item") | .triggerId')
ADD_TO_CART_ID=$(gtm triggers list -o json | jq -r '.[] | select(.name=="CE - add_to_cart") | .triggerId')
BEGIN_CHECKOUT_ID=$(gtm triggers list -o json | jq -r '.[] | select(.name=="CE - begin_checkout") | .triggerId')
PURCHASE_ID=$(gtm triggers list -o json | jq -r '.[] | select(.name=="CE - purchase") | .triggerId')

# 8. Create tags from the saved configurations
gtm tags create \
  --name "Meta Pixel - Base (PageView)" \
  --type "$TAG_TYPE" \
  --firing-trigger-id "$ALL_PAGES_ID" \
  --config-file meta-pixel-base.json

# Create event tags in parallel
gtm tags create --name "Meta Pixel - ViewContent" --type "$TAG_TYPE" \
  --firing-trigger-id "$VIEW_ITEM_ID" --config-file meta-pixel-event.json &

gtm tags create --name "Meta Pixel - AddToCart" --type "$TAG_TYPE" \
  --firing-trigger-id "$ADD_TO_CART_ID" --config-file meta-pixel-event.json &

gtm tags create --name "Meta Pixel - InitiateCheckout" --type "$TAG_TYPE" \
  --firing-trigger-id "$BEGIN_CHECKOUT_ID" --config-file meta-pixel-event.json &

gtm tags create --name "Meta Pixel - Purchase" --type "$TAG_TYPE" \
  --firing-trigger-id "$PURCHASE_ID" --config-file meta-pixel-event.json &

wait

echo "✓ Meta Pixel implementation complete!"
```

### Example 2: Inspecting and Cloning Configuration

```bash
#!/bin/bash

# Scenario: Clone an existing tag to a new trigger

# 1. Get existing tag configuration
SOURCE_TAG_ID=27
gtm tags get --tag-id $SOURCE_TAG_ID -o json > /tmp/source_tag.json

# 2. Extract type and parameters
TAG_TYPE=$(jq -r '.type' /tmp/source_tag.json)
jq '{parameter: .parameter}' /tmp/source_tag.json > /tmp/tag_config.json

# 3. Create new tag with same config, different trigger
NEW_TRIGGER_ID=30

gtm tags create \
  --name "Cloned Tag" \
  --type "$TAG_TYPE" \
  --firing-trigger-id "$NEW_TRIGGER_ID" \
  --config-file /tmp/tag_config.json

echo "✓ Tag cloned successfully"
```

### Example 3: Bulk Update Variable Values

```bash
#!/bin/bash

# Scenario: Update Pixel ID across all tags

OLD_PIXEL_ID="1234567890"
NEW_PIXEL_ID="9876543210"

# 1. Get all tags using the old Pixel ID
gtm tags list -o json | \
  jq -r --arg old "$OLD_PIXEL_ID" '.[] | select(.parameter[]?.value == $old) | .tagId' | \
  while read tag_id; do
    echo "Updating tag $tag_id"

    # Get current config
    gtm tags get --tag-id "$tag_id" -o json > /tmp/tag_${tag_id}.json

    # Update parameter value
    jq --arg new "$NEW_PIXEL_ID" \
      '(.parameter[] | select(.key == "pixelIds") | .value) = $new' \
      /tmp/tag_${tag_id}.json > /tmp/tag_${tag_id}_updated.json

    # Update tag (would need update command - not shown in original CLI)
    # This is a conceptual example
  done
```

---

## Best Practices for AI Agents

### 1. Always Inspect Before Creating
```bash
# Before creating similar resource, inspect an example
gtm tags get --tag-id EXAMPLE_ID -o json
```

### 2. Use Descriptive Naming Conventions
```bash
# Good naming patterns
"DLV - ecommerce.currency"  # Data Layer Variable
"CJS - Format Items"         # Custom JavaScript
"CE - purchase"              # Custom Event trigger
"Meta Pixel - Purchase"      # Tag name
```

### 3. Validate IDs Exist
```bash
# Before using an ID, verify it exists (exit 0 = found, 2 = not found, 1 = other error)
TRIGGER_ID=20
gtm triggers get --trigger-id "$TRIGGER_ID" >/dev/null 2>&1
rc=$?
if [ "$rc" -eq 0 ]; then
  echo "Trigger exists"
elif [ "$rc" -eq 2 ]; then
  echo "Trigger not found"
  exit 2
else
  echo "Failed to check trigger (exit $rc)"
  exit "$rc"
fi
```

### 4. Handle Errors Gracefully
```bash
# Check exit codes
if gtm tags create --name "Test" --type html --config-file custom-pixel.json 2>/tmp/error.log; then
  echo "Success"
else
  echo "Failed:"
  cat /tmp/error.log
fi
```

### 5. Document Your Work
```bash
# Add comments in scripts
# Purpose: Create GA4 ecommerce triggers for checkout funnel
# Events: view_item, add_to_cart, begin_checkout, purchase
# References: https://developers.google.com/analytics/devguides/collection/ga4/ecommerce
```

### 6. Test with Simple Cases First
```bash
# Create one example with the pixel-id.json file before bulk operations
gtm variables create --name "Test Var" --type c --config-file pixel-id.json

# If successful, proceed with bulk
```

### 7. Use Version Control
```bash
# Export configurations for backup
gtm tags list -o json > tags_backup_$(date +%Y%m%d).json
gtm triggers list -o json > triggers_backup_$(date +%Y%m%d).json
gtm variables list -o json > variables_backup_$(date +%Y%m%d).json
```

---

## Quick Reference Card

### Essential Commands
```bash
# Setup
gtm auth login
gtm config set defaultAccountId ID
gtm config set defaultContainerId ID
gtm config set defaultWorkspaceId ID

# List
gtm accounts list
gtm containers list
gtm workspaces list
gtm tags list
gtm triggers list
gtm variables list
gtm templates list

# Get Details
gtm tags get --tag-id ID -o json
gtm triggers get --trigger-id ID -o json
gtm variables get --variable-id ID -o json

# Create
gtm variables create --name "Name" --type TYPE --config-file variable.json
gtm triggers create --name "Name" --type TYPE --config-file trigger.json
gtm tags create --name "Name" --type TYPE --firing-trigger-id ID --config-file tag.json
gtm templates create --name "Name" --template-data-file template.tpl

# Delete
gtm tags delete --tag-id ID --force
gtm triggers delete --trigger-id ID --force
gtm variables delete --variable-id ID --force
```

### Common Patterns
```bash
# Parallel execution
command1 & command2 & command3 & wait

# JSON config from file
--config-file config.json

# Custom template tag type
--type "cvt_{containerId}_{templateId}"

# Extract ID from JSON
ID=$(gtm resources list -o json | jq -r '.[0].resourceId')
```

### Variable Types
- `c` = Constant
- `v` = Data Layer Variable
- `jsm` = Custom JavaScript
- `u` = URL Variable
- `k` = 1st Party Cookie

### Trigger Types
- `PAGEVIEW` = Page View
- `CUSTOM_EVENT` = Custom Event
- `CLICK` = Click
- `FORM_SUBMISSION` = Form Submit
- `WINDOW_LOADED` = Window Loaded