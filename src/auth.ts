import { makersSite, type Config } from "./config.js";

export type FetchFn = typeof fetch;

export const PRM_PATH = "/.well-known/oauth-protected-resource";

/** RFC 9728 受保护资源元数据。 */
export function protectedResourceMetadata(config: Config) {
  const site = makersSite(config);
  return {
    resource: config.publicUrl,
    ...(site && { resource_name: site.title, logo_uri: site.logoUri }),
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
