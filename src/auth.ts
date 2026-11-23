import type { Config } from "./config.js";

export type FetchFn = typeof fetch;

export const PRM_PATH = "/.well-known/oauth-protected-resource";

/** RFC 9728 受保护资源元数据。 */
export function protectedResourceMetadata(config: Config) {
  return {
    resource: config.publicUrl,
    authorization_servers: [config.issuer],
    scopes_supported: ["workspaces"],
    bearer_methods_supported: ["header"],
  };
}

/** RFC 9728 §3：元数据地址 = 资源的 origin + /.well-known/oauth-protected-resource + 资源路径。 */
export function resourceMetadataUrl(config: Config): string {
  const url = new URL(config.publicUrl);
  const path = url.pathname === "/" ? "" : url.pathname;
  return `${url.origin}${PRM_PATH}${path}`;
}

/** 无 token / token 无效时的 401，客户端据 resource_metadata 发起 OAuth。 */
export function unauthorized(config: Config, description = "Authorization required"): Response {
  const challenge = `Bearer resource_metadata="${resourceMetadataUrl(config)}", error="invalid_token", error_description="${description}"`;
  return new Response(JSON.stringify({ error: "invalid_token", error_description: description }), {
    status: 401,
    headers: { "Content-Type": "application/json", "WWW-Authenticate": challenge },
  });
}

export function bearerToken(request: Request): string | undefined {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1];
}

export interface TokenInfo {
  token: string;
  clientId: string;
  subject: string;
  scopes: string[];
  expiresAt?: number;
}

export class IntrospectionUnavailableError extends Error {}

const sameResource = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/**
 * RFC 7662 introspection。返回 undefined 表示 token 无效（含 aud 不是本服务）。
 * 授权服务器不可用时抛 IntrospectionUnavailableError，调用方返回 503，不让客户端误以为要重新授权。
 */
export async function introspect(
  token: string,
  config: Config,
  fetchFn: FetchFn = fetch,
): Promise<TokenInfo | undefined> {
  const basic = Buffer.from(`${config.introspectClientId}:${config.introspectClientSecret}`).toString("base64");
  let response: Response;
  try {
    response = await fetchFn(`${config.issuer}/oauth/introspect`, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({ token, token_type_hint: "access_token" }).toString(),
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    throw new IntrospectionUnavailableError(error instanceof Error ? error.message : String(error));
  }
  if (!response.ok) {
    throw new IntrospectionUnavailableError(`introspection HTTP ${response.status}`);
  }
  const body = (await response.json().catch(() => undefined)) as Record<string, unknown> | undefined;
  if (!body || body.active !== true) return undefined;
  const aud = body.aud;
  const audiences = Array.isArray(aud) ? aud.map(String) : typeof aud === "string" ? [aud] : [];
  if (audiences.length > 0 && !audiences.some((a) => sameResource(a, config.publicUrl))) return undefined;
  return {
    token,
    clientId: String(body.client_id ?? ""),
    subject: String(body.sub ?? ""),
    scopes: typeof body.scope === "string" ? body.scope.split(/\s+/).filter(Boolean) : [],
    ...(typeof body.exp === "number" ? { expiresAt: body.exp } : {}),
  };
}
