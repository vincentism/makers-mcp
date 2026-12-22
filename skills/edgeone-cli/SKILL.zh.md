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
# 命令参考

## CLI 执行基线

所有 CLI 执行均要求 **>= 1.7.0**。首次操作前检查 `edgeone -v` 以及 PATH 上实际的 CLI。仅在需要时通过 `npm install -g edgeone@latest` 安装/升级；编写代码或阅读指引无需安装。若配置的 registry 中没有兼容的发行版，则停止，不要反复安装、未经同意切换 registry 或使用更旧的 CLI。

验证能力，而不只是版本：`login --help` 必须包含 `--interaction`、`--workspace`、`--session`；`whoami --help` 必须包含 `--json`；`edgeone pages link --help` 必须包含 `--mode`、`link_existing`、`create_upload`、`--skip-env-sync`、`--expected-workspace`、`--json`。当前 CLI 可能把 `pages` 标记为已弃用的兼容别名；本插件保留 Pages 命令与身份，绝不假定其他命令组具有相同的参数。

## 登录与工作空间选择

| 意图 | 原生命令 |
|---|---|
| 当前有效身份 | `edgeone whoami --json` |
| 登录，目标未知 | `edgeone login --interaction agent` |
| 恢复待完成的登录 | `edgeone login --interaction agent --session <sessionId> --workspace <workspaceId>` |
| 发现可用工作空间 | `edgeone workspace ls --json` |
| 请求中立选择 | `edgeone workspace use --interaction agent` |
| 切换/确认所选工作空间 | `edgeone workspace use <workspaceId> --interaction agent` |
| 恢复待完成的切换 | `edgeone workspace use <workspaceId> --interaction agent --session <sessionId>` |
| 切换账号，仅在被要求时 | `edgeone switch --interaction agent` |
| 登出，仅在被要求时 | `edgeone logout` |

完全支持在原始绝对项目目录中使用独立 CLI。如果有等效的 MCP 工具可用，优先使用 `account_info`、`edgeone_workspace`、`edgeone_project_link`、`deploy_folder`，并传入原始的 `workspacePath`。MCP 工具必须支持所请求的项目和字段；不要仅仅因为某个工具存在，就把不受支持的 Pages 操作路由到 Makers。

遇到 `selection_required` 时，暂停业务操作，并以中立方式展示可用的工作空间名称。绝不选择第一个、排序、推荐或预选某个工作空间。精确 ID 仅在内部保留。保留返回的会话和用户所选的精确可用 ID；在原始目录中使用匹配的命令恢复。若未返回会话，则使用所选 ID 进行切换，不要凭空编造。等待中的链接/exit 0 并不能证明认证已完成；在得到最终结果之前保持浏览器回调监听器存活。

**MCP 重连**：保留 `sessionId`、`workspacePath` 和项目的 `continuation`，转发原始操作/范围以及已确认的字段。不要仅仅因为连接重启就发起新的浏览器登录。CLI 会校验已持久化的一次性结果；只有明确的过期/已消耗/无效才能构成发起新授权登录的理由。审批后可以在部分执行之后重放命令：在复用可能已被消耗的会话之前先检查身份，绝不要把全新登录与恢复组合成一个反复重试的脚本。

**Connector auto** 仅用于引导认证，不是业务目标授权。遇到 `workspace_confirmation_required` 时，通过不带 `workspaceId` 的 `edgeone_workspace action=use` 获取中立选项，让用户选择，然后确认其精确 ID。不要从计划、顺序、当前选择或站点推断目标。不要仅仅因为插件启动就重复登录。已完成认证的账号应通过 `workspace use` 切换工作空间，而不是重复登录或登出。

未知站点可在统一的浏览器页面上选择；只有在用户明确选择时才添加 `--site china` 或 `--site global`。站点与工作空间是不同的概念。使用常规的打开方式，除非已确认由某个宿主负责打开链接；只有此时才使用 `--no-browser`。

## 身份与凭据边界

`whoami --json`：authenticated: true = 已认证；authenticated: false = 明确未认证；authenticated: null = 无法完成验证。网络/服务/文件验证错误绝不能导致自动重新登录。切换后在同一目录中验证实际生效的工作空间：环境/项目级凭据可能会覆盖全局状态。在修正来源之前先取得同意；绝不要为了强制切换而删除凭据。

