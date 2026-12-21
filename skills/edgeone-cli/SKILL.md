---
name: edgeone-cli
description: "EdgeOne Pages — command reference guidance"
summary: "EdgeOne Pages command reference"
metadata:
  priority: 5
  pathPatterns: []
  bashPatterns: []
  importPatterns: []
  promptSignals:
    phrases:
      - "edgeone cli"
      - "edgeone pages"
      - "edgeone login"
      - "edgeone.json"
      - "命令行"
      - "edgeone workspace"
      - "workspace"
      - "工作空间"
      - "项目关联"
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
# Command Reference

## CLI execution baseline

All CLI execution requires **>= 1.7.0**. Before the first operation check `edgeone -v` and the actual CLI on PATH. Install/upgrade with `npm install -g edgeone@latest` only when needed; writing code or reading guidance needs no installation. If the configured registry has no compatible release, stop rather than repeatedly installing, switching registries without consent or using an older CLI.

Verify capabilities, not just the version: `login --help` must expose `--interaction`, `--workspace`, `--session`; `whoami --help` must expose `--json`; `edgeone pages link --help` must expose `--mode`, `link_existing`, `create_upload`, `--skip-env-sync`, `--expected-workspace`, `--json`. The current CLI may mark `pages` as a deprecated compatibility alias; this plugin keeps Pages commands and identity, and never assumes another command group has identical flags.

## Login and workspace selection

| Intent | Native command |
|---|---|
| Effective identity | `edgeone whoami --json` |
| Login, unknown target | `edgeone login --interaction agent` |
| Resume pending login | `edgeone login --interaction agent --session <sessionId> --workspace <workspaceId>` |
| Discover available workspaces | `edgeone workspace ls --json` |
| Request neutral choices | `edgeone workspace use --interaction agent` |
| Switch/confirm chosen workspace | `edgeone workspace use <workspaceId> --interaction agent` |
| Resume pending switch | `edgeone workspace use <workspaceId> --interaction agent --session <sessionId>` |
| Switch account, only when requested | `edgeone switch --interaction agent` |
| Logout, only when requested | `edgeone logout` |

Standalone CLI in the original absolute project directory is fully supported. If equivalent MCP tools are available, prefer `account_info`, `edgeone_workspace`, `edgeone_project_link`, `deploy_folder`, passing the original `workspacePath`. An MCP tool must support the requested project and fields; do not route an unsupported Pages operation through Makers merely because the tool exists.

On `selection_required`, pause business actions and show available workspace names neutrally. Never select the first, rank, recommend or preselect a workspace. Keep exact IDs internal. Retain the returned session and exact chosen available ID; resume with the matching command in the original directory. If no session is returned, switch using the selected ID without inventing one. Waiting links/exit 0 do not prove completed authentication; keep the browser callback listener alive until the final result.

**MCP reconnect**: preserve `sessionId`, `workspacePath` and project `continuation`, forwarding original action/scope and confirmed fields. Do not start a new browser login solely because the connection restarted. CLI validates the persisted one-use result; only explicit expiry/consumption/invalidity justifies a new authorized login. Approval can replay commands after partial execution: inspect identity before reusing a potentially consumed session, never combine fresh login and resume into a repeatedly retried script.

**Connector auto** is only bootstrap authentication, not business target consent. On `workspace_confirmation_required`, get neutral choices via `edgeone_workspace action=use` without `workspaceId`, let the user choose, then confirm their exact ID. Do not infer a target from plan, order, current selection or site. Do not repeat login just because the plugin starts. An already-authenticated account switches workspaces with `workspace use`, not repeated login or logout.

Unknown site can be selected on the unified browser page; add `--site china` or `--site global` only for an explicit user choice. Site and workspace are different. Use the normal opener unless a confirmed host owns opening the link; only then use `--no-browser`.

## Identity and credential boundaries

`whoami --json`: authenticated: true = authenticated; authenticated: false = explicitly unauthed; authenticated: null = verification unavailable. Network/service/file verification errors must not cause automatic relogin. Verify the effective workspace in the same directory after switching: environment/project-local credentials can override global state. Obtain consent before correcting the source; never delete credentials to force a switch.

