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
# 部署

将任意项目部署到 **EdgeOne Pages**。CLI 执行要求 **>= 1.7.0** 并实际检查功能。[command-reference.md](../edgeone-cli/SKILL.md) 是唯一的登录/工作空间/关联流程；不要在这里维护一套与之竞争的登录流程。

## 部署前

1. 确认用户的部署意图和原始的绝对项目根目录。仅在本地开发或预览并不构成创建/上传云端资源的许可。
2. 在共享流程中检查 CLI 版本与能力，然后在该目录下使用 `account_info` 或 `edgeone whoami --json`。验证生效的身份以及 `.edgeone/project.json` 的项目/工作空间。`edgeone.json` 是构建/应用配置，不是关联关系的证明。
3. 已有项目在全局切换后保留其原有归属。缺少归属工作空间的凭据时，需要进行经授权的定向认证，绝不能通过重新关联来修复登录。显式提供的环境凭据不能绕过身份/归属校验。
4. 新项目需要中立的工作空间选择、一个经确认的有意义的名称以及明确的创建同意。重新关联已有项目需要原始的 `expectedProjectId`、准确的目标和模式；部署前先确认已保存的关联关系。
5. 当兼容的 `deploy_folder` MCP 工具支持该项目时使用它；否则使用原生 Pages CLI。保留原始 `workspacePath`，对已有关联不要传入替换名称，并保留结构化状态/退出码。

## 认证与续接结果

| 结果 | 操作 |
|---|---|
| authenticated false | 经授权的 agent 登录或安全的 CI 环境配置 |
| authenticated null / 查询出错 | 报告验证不可用；不要重新登录或更改目标 |
| `selection_required` | 暂停部署，询问中立的工作空间名称，并在同一目录下恢复原会话 |
| `workspace_confirmation_required` | 自动认证已完成，但用户必须确认业务工作空间；不需要新的登录 |
| `authentication_required` | 为已有项目的归属工作空间确认定向认证 |
| `partial_success` | 认证已完成，但关联关系未验证：检查 `account_info`、重新确认，不要部署或重试创建 |
| 身份与关联关系均已验证 | 继续原本已授权的部署 |

MCP 重连后保留项目的 `continuation` 和会话。仅凭等待链接或退出码 0 并不代表登录/部署成功。`PROJECT_ALREADY_EXISTS`、`PROJECT_NOT_FOUND`、`PROJECT_LOOKUP_FAILED`、`LINK_CANCELLED` 是不同的失败；不要猜测是取消、重命名、更改模式或自动重试创建。

## 原生命令与本地环境变量保护

调用部署前，先查看 `edgeone pages deploy --help`。link 命令的 `--skip-env-sync` 不得传给 deploy，除非 deploy 的帮助信息明确提供了该参数。当前构建版本可能改为提供 `--skip-ai-gateway-sync`：如果存在，请加上它以阻止自动同步 AI Gateway 密钥/环境变量。如果 deploy 帮助信息提供了 `--skip-env-sync`，请按该构建版本的文档使用它来保留本地环境变量。如果可用参数无法保证保留，请停止并说明可能的变更，或在继续前取得明确的目标/环境变量写入授权；不要悄悄更新本地凭据或环境变量。

检查能力并应用适当的保留参数后，基础命令为：

```bash
edgeone pages deploy --json
edgeone pages deploy -e preview --json
```

仅针对已确认工作空间中单独授权的新项目添加 `-n <projectName>`，绝不要用于普通的重新部署或作为冲突的绕过手段。不要臆造 deploy 的 `--workspace` 参数。Agent/无人值守输出使用 `--json`。凭据由 CLI 管理，或安全地注入环境并与区域匹配；绝不读取私有缓存或另行保存 token 文件。

CLI 会检测框架、运行其构建并上传产物。除非项目有要求，否则无需单独构建。初始化、拉取环境变量和部署是相互独立的操作；拉取环境变量需要目标以及覆盖本地文件的同意。

## 解析输出并展示结果

解析结构化记录，同时保留实际的退出状态。即使退出码为 0，`error`/`cancelled` 记录也优先于 stderr 中的警告。只有在拿到有效的 URL、项目 ID 和部署 ID 时才报告成功，然后验证它属于所请求的关联关系。选择、确认或部分结果都不算部署成功。

显著展示实际返回的访问 URL，包括 `eo_token`、`eo_time` 等全部查询参数；绝不要在摘要、表格或预览链接中去掉它们。使用实际的 URL，而不是猜测的域名或占位符。如果提供了 `consoleUrl`，一并展示。如果访问已过期，简要说明实际限制，并在适当时建议使用自定义域名。

## 失败处理

| 错误 | 安全的应对方式 |
|---|---|
| CLI 缺失/版本过旧 | 安装/升级并检查实际能力；若没有兼容版本则停止 |
| 浏览器打开器不可用 | 展示已验证的等待链接并保留回调监听；不要自动回退到 token |
| 身份验证出错 | 说明实际失败原因；不要假定是登出或 token 过期 |
| 切换后工作空间不匹配 | 在不读取密钥的前提下检查是否有环境变量/本地来源覆盖了全局登录；更改来源前先询问 |
| 项目冲突/目标缺失 | 确认预期的工作空间以及已有/新建模式；绝不自动重命名或创建 |
| 查找失败/取消 | 保留实际的结构化错误，不要把两者混为一谈 |
| 关联关系部分成功/未验证 | 在任何进一步部署或创建之前检查/重新确认目标 |
| 构建失败 | 诊断构建日志，不要更改认证或目标 |

面向用户的措辞保持简短、具体。除非用户要求排查问题，否则不要暴露 ID、原始 JSON、缓存路径或重试机制。用户成功完成选择并验证后，继续原任务，不要再额外询问一次“继续”。
