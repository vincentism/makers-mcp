/** 运行配置。云函数里来自 context.env，本地开发来自 process.env。 */
export interface Config {
  /** 本 MCP 服务的对外地址，也是 OAuth resource 标识，例如 https://makers-mcp.edgeone.ai */
  publicUrl: string;
  /** 授权服务器 issuer，例如 https://pages-api.edgeone.ai */
  issuer: string;
  /** 平台 API 地址，例如 https://pages-api.edgeone.ai/v1 */
  apiBase: string;
}

export type Env = Record<string, string | undefined>;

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
  };
}
