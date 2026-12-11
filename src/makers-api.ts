import { DEPLOYMENT_SOURCE_UNKNOWN } from "./source.js";

export type FetchFn = typeof fetch;

/** 网关 `/v1` 拒绝 token：105 无效、106 过期、108 缺失。客户端应据此重新授权或刷新。 */
export const TOKEN_REJECTED_CODES = new Set([105, 106, 108]);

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

/** 平台不可用（网络失败、HTTP 5xx、响应无法解析）：调用方按 503 处理，不要误判成 token 失效。 */
export class MakersApiUnavailableError extends Error {}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * 调 pages-api /v1：POST {apiBase}，Bearer token，body {Action, ...}。
 * 响应形态（鉴权在 trtc-cgi，rtc-portal-platform 仓库 feature/cgi 分支 packages/trtc-cgi）：
 *   - 成功：{Code:0, Data:{Response:{...,RequestId}}}
 *   - 网关拒绝：{Code:105|106|108, Message}（trtc-cgi src/config/APITokenErrorCode.js → errorDefine.js）
 *   - 业务错误：{Code:0, Data:{Response:{Error:{Code,Message}}}} 或 {Response:{Error:{Code,Message}}}
 */
export class MakersApi {
  /** 本次请求里是否遇到过 token 被网关拒绝（用于把整次 MCP 响应改成 401）。 */
  tokenRejected = false;
  /** 本次请求里是否遇到过平台不可用（用于把整次 MCP 响应改成 503）。 */
  unavailable = false;
  /** 本次请求带给平台的来源标签（`mcp-<宿主>` 或 `mcp-unknown`），创建项目与创建部署时使用，由入口按请求头解析。 */
  deploymentSource: string = DEPLOYMENT_SOURCE_UNKNOWN;

  constructor(
    /** 平台 API 地址；用于判断当前接入的是国际站还是中国站。 */
    readonly apiBase: string,
    private readonly token: string,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  async call(action: string, params: Json = {}): Promise<Json> {
    let response: Response;
    try {
      response = await this.fetchFn(this.apiBase, {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
          "User-Agent": "makers-mcp/0.1.0",
        },
        body: JSON.stringify(
          action === "CreatePagesDeployment" ? { ...params, Action: action, Source: this.deploymentSource } : { ...params, Action: action },
        ),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      this.unavailable = true;
      throw new MakersApiUnavailableError(error instanceof Error ? error.message : String(error));
    }
    if (response.status >= 500) {
      this.unavailable = true;
      throw new MakersApiUnavailableError(`平台返回 HTTP ${response.status}`);
    }
    const body = (await response.json().catch(() => undefined)) as unknown;
    if (!isRecord(body)) {
      if (response.status === 401) {
        this.tokenRejected = true;
        throw new TokenRejectedError("token rejected");
      }
      this.unavailable = true;
      throw new MakersApiUnavailableError(`平台返回了无法解析的响应（HTTP ${response.status}）`);
    }
    if (response.status === 401) {
      this.tokenRejected = true;
      throw new TokenRejectedError("token rejected");
    }
    const payload = isRecord(body.Data) && isRecord(body.Data.Response) ? body.Data.Response : isRecord(body.Response) ? body.Response : undefined;
    // 既没有网关 Code、也没有 Response：网关内部错误（如 {"Message":"inner error"}），不能当成成功
    if (!payload && (body.Code === undefined || body.Code === null)) {
      this.unavailable = true;
      throw new MakersApiUnavailableError(String(body.Message ?? `平台返回了未知格式的响应（HTTP ${response.status}）`));
    }
    const error = payload && isRecord(payload.Error) ? payload.Error : undefined;

    // 网关层 code：可能是顶层 Code，也可能落在 Response.Error 里。
    const gatewayCode = body.Code ?? error?.Code;
    if (gatewayCode !== undefined && gatewayCode !== null && Number(gatewayCode) !== 0) {
      if (TOKEN_REJECTED_CODES.has(Number(gatewayCode))) {
        this.tokenRejected = true;
        throw new TokenRejectedError(String(body.Message ?? error?.Message ?? "token rejected"));
      }
      throw new MakersApiError(
        String(body.Message ?? error?.Message ?? `平台错误 ${gatewayCode}`),
        gatewayCode as number,
        (body.RequestId ?? payload?.RequestId) as string,
      );
    }
    if (error) {
      throw new MakersApiError(
        String(error.Message ?? "平台业务错误"),
        error.Code as string,
        payload?.RequestId as string,
      );
    }
    if (response.status === 401) {
      this.tokenRejected = true;
      throw new TokenRejectedError("token rejected");
    }
    if (!response.ok) {
      throw new MakersApiError(`平台返回 HTTP ${response.status}`, undefined);
    }
    const { RequestId: _requestId, ...rest } = payload ?? {};
    return rest;
  }
}
