/**
 * 多空间授权端到端联调（测试环境）。需要测试账号至少有两个空间。
 *
 * 用法：npm run e2e:multizone
 *   第一次同意：勾选两个空间（A = E2E_ZONE_A，B = 另一个）
 *   第二次同意：只勾 A —— 验证重新授权后，第一次拿到的 token 立刻访问不到 B
 *
 * 必填环境变量（都是你自己测试账号里的资源，见 .env.example）：
 *   E2E_ZONE_A                                     空间 A
 *   E2E_ROLLBACK_PROJECT / E2E_ROLLBACK_DEPLOYMENT A 里已有的项目和它的一次历史部署，用来补测回滚
 */
import { authorizeInBrowser, callTool, check, exchange, finish, show } from "./e2e-lib.js";

const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`缺少环境变量 ${name}（见 .env.example）`);
  return value;
};
const ZONE_A = required("E2E_ZONE_A");
const ROLLBACK_PROJECT = required("E2E_ROLLBACK_PROJECT");
const ROLLBACK_DEPLOYMENT = required("E2E_ROLLBACK_DEPLOYMENT");

const errorText = (r: { data: unknown }) => JSON.stringify(r.data);

// ---- 第一次授权：两个空间
const first = await exchange(await authorizeInBrowser(`第 1 次：勾选两个空间（含 ${ZONE_A}）`));
check("第 1 次换 token", first.status === 200, first.status === 200 ? undefined : first.body);
if (first.status !== 200) finish();
const access = String(first.body.access_token);

const ws = await callTool(access, "list_workspaces");
const zones = ((ws.data as { items?: { workspaceId: string }[] })?.items ?? []).map((z) => z.workspaceId);
show("list_workspaces", zones);
const zoneB = zones.find((z) => z !== ZONE_A);
check("授权了两个空间且包含 A", zones.length === 2 && zones.includes(ZONE_A) && Boolean(zoneB), zones);
if (!zoneB) finish();

const noZone = await callTool(access, "list_projects");
check("缺少必填 workspaceId → MCP 参数校验拦截", noZone.isError && /workspaceId/.test(errorText(noZone)), noZone.data);

const listA = await callTool(access, "list_projects", { workspaceId: ZONE_A });
const listB = await callTool(access, "list_projects", { workspaceId: zoneB });
check("A 空间可列项目", !listA.isError, listA.isError ? listA.data : undefined);
check("B 空间可列项目", !listB.isError, listB.isError ? listB.data : undefined);

const createdB = await callTool(access, "create_project", {
  workspaceId: zoneB,
  name: `e2e-oauth-b-${Date.now().toString(36)}`,
});
const projectB = (createdB.data as { projectId?: string })?.projectId;
check("在 B 空间建项目", Boolean(projectB), createdB.data);

if (projectB) {
  const crossed = await callTool(access, "list_deployments", { workspaceId: ZONE_A, projectId: projectB });
  check(
    "同账号另一空间的项目：拿 A 的 ZoneId 访问 B 的项目 → 拒绝",
    crossed.isError && /not in the authorized workspace/.test(errorText(crossed)),
    crossed.data,
  );
  const right = await callTool(access, "list_deployments", { workspaceId: zoneB, projectId: projectB });
  check("用 B 的 ZoneId 访问 B 的项目 → 允许", !right.isError, right.isError ? right.data : undefined);
}

const rollback = await callTool(access, "rollback_deployment", {
  workspaceId: ZONE_A,
  projectId: ROLLBACK_PROJECT,
  targetDeploymentId: ROLLBACK_DEPLOYMENT,
});
check("补测：回滚到上一轮的第一次部署", !rollback.isError, rollback.data);

// ---- 第二次授权：只勾 A，同一客户端的授权被整体替换
const second = await exchange(await authorizeInBrowser(`第 2 次：只勾 ${ZONE_A}`));
check("第 2 次换 token", second.status === 200, second.status === 200 ? undefined : second.body);

const wsAfter = await callTool(access, "list_workspaces");
const zonesAfter = ((wsAfter.data as { items?: { workspaceId: string }[] })?.items ?? []).map((z) => z.workspaceId);
check("第 1 次的 token 现在只看到 A", zonesAfter.length === 1 && zonesAfter[0] === ZONE_A, zonesAfter);
const bAfter = await callTool(access, "list_projects", { workspaceId: zoneB });
check(
  "第 1 次的 token 访问 B → 立即被拒（收窄即时生效）",
  bAfter.isError && /not authorized for this workspace/.test(errorText(bAfter)),
  bAfter.data,
);
const aAfter = await callTool(access, "list_projects", { workspaceId: ZONE_A });
check("第 1 次的 token 仍能访问 A", !aAfter.isError, aAfter.isError ? aAfter.data : undefined);

finish();
