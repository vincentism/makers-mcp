import { MakersApiError, MakersApiUnavailableError, type MakersApi } from "./makers-api.js";

/**
 * 部署链接的访问参数。
 * 中国站的默认域名要带 eo_token / eo_time 才能打开，否则返回 401；
 * 国际站接口、海外加速区域的项目、建站模式（IsTld = 1）的项目不需要，规则与 CLI 一致。
 */
const INTERNATIONAL_API = /edgeone\.ai/i;
const OVERSEAS_AREA = "overseas";

export interface AccessHost {
  host: string;
  isTld?: number;
  area?: string;
}

/** 去掉协议、路径和查询串，只保留域名；签名接口只接受不带协议的域名。 */
export function bareHost(value: string | undefined): string {
  return (value ?? "").trim().replace(/^https?:\/\//i, "").split(/[/?#]/)[0] ?? "";
}

/** 当前接入的站点是否可能需要访问参数（国际站接口一律不需要）。 */
export const siteNeedsAccessParams = (apiBase: string): boolean => !INTERNATIONAL_API.test(new URL(apiBase).hostname);

/** 这个项目的部署链接是否需要访问参数。 */
export function needsAccessParams(apiBase: string, project: { isTld?: number; area?: string }): boolean {
  if (!siteNeedsAccessParams(apiBase)) return false;
  if (project.isTld === 1) return false;
  return project.area !== OVERSEAS_AREA;
}

export interface AccessLink {
  /** 可直接打开的完整链接。 */
  url: string;
  /** 取不到访问参数时的提示；此时 url 不带访问参数，在中国站直接打开可能返回 401。 */
  warning?: string;
}

const UNSIGNED_WARNING =
  "未能取得访问签名，返回的链接不带访问参数，在中国站直接打开可能返回 401。可以在控制台打开该项目，或稍后重新查询部署记录。";

/**
 * 解析可直接打开的链接：需要访问参数时向平台申请签名。
 * 申请签名只是给链接附加访问参数，失败时返回不带参数的链接和提示，不让已经成功的业务操作失败。
 */
export async function resolveAccessUrl(api: MakersApi, target: AccessHost): Promise<AccessLink> {
  const unsigned = { url: `https://${target.host}` };
  if (!needsAccessParams(api.apiBase, target)) return unsigned;
  let signed: string | undefined;
  try {
    const response = await api.call("DescribePagesEncipherToken", { Text: target.host });
    const token = typeof response.Token === "string" ? response.Token : "";
    const time = response.Timestamp;
    if (token && time !== undefined && time !== null && time !== "") {
      signed = `https://${target.host}?eo_token=${token}&eo_time=${String(time)}`;
    }
  } catch (error) {
    // token 失效仍要交给外层处理（整次响应改成 401）；其它失败只影响链接。
    if (!(error instanceof MakersApiError || error instanceof MakersApiUnavailableError)) throw error;
    // 平台不可用会让整次响应变成 503，但这里只是签名失败，业务结果本身已经成功。
    if (error instanceof MakersApiUnavailableError) api.unavailable = false;
  }
  return signed ? { url: signed } : { ...unsigned, warning: UNSIGNED_WARNING };
}
