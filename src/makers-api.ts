import type { FetchFn } from "./auth.js";

/** /v1 网关拒绝 token（105 token 无效、106 token 过期），需要转成 HTTP 401 让客户端刷新。 */
export const TOKEN_REJECTED_CODES = new Set([105, 106]);

export class TokenRejectedError extends Error {}

export class MakersApiError extends Error {
  constructor(
    message: string,
    readonly code: string | number | undefined,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * 调 pages-api /v1：POST {apiBase}，Bearer token，body {Action, ...}。
 * 响应（notes/api-token.md §7）：成功 {Code:0, Data:{Response:{...}}}；
 * 网关失败 {Code:10x, Message}；后端业务失败 {Code:0, Data:{Response:{Error:{Code,Message}}}}。
 */
export class MakersApi {
  /** 本次请求里是否遇到过 token 被网关拒绝（用于把整次 MCP 响应改成 401）。 */
  tokenRejected = false;

  constructor(
    private readonly apiBase: string,
    private readonly token: string,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  async call(action: string, params: Json = {}): Promise<Json> {
    const response = await this.fetchFn(this.apiBase, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
        "User-Agent": "makers-mcp/0.1.0",
      },
      body: JSON.stringify({ ...params, Action: action }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = (await response.json().catch(() => undefined)) as unknown;
    if (!isRecord(body)) {
      throw new MakersApiError(`平台返回了无法解析的响应（HTTP ${response.status}）`, undefined);
    }
    const code = body.Code;
    if (code !== undefined && code !== null && Number(code) !== 0) {
      if (TOKEN_REJECTED_CODES.has(Number(code))) {
        this.tokenRejected = true;
        throw new TokenRejectedError(String(body.Message ?? "token rejected"));
      }
      throw new MakersApiError(String(body.Message ?? `平台错误 ${code}`), code as number, body.RequestId as string);
    }
    const data = isRecord(body.Data) ? body.Data : {};
    const payload = isRecord(data.Response) ? data.Response : {};
    if (isRecord(payload.Error)) {
      throw new MakersApiError(
        String(payload.Error.Message ?? "平台业务错误"),
        payload.Error.Code as string,
        payload.RequestId as string,
      );
    }
    if (!response.ok) {
      throw new MakersApiError(`平台返回 HTTP ${response.status}`, undefined);
    }
    const { RequestId: _requestId, ...rest } = payload;
    return rest;
  }
}