凭据由 CLI 管理，或以 `EDGEONE_PAGES_API_TOKEN` 及对应的 `EDGEONE_PAGES_API_REGION` 安全注入。不要在聊天中索要密钥、在命令参数中暴露 token、读取/复制私有凭据或会话缓存，或写入单独的 token 文件。无浏览器的 CI 使用安全的环境注入；桌面 Agent 不一定是无浏览器环境。`--local` 是可选的额外持久化，也可能更新全局状态，并非绕过权限的手段。保存被拒绝不等于成功：如实报告，检查状态，并在不更改权限或不禁用沙箱的前提下取得恢复授权。

## 项目关联与全局切换

`.edgeone/project.json` 是关联关系；`edgeone.json` 是应用配置。全局切换不会迁移或重新关联项目。普通重新部署会保留原项目/工作空间；省略替换名称和 `projectName`。如果所属工作空间没有可用凭据，应取得针对性认证的同意，而不是重新关联到全局选中的空间。

- `edgeone_workspace scope=global`（默认）：list/login/use 仅更改凭据，不更改目录关联。
- 若要更改未来的部署目标，需确认精确的工作空间、项目名称、`link_existing` 或单独授权的 `create_upload`，以及原始项目快照。
- 对于兼容的 MCP，使用 `edgeone_workspace action=use scope=project`，传入 `workspaceId`、`projectName`、`mode`、`confirmed=true`、来自原始 `linkedProject.ProjectId` 的 `expectedProjectId`（仅在未绑定时省略）。或者先认证，再使用带相同字段的 `edgeone_project_link`。在重连之间保留返回的项目 continuation。
- 对于原生 Pages，在关联之前立即重新读取非机密的关联信息；如果自确认以来发生了变化则停止。名称必须以字母/数字开头，使用字母/数字/下划线/连字符，最多 100 个字符。在认证到精确所选的工作空间之后：

```bash
edgeone pages link -n <projectName> --mode link_existing --skip-env-sync --expected-workspace <workspaceId> --json
edgeone pages link -n <projectName> --mode create_upload --skip-env-sync --expected-workspace <workspaceId> --json
```

`link_existing` 绝不创建；`create_upload` 需要单独的创建授权。在部署之前，根据最终结果核对已保存的名称/项目/工作空间。保留本地环境变量文件和原始云端项目/数据。关联不会部署、迁移或删除数据。不要编辑/删除 project.json 或复制目录来绕过其目标。环境变量拉取/覆盖是单独的、需用户批准的操作，不属于登录、切换或关联的一部分。

**`partial_success`**：认证已完成，但关联未经验证。`projectAssociationStatus=unchanged` 仅确认原始快照仍然匹配；`unverified` 表示关联状态未知。读取 `account_info` 并重新确认。不要宣布整体成功、不要部署、不要回滚凭据或自动重试创建。保留错误信息：`PROJECT_ALREADY_EXISTS`、`PROJECT_NOT_FOUND`、`PROJECT_LOOKUP_FAILED`、`LINK_CANCELLED` 分别区分冲突、项目缺失、查询失败和实际取消。绝不要从网络失败推断为不存在，或自动更改模式/名称。

## 开发、部署与环境变量

| 操作 | 命令 |
|---|---|
| 初始化函数 | `edgeone pages init` |
| 开发 | `edgeone pages dev`（仅使用其 help 中确认存在的参数） |
| 普通重新部署 | `edgeone pages deploy --json` |
| 已确认的新项目 | `edgeone pages deploy -n <projectName> --json` |
| 预览环境，仅在获得授权时 | `edgeone pages deploy -e preview --json` |
| 读取环境变量名 | `edgeone pages env ls`（不要打印机密值） |
| 拉取环境变量，在取得目标/覆盖同意之后 | `edgeone pages env pull` |
| 设置非机密环境变量值 | `edgeone pages env add <KEY> <VALUE>` |
| 删除环境变量，在获得授权之后 | `edgeone pages env rm <KEY>` |

在使用非交互参数之前，检查每个命令的 help。link 的 `--skip-env-sync` 并不能证明 deploy/dev 也有该选项。关于部署的环境变量副作用，请遵循部署指南中的能力检查。保持身份/登录/关联/环境变量/部署彼此独立，以保留退出状态；绝不要把它们通过管道传给 `tail`/`head`，或静默重试创建。

仅本地预览不等于获得创建、关联或部署云资源的授权。云端支持的 KV/环境变量需要经过验证的归属和相应凭据；说明前置条件，并单独取得任何创建/关联的批准。真实的数据写入/删除或计费的 API 调用需要任务授权。从 stdout 读取实际的开发 URL，绝不猜测固定端口。验证之后，用户的选择足以继续最初授权的任务；不要要求用户说“继续”。保持消息简洁，ID/会话机制仅在内部保留，签名后的部署 URL 保持完整。
