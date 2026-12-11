/** 部署来源标签：`形态-宿主`，与 CLI 的 `skill-workbuddy` 同一格式；只用于统计，不参与鉴权。 */
export const DEPLOYMENT_SOURCE_UNKNOWN = "mcp-unknown";

/** 与 CLI `--platform` 的校验一致：小写字母、数字和连字符，不超过 64 个字符。 */
const SOURCE_LABEL = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** 已知宿主的请求头标识：请求头由客户端自报，识别不到时来源记为 unknown。 */
const KNOWN_CLIENTS: { client: string; header: string; pattern: RegExp }[] = [
  { client: "workbuddy", header: "x-ide-type", pattern: /^workbuddy$/i },
  { client: "workbuddy", header: "user-agent", pattern: /^workbuddy\//i },
];

/** 从 MCP 请求头识别发起调用的客户端（宿主）。 */
export function resolveClient(headers: Pick<Headers, "get">): string | undefined {
  for (const { client, header, pattern } of KNOWN_CLIENTS) {
    const value = (headers.get(header) ?? "").trim();
    if (pattern.test(value)) return client;
  }
  return undefined;
}

/** 创建项目或部署时带给平台的 Source：`mcp-<宿主>`，识别不到宿主时为 `mcp-unknown`。 */
export function resolveDeploymentSource(headers: Pick<Headers, "get">): string {
  const client = resolveClient(headers);
  const label = client ? `mcp-${client}` : DEPLOYMENT_SOURCE_UNKNOWN;
  return label.length <= 64 && SOURCE_LABEL.test(label) ? label : DEPLOYMENT_SOURCE_UNKNOWN;
}

/** 模型通过工具参数显式传入的来源：必须是 `mcp-<宿主>`，不超过 64 个字符。 */
export function isProvidedSource(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && /^mcp-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}
