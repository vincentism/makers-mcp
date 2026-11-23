import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { deployFiles, type Uploader } from "./deploy.js";
import { MakersApiError, MakersApiUnavailableError, TokenRejectedError, type MakersApi } from "./makers-api.js";

const workspaceId = z
  .string()
  .optional()
  .describe("工作空间 ID（ZoneId）。只授权了一个空间时可不填；授权了多个时必填，先调 list_workspaces 查看。");
const projectId = z.string().describe("项目 ID");

type Json = Record<string, unknown>;

const ok = (data: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
});

const fail = (error: unknown): CallToolResult => {
  const message =
    error instanceof MakersApiError
      ? `${error.message}${error.code !== undefined ? `（Code: ${error.code}）` : ""}${error.requestId ? ` RequestId: ${error.requestId}` : ""}`
      : error instanceof Error
        ? error.message
        : String(error);
  return { isError: true, content: [{ type: "text", text: message }] };
};

/** workspace_id → body.ZoneId；不填时不传，由平台按授权空间补齐或报错。 */
export const zoneParams = (zone?: string): Json => (zone ? { ZoneId: zone } : {});

const run = async (fn: () => Promise<unknown>): Promise<CallToolResult> => {
  try {
    return ok(await fn());
  } catch (error) {
    // token 被网关拒绝或平台不可用时交给外层：整次响应分别改成 401 / 503。
    if (error instanceof TokenRejectedError || error instanceof MakersApiUnavailableError) throw error;
    return fail(error);
  }
};

const envVars = z.array(z.object({ key: z.string().min(1), value: z.string() }));

export interface ToolOptions {
  /** 验票时已经拿到的授权空间列表，list_workspaces 直接复用，避免同一请求里重复查询。 */
  authorizedZones: Record<string, unknown>;
  upload?: Uploader;
}

export function registerTools(server: McpServer, api: MakersApi, options: ToolOptions): void {
  server.registerTool(
    "list_workspaces",
    {
      description: "列出本次授权可以访问的 Makers 工作空间。",
      annotations: { readOnlyHint: true },
    },
    () => run(async () => options.authorizedZones),
  );

  server.registerTool(
    "list_projects",
    {
      description: "列出工作空间里的项目。",
      inputSchema: {
        workspace_id: workspaceId,
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      run(() =>
        api.call("DescribePagesProjects", {
          ...zoneParams(args.workspace_id),
          Offset: args.offset ?? 0,
          Limit: args.limit ?? 20,
        }),
      ),
  );

  server.registerTool(
    "create_project",
    {
      description: "在工作空间里新建一个直传（Upload）项目，之后用 deploy 上传文件部署。",
      inputSchema: {
        workspace_id: workspaceId,
        name: z.string().min(1).describe("项目名"),
        area: z.enum(["mainland", "overseas", "global"]).optional().describe("加速区域"),
      },
    },
    (args) =>
      run(() =>
        api.call("CreatePagesProject", {
          ...zoneParams(args.workspace_id),
          Name: args.name,
          Provider: "Upload",
          Channel: "Custom",
          Source: "mcp",
          ...(args.area ? { Area: args.area } : {}),
        }),
      ),
  );

  server.registerTool(
    "list_deployments",
    {
      description: "列出项目的部署记录（按创建时间倒序）。",
      inputSchema: {
        workspace_id: workspaceId,
        project_id: projectId,
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      run(() =>
        api.call("DescribePagesDeployments", {
          ...zoneParams(args.workspace_id),
          ProjectId: args.project_id,
          Offset: args.offset ?? 0,
          Limit: args.limit ?? 20,
          OrderBy: "CreatedOn",
          OrderType: "Desc",
        }),
      ),
  );

  server.registerTool(
    "get_deployment_log",
    {
      description: "获取某次部署的构建日志下载地址。",
      inputSchema: { workspace_id: workspaceId, project_id: projectId, deployment_id: z.string() },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      run(() =>
        api.call("DescribePagesDeploymentLog", {
          ...zoneParams(args.workspace_id),
          ProjectId: args.project_id,
          DeploymentId: args.deployment_id,
        }),
      ),
  );

  server.registerTool(
    "deploy",
    {
      description:
        "把文件直接上传部署到项目（仅限直传项目）。适合静态站点或小体积产物；整个请求不能超过约 6 MB。二进制文件用 base64。",
      inputSchema: {
        workspace_id: workspaceId,
        project_id: projectId,
        env: z.enum(["Production", "Preview"]).optional().describe("默认 Production"),
        files: z
          .array(
            z.object({
              path: z.string().min(1).describe("相对路径，例如 index.html"),
              content: z.string(),
              encoding: z.enum(["utf8", "base64"]).optional(),
            }),
          )
          .min(1),
      },
    },
    (args) =>
      run(() =>
        deployFiles(
          api,
          {
            ...(args.workspace_id ? { zoneId: args.workspace_id } : {}),
            projectId: args.project_id,
            env: args.env ?? "Production",
            files: args.files,
          },
          options.upload,
        ),
      ),
  );

  server.registerTool(
    "rollback_deployment",
    {
      description: "把项目的线上版本切回指定的历史部署。",
      inputSchema: { workspace_id: workspaceId, project_id: projectId, deployment_id: z.string() },
      annotations: { destructiveHint: true },
    },
    (args) =>
      run(() =>
        api.call("RevertPagesDeployment", {
          ...zoneParams(args.workspace_id),
          ProjectId: args.project_id,
          DeploymentId: args.deployment_id,
        }),
      ),
  );

  server.registerTool(
    "get_env_vars",
    {
      description: "查看项目的环境变量。",
      inputSchema: { workspace_id: workspaceId, project_id: projectId },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      run(() =>
        api.call("DescribePagesProjectEnvs", { ...zoneParams(args.workspace_id), ProjectId: args.project_id }),
      ),
  );

  server.registerTool(
    "set_env_vars",
    {
      description: "新增或修改项目的环境变量（按 key 覆盖）。",
      inputSchema: { workspace_id: workspaceId, project_id: projectId, env_vars: envVars.min(1) },
    },
    (args) =>
      run(() =>
        api.call("ModifyPagesProjectEnvs", {
          ...zoneParams(args.workspace_id),
          ProjectId: args.project_id,
          EnvVars: args.env_vars.map((v) => ({ Key: v.key, Value: v.value })),
        }),
      ),
  );

  server.registerTool(
    "delete_env_vars",
    {
      description: "删除项目的环境变量。",
      inputSchema: { workspace_id: workspaceId, project_id: projectId, keys: z.array(z.string().min(1)).min(1) },
      annotations: { destructiveHint: true },
    },
    (args) =>
      run(() =>
        api.call("DeletePagesProjectEnvs", {
          ...zoneParams(args.workspace_id),
          ProjectId: args.project_id,
          EnvVars: args.keys.map((key) => ({ Key: key, Value: "_" })),
        }),
      ),
  );
}