Credentials are CLI-managed or safely injected as `EDGEONE_PAGES_API_TOKEN` with corresponding `EDGEONE_PAGES_API_REGION`. Do not ask for secrets in chat, expose tokens in command arguments, read/copy private credential or session caches, or write a separate token file. Browserless CI uses secure environment injection; a desktop Agent is not necessarily browserless. `--local` is opt-in extra persistence, may also update global state and is not a permission bypass. Save denial is not success: report it, inspect state and obtain recovery approval without changing permissions or disabling the sandbox.

## Project association versus global switching

`.edgeone/project.json` is the association; `edgeone.json` is application configuration. A global switch does not migrate or re-link the project. Ordinary redeployment preserves the original project/workspace; omit replacement names and `projectName`. If the owning workspace has no usable credentials, obtain consent for targeted authentication instead of re-linking to the globally selected space.

- `edgeone_workspace scope=global` (default): list/login/use changes credentials only, not the directory association.
- To change future deployment target, confirm the exact workspace, project name, `link_existing` or separately authorized `create_upload`, and the original project snapshot.
- For a compatible MCP, use `edgeone_workspace action=use scope=project` with `workspaceId`, `projectName`, `mode`, `confirmed=true`, `expectedProjectId` from original `linkedProject.ProjectId` (omit only when unbound). Or authenticate first and use `edgeone_project_link` with the same fields. Preserve returned project continuation across reconnects.
- For native Pages, re-read the non-secret association immediately before linking; stop if it changed since confirmation. Names must start with a letter/digit, use letters/digits/underscore/hyphen, max 100 characters. After authenticating the exact chosen workspace:

```bash
edgeone pages link -n <projectName> --mode link_existing --skip-env-sync --expected-workspace <workspaceId> --json
edgeone pages link -n <projectName> --mode create_upload --skip-env-sync --expected-workspace <workspaceId> --json
```

`link_existing` never creates; `create_upload` requires separate creation consent. Verify saved name/project/workspace against the final result before deployment. Preserve local env files and original cloud project/data. Linking does not deploy, migrate or delete data. Do not edit/delete project.json or copy the directory to bypass its target. Env pull/overwrite is a separate user-approved operation, not part of login, switching or linking.

**`partial_success`**: authentication completed but association was not verified. `projectAssociationStatus=unchanged` confirms only that the original snapshot still matches; `unverified` means association is unknown. Read `account_info` and reconfirm. Do not announce overall success, deploy, roll back credentials or automatically retry creation. Preserve errors: `PROJECT_ALREADY_EXISTS`, `PROJECT_NOT_FOUND`, `PROJECT_LOOKUP_FAILED`, `LINK_CANCELLED` distinguish conflict, missing project, failed query and actual cancellation. Never infer absence from network failure or change modes/names automatically.

## Development, deployment and env

| Action | Command |
|---|---|
| Initialize functions | `edgeone pages init` |
| Dev | `edgeone pages dev` (use only flags confirmed by its help) |
| Ordinary redeployment | `edgeone pages deploy --json` |
| Confirmed new project | `edgeone pages deploy -n <projectName> --json` |
| Preview environment, only if authorized | `edgeone pages deploy -e preview --json` |
| Read env names | `edgeone pages env ls` (do not print secret values) |
| Pull env, after target/overwrite consent | `edgeone pages env pull` |
| Set non-secret env value | `edgeone pages env add <KEY> <VALUE>` |
| Remove env, after authorization | `edgeone pages env rm <KEY>` |

Check each command's help before using non-interactive flags. Link's `--skip-env-sync` is not proof deploy/dev has that option. For deployment env side effects follow the capability checks in the deployment guide. Keep identity/login/link/env/deploy separate to retain exit status; never pipe them into `tail`/`head` or silently retry creation.

Local-only preview is not authorization to create, link or deploy cloud resources. Cloud-backed KV/env needs verified ownership and appropriate credentials; explain prerequisites and obtain any creation/association approval separately. Real data writes/deletes or billable API calls require task authorization. Read the actual dev URL from stdout, never guess a fixed port. A user choice is enough to continue the originally authorized task after verification; do not ask them to say “continue”. Keep messages concise, IDs/session mechanics internal and signed deployment URLs intact.
