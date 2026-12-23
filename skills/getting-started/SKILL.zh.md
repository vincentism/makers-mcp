---
name: getting-started
description: "EdgeOne Makers over MCP — sign in, choose a workspace, create a project, deploy and verify, without the CLI"
summary: "EdgeOne Makers MCP 入门：授权、项目、部署与环境变量"
metadata:
  priority: 7
  promptSignals:
    phrases:
      - "deploy"
      - "publish"
      - "ship"
      - "上线"
      - "发布"
      - "部署"
      - "create project"
      - "创建项目"
      - "新建项目"
      - "workspace"
      - "空间"
      - "environment variable"
      - "env var"
      - "环境变量"
      - "rollback"
      - "回滚"
      - "mcp"
      - "authorize"
      - "authorization"
      - "授权"
      - "登录"
      - "login"
      - "sign in"
    allOf: []
    anyOf: []
    noneOf: []
    minScore: 6
---
# EdgeOne Makers MCP 入门

本 MCP 直接管理 EdgeOne Makers 的项目和部署。你不需要 EdgeOne CLI，也不要让用户去安装它：凡是涉及账号、项目或部署的操作，都通过 MCP 工具完成。

## 本 MCP 的工作方式

- 用户在浏览器中登录一次，并选择要授权的工作空间。凭据由 MCP 保存；绝不要索要 token，也不要把 token 写进配置或代码。
- 每次调用都要通过 `workspaceId` 以及（对于项目类工具）`projectId` 指明目标。请从 `list_workspaces` 和 `list_projects` 获取它们；绝不要猜测，也不要复用其它对话中的值。
- 每个结果都封装在统一的信封结构中。`ok: false` 表示调用失败，`error.nextAction` 会告诉你接下来该做什么；`warnings` 列出非致命的提示，例如某个链接无法签名。
- 如果响应返回 HTTP 401，表示授权已过期。请让用户重新授权；不要重复同一次调用。

## 登录并选择工作空间

1. 客户端连接时会打开一个浏览器窗口。用户登录 EdgeOne Makers 并选择要授权的工作空间。
2. 调用 `list_workspaces` 查看本次授权覆盖了哪些工作空间。每一项都包含 `workspaceId`、`name`，以及在平台提供时的 `status`。
3. 如果 `status` 不是 `Normal`，或者用户想要的工作空间不在列表中，请让用户在 EdgeOne Makers 控制台中检查该工作空间，或者在重新授权时勾选该工作空间。不要反复重试。
4. 在创建新项目之前，先使用该 `workspaceId` 调用 `list_projects` 查找已有项目。

中国站和国际站的账号相互独立。具体使用哪一个由客户端中配置的 MCP 地址决定，你不需要在每次调用时进行选择。

## 创建项目

调用 `create_project`，传入：

- `workspaceId`（必填）
- `name`（1–54 个字符）
- `area`（可选）：`mainland`、`overseas` 或 `global`。除非用户要求特定的加速区域，否则请省略。
- `platform`（可选）：你当前运行所在的客户端，格式为 `mcp-<host>`，仅用于统计。

结果中包含新项目的 `projectId`。创建项目不会部署任何内容；接下来请调用 `deploy`。基于 Git 仓库构建的项目无法通过本 MCP 创建——请引导用户前往控制台操作。

## 部署文件

调用 `deploy`，传入：

- `workspaceId`、`projectId`
- `target`：`preview` 或 `production`。迭代过程中使用 `preview`。只有在用户明确要求发布时才使用 `production`。
- `source`：`{ "type": "inline", "files": [{ "path": "index.html", "content": "..." }] }`
  - `path` 相对于项目根目录。绝对路径、`..`、反斜杠和控制字符都会被拒绝。
  - 文本文件原样放入 `content`。二进制文件使用 `"encoding": "base64"`。
  - 每次调用最多 1000 个文件，且整个请求必须保持在约 6 MB 以内。

结果中包含 `url`，即打开本次部署的链接。对于预览环境，它是本次部署自身的地址；对于生产环境，它是项目的地址。请原样保留返回的完整 `url`——某些项目的链接包含访问参数，缺少这些参数时页面会返回 401。

如果项目超过 inline 的大小限制，请使用 `prepare_upload`，在客户端自身环境中通过 HTTP `PUT` 把 zip 包上传到返回的地址，然后调用 `complete_upload`。如果客户端无法访问公网地址或无法执行 `PUT`，请退而使用 `deploy` 并减少文件数量或缩小文件体积，或者引导用户前往控制台。

本 MCP 没有本地开发服务器。要查看改动效果，请使用 `target: "preview"` 再次部署并打开新的 `url`。

## 验证部署

- `list_deployments` 返回项目的部署列表，最新的在前，其中包含 `status` 以及可直接打开的 `previewUrl`。对于链接需要访问参数的项目，已失效的部署没有链接。
- 如果部署失败，`get_deployment_log` 会返回构建日志的地址。
- 函数内部的运行时错误无法通过本 MCP 获取；请在 EdgeOne Makers 控制台中查看。

## 环境变量

- `list_env_vars` 返回项目的变量名。
- `set_env_vars` 用于新增或修改变量。变量值不能为空；要删除变量，请使用 `delete_env_vars`。
- 函数在内部通过 `context.env` 读取变量，绝不要通过 `process.env` 或 `os.environ`。
- 变量只有在重新部署后才会生效：修改变量后请再次调用 `deploy`。

不要把密钥值放进你部署的文件中，也不要把密钥值复述给用户。

## 回滚

`rollback_deployment` 会把生产版本切换回更早的部署。传入 `workspaceId`、`projectId` 以及目标部署的 `deploymentId`。只有在生产环境部署成功且仍然有效的部署才能用于回滚；预览部署和已失效的部署会被拒绝。操作完成后请在控制台中确认结果。

## 限制以及何时使用控制台

对于本 MCP 未提供的功能，请使用 EdgeOne Makers 控制台：

- 基于 Git 仓库创建项目，或查看构建日志和运行时日志
- 创建并绑定 KV 命名空间，以及管理数据库
- 自定义域名和证书
- 账号、团队和工作空间设置

关于如何编写代码本身，请阅读对应的 skill：`node-functions`、`python-functions`、`go-functions`、`edge-functions`、`middleware`、`kv-storage` 和 `recipes`。使用 `search_guidance` 工具进行搜索，并通过 `makers://skill/<name>` 阅读完整的 skill。
