/** 运行配置。云函数里来自 context.env，本地开发来自 process.env。 */
export interface Config {
  /** 本 MCP 服务的对外地址，也是 OAuth resource 标识，例如 https://makers-mcp.edgeone.ai */
  publicUrl: string;
  /** 授权服务器 issuer，例如 https://pages-api.edgeone.ai */
  issuer: string;
  /** 平台 API 地址，例如 https://pages-api.edgeone.ai/v1 */
  apiBase: string;
  introspectClientId: string;
  introspectClientSecret: string;
}

export type Env = Record<string, string | undefined>;

const trimSlash = (value: string): string => value.replace(/\/+$/, "");

export function loadConfig(env: Env): Config {
  const read = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`缺少环境变量 ${name}`);
    return value;
  };
  return {
    publicUrl: trimSlash(read("MAKERS_PUBLIC_URL")),
    issuer: trimSlash(read("MAKERS_ISSUER")),
    apiBase: read("MAKERS_API_BASE"),
    introspectClientId: read("MAKERS_INTROSPECT_CLIENT_ID"),
    introspectClientSecret: read("MAKERS_INTROSPECT_CLIENT_SECRET"),
  };
}
