/** 运行配置。云函数里来自 context.env，本地开发来自 process.env。 */
export interface Config {
  /** 本 MCP 服务的对外地址，也是 OAuth resource 标识，例如 https://makers-mcp.edgeone.ai */
  publicUrl: string;
  /** 授权服务器 issuer，例如 https://pages-api.edgeone.ai */
  issuer: string;
  /** 平台 API 地址，例如 https://pages-api.edgeone.ai/v1 */
  apiBase: string;
  /** search_guidance 文档兜底的站内搜索入口；不配置时用国际站入口。 */
  docsApiBase: string;
}

export type Env = Record<string, string | undefined>;

/** 国际站站内搜索入口；中国站没有对应的文档入口，暂不提供。 */
export const DEFAULT_DOCS_API_BASE = "https://api.edgeone.ai/common/portal-api";

const websites = new Map([
  ["https://makers-mcp.edgeone.link", "https://makers.edgeone.link"],
  ["https://makers-mcp.edgeone.ai", "https://pages.edgeone.ai"],
]);

/** 仅根据配置的正式站点生成展示信息。图标由本站静态目录提供，不随请求的 Host 变化。 */
export function makersSite(config: Config) {
  const { origin } = new URL(config.publicUrl);
  const websiteUrl = websites.get(origin);
  if (!websiteUrl) return;
  return { title: "EdgeOne Makers", websiteUrl, logoUri: `${origin}/icons/makers.png` };
}

const trimSlash = (value: string): string => value.replace(/\/+$/, "");

export class ConfigurationError extends Error {
  constructor(readonly missing: string[]) {
    super(`缺少环境变量 ${missing.join(", ")}；请配置项目根目录 .env 或 Makers 环境变量后重启服务`);
    this.name = "ConfigurationError";
  }
}

export function loadConfig(env: Env): Config {
  const missing = ["MAKERS_PUBLIC_URL", "MAKERS_ISSUER", "MAKERS_API_BASE"].filter(name => !env[name]?.trim());
  if (missing.length) throw new ConfigurationError(missing);
  const read = (name: string): string => env[name]!.trim();
  return {
    publicUrl: trimSlash(read("MAKERS_PUBLIC_URL")),
    issuer: trimSlash(read("MAKERS_ISSUER")),
    apiBase: read("MAKERS_API_BASE"),
    docsApiBase: env.MAKERS_DOCS_API_BASE?.trim() ? trimSlash(env.MAKERS_DOCS_API_BASE!.trim()) : DEFAULT_DOCS_API_BASE,
  };
}
