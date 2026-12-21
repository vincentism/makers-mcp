---
name: edgeone-pages-deploy
description: "EdgeOne Pages — deploy guidance"
summary: "EdgeOne Pages deploy"
metadata:
  priority: 7
  pathPatterns: []
  bashPatterns: []
  importPatterns: []
  promptSignals:
    phrases:
      - "deploy"
      - "publish"
      - "ship"
      - "上线"
      - "发布"
      - "部署"
    allOf: []
    anyOf:
      - "edgeone"
      - "pages"
    noneOf:
      - "cloudflare"
      - "vercel"
      - "aws lambda"
      - "netlify"
    minScore: 6
  validate: []
---
# Deployment

Deploy any project to **EdgeOne Pages**. CLI execution requires **>= 1.7.0** and actual feature checks. [command-reference.md](../edgeone-cli/SKILL.md) is the single login/workspace/association flow; do not maintain a competing login procedure here.

## Before deployment

1. Confirm the user's deployment intent and original absolute project root. Merely developing or previewing locally is not permission to create/upload cloud resources.
2. Check CLI version and capabilities in the shared flow, then use `account_info` or `edgeone whoami --json` in that directory. Validate effective identity and `.edgeone/project.json` project/workspace. `edgeone.json` is build/application configuration, not proof of association.
3. Existing projects preserve their original ownership after global switching. Missing owning-workspace credentials require authorized targeted authentication, never re-linking to fix login. Explicit environment credentials do not bypass identity/ownership validation.
4. New projects require neutral workspace selection, a confirmed meaningful name and explicit creation consent. Relinking an existing project requires original `expectedProjectId`, exact target and mode; verify saved association before deployment.
5. Use a compatible `deploy_folder` MCP tool when it supports this project; otherwise use native Pages CLI. Keep original `workspacePath`, omit a replacement name for an existing link and retain structured states/exit status.

## Authentication and continuation results

| Result | Action |
|---|---|
| authenticated false | Authorized agent login or secure CI environment setup |
| authenticated null / query error | Report unavailable verification; do not relogin or change targets |
| `selection_required` | Pause deployment, ask neutral workspace names and resume original session in the same directory |
| `workspace_confirmation_required` | Auto authentication is complete, but user must confirm business workspace; no new login |
| `authentication_required` | Confirm targeted authentication for the existing project's owning workspace |
| `partial_success` | Authentication completed, association unverified: inspect `account_info`, reconfirm, do not deploy or retry creation |
| Verified identity and association | Continue the original authorized deployment |

Preserve project `continuation` and session after MCP reconnect. Waiting links or exit 0 alone do not mean login/deployment succeeded. `PROJECT_ALREADY_EXISTS`, `PROJECT_NOT_FOUND`, `PROJECT_LOOKUP_FAILED`, `LINK_CANCELLED` are different failures; do not guess cancellation, rename, change modes or retry creation automatically.

## Native commands and local env protection

Before invoking deployment, inspect `edgeone pages deploy --help`. The link command's `--skip-env-sync` must not be passed to deploy unless deploy help explicitly exposes it. Current builds may instead expose `--skip-ai-gateway-sync`: if present, add it to prevent automatic AI Gateway key/env synchronization. If deploy help exposes `--skip-env-sync`, use it to preserve local env as documented by that build. If preservation cannot be guaranteed with the available flags, stop and explain the potential change or obtain explicit target/env-write authorization before proceeding; do not silently update local credentials or env.

After checking capabilities and applying the appropriate preservation flag, the base commands are:

```bash
edgeone pages deploy --json
edgeone pages deploy -e preview --json
```

Add `-n <projectName>` only for a separately authorized new project in the confirmed workspace, never for an ordinary redeployment or as a conflict workaround. Do not invent deploy `--workspace` flags. Agent/headless output uses `--json`. Credentials stay CLI-managed or safely injected into environment with matching region; never read private caches or save a separate token file.

The CLI detects the framework, runs its build and uploads output. A separate build is unnecessary unless required by the project. Initialization, env pull and deployment are separate operations; env pull requires target and local-overwrite consent.

## Parse output and present the result

Parse structured records while preserving actual exit status. `error`/`cancelled` records take precedence over warning stderr even if exit 0. Report completed success only with a valid URL, project ID and deployment ID, then verify it belongs to the requested association. A selection, confirmation or partial result is not deployment success.

Show the exact returned access URL prominently, including all query parameters such as `eo_token` and `eo_time`; never strip them in summaries, tables or preview links. Use the actual URL, not a guessed domain or placeholder. Include `consoleUrl` when supplied. If access expires, explain the actual limitation briefly and suggest a custom domain when appropriate.

## Failure handling

| Error | Safe response |
|---|---|
| CLI absent/outdated | Install/upgrade and check actual capabilities; stop if the compatible release is unavailable |
| Browser opener unavailable | Display the validated waiting link and preserve the callback listener; no automatic token fallback |
| Identity verification error | Explain the actual failure; do not assume logout or token expiry |
| Workspace mismatch after switch | Check whether an existing environment/local source overrides global login without reading secrets; ask before changing sources |
| Project conflict/missing target | Confirm intended workspace and existing/new mode; never auto-rename or create |
| Lookup failure/cancellation | Keep the actual structured error and do not conflate the two |
| Partial/unverified association | Inspect/reconfirm the target before any further deployment or creation |
| Build failure | Diagnose the build logs without changing authentication or target |

Keep user-facing wording brief and concrete. Do not expose IDs, raw JSON, cache paths or retry mechanics unless troubleshooting was requested. After successful user selection and verification, continue the original task without asking for an extra “continue”.
