/**
 * Makers OAuth + makers-mcp 端到端联调脚本（测试环境，单空间）。
 *
 * 用法：npm run e2e
 *   1. 脚本发起 authorize，打印同意页地址；在已登录 test.edgeone.ai 的浏览器里打开 → 只勾一个空间 → 允许
 *   2. 浏览器回跳本机，脚本用 code + PKCE 换 token
 *   3. 用 access token 调 MCP：建项目、两次部署、查部署与日志、回滚、环境变量、越权
 *   4. refresh 轮换；30 秒内并发刷新放行；超过宽限期的旧 refresh 重放撤销这次登录（session）；code 重放被拒
 *
 * 环境变量见 scripts/e2e-lib.ts（都有测试环境默认值）。多空间见 scripts/e2e-multizone.ts。
 */
import { authorizeInBrowser, callTool, check, exchange, finish, mcp, show, token } from "./e2e-lib.js";

const auth = await authorizeInBrowser("只勾一个空间");
const first = await exchange(auth);
check("code 换 token", first.status === 200, first.status === 200 ? undefined : first.body);
if (first.status !== 200) finish();
const access = String(first.body.access_token);
const refresh = String(first.body.refresh_token);
check("token 是新格式（前缀 + 站点位 + 随机串 + 校验位）", /^mkat_[01][0-9A-Za-z]{49}$/.test(access) && /^mkrt_[01][0-9A-Za-z]{49}$/.test(refresh));

const init = await mcp(access, "initialize", {
  protocolVersion: "2025-11-25",
  capabilities: {},
  clientInfo: { name: "e2e", version: "0" },
});
check("initialize", init.status === 200 && Boolean(init.body?.result), init.body);
const tools = await mcp(access, "tools/list");
show("tools/list", tools.body?.result?.tools?.map((t: { name: string }) => t.name) ?? tools.body);

const ws = await callTool(access, "list_workspaces");
const zones = ((ws.data as { items?: { workspaceId: string }[] })?.items ?? []).map((z) => z.workspaceId);
check("list_workspaces 只返回授权的一个空间", zones.length === 1, zones);
const workspaceId = zones[0] ?? "";
check("指定 workspaceId 能列项目", !(await callTool(access, "list_projects", { workspaceId })).isError);

// ---- 业务工具：建项目 → 两次部署 → 查部署与日志 → 回滚 → 环境变量
const created = await callTool(access, "create_project", { workspaceId, name: `e2e-oauth-${Date.now().toString(36)}` });
const projectId = (created.data as { projectId?: string })?.projectId;
check("create_project", Boolean(projectId), created.data);
if (projectId) {
  const page = (n: number) => ({ type: "inline", files: [{ path: "index.html", content: `<h1>makers oauth e2e #${n}</h1>` }] });
  const d1 = await callTool(access, "deploy", { workspaceId, projectId, target: "production", source: page(1) });
  check("deploy #1", !d1.isError, d1.data);
  const d2 = await callTool(access, "deploy", { workspaceId, projectId, target: "production", source: page(2) });
  check("deploy #2", !d2.isError, d2.data);
  const list = await callTool(access, "list_deployments", { workspaceId, projectId });
  check("list_deployments", !list.isError, list.isError ? list.data : undefined);
  const firstId = (d1.data as { deploymentId?: string })?.deploymentId;
  if (firstId) {
    const log = await callTool(access, "get_deployment_log", { workspaceId, projectId, deploymentId: firstId });
    check("get_deployment_log #1", !log.isError, log.isError ? log.data : undefined);
    const rb = await callTool(access, "rollback_deployment", { workspaceId, projectId, targetDeploymentId: firstId });
    check("rollback_deployment → #1", !rb.isError, rb.data);
  }
  const items = [{ key: "E2E_KEY", value: "v1" }];
  check("set_env_vars", !(await callTool(access, "set_env_vars", { workspaceId, projectId, items })).isError);
  const got = await callTool(access, "list_env_vars", { workspaceId, projectId });
  check("list_env_vars 读到刚设置的值", JSON.stringify(got.data).includes("E2E_KEY"), got.data);
  check("delete_env_vars", !(await callTool(access, "delete_env_vars", { workspaceId, projectId, keys: ["E2E_KEY"] })).isError);
}

// ---- 越权：未授权的空间、不属于授权空间的项目（ef-api PagesAppAuthGuard 拒绝）
const otherZone = await callTool(access, "list_projects", { workspaceId: "zone-not-granted" });
check("越权：未授权空间 → 拒绝", otherZone.isError, otherZone.data);
const otherProject = await callTool(access, "list_deployments", { workspaceId, projectId: "makers-not-mine" });
check("越权：不属于授权空间的项目 → 拒绝", otherProject.isError, otherProject.data);

// ---- refresh 轮换与重放
const second = await token({ grant_type: "refresh_token", refresh_token: refresh });
check("refresh 换新 token", second.status === 200 && Boolean(second.body.access_token), second.body);
const fresh = String(second.body.access_token);
check("新 access token 可用", (await mcp(fresh, "tools/list")).status === 200);
// 30 秒宽限期内再次使用旧 refresh：按并发刷新处理，不算重放（ef-api REFRESH_REUSE_GRACE）
const concurrent = await token({ grant_type: "refresh_token", refresh_token: refresh });
check("宽限期内并发刷新 → 200", concurrent.status === 200, concurrent.body);
await new Promise((r) => setTimeout(r, 31_000));
const reuse = await token({ grant_type: "refresh_token", refresh_token: refresh });
check("超过宽限期的旧 refresh 重放 → invalid_grant", reuse.status === 400 && reuse.body.error === "invalid_grant", reuse.body);
check("重放后这次登录（session）被撤销：新 access token → 401", (await mcp(fresh, "tools/list")).status === 401);
const replay = await exchange(auth);
check("code 重放 → invalid_grant", replay.body.error === "invalid_grant", replay.body);

finish();
