import COS from "cos-nodejs-sdk-v5";

import { normalizeFilePath } from "./deploy.js";
import { MakersApiError, type MakersApi } from "./makers-api.js";

/** COS 直传：客户端把一个 zip 直接 PUT 到平台临时目录，再由 MCP 创建部署。 */

export const DIRECT_MAX_FILES = 1000;
export const DIRECT_FILE_LIMIT_BYTES = 32 * 1024 * 1024;
export const DIRECT_PROJECT_LIMIT_BYTES = 128 * 1024 * 1024;
export const DIRECT_URL_TTL_SECONDS = 1800;
const ARCHIVE_NAME = "mcp-upload/artifact.zip";
const UPLOAD_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*){2,}$/;

export interface UploadDeclaration {
  path: string;
  sizeBytes: number;
}

export interface TempCredentials {
  bucket: string;
  region: string;
  targetPath: string;
  secretId: string;
  secretKey: string;
  token: string;
}

export interface PutUrlInput {
  bucket: string;
  region: string;
  key: string;
  secretId: string;
  secretKey: string;
  token: string;
}

/** 生成只能对一个对象执行 PUT、且限时的上传地址。 */
export type UploadUrlSigner = (input: PutUrlInput) => string;

export interface ObjectHead {
  sizeBytes: number;
  etag?: string;
}

export type ObjectHeader = (input: PutUrlInput) => Promise<ObjectHead | null>;

type Json = Record<string, unknown>;
const text = (record: Json, key: string): string => (typeof record[key] === "string" && record[key] ? (record[key] as string) : "");

/** 校验清单并规范化路径，返回累计字节数。 */
export function checkUploadPlan(files: UploadDeclaration[]): { files: UploadDeclaration[]; totalBytes: number } {
  if (!files.length) throw new MakersApiError("files 不能为空", "InvalidParameter");
  if (files.length > DIRECT_MAX_FILES) throw new MakersApiError(`文件数量不能超过 ${DIRECT_MAX_FILES}`, "InvalidParameter");
  const seen = new Set<string>();
  let totalBytes = 0;
  const normalized = files.map((file) => {
    const path = normalizeFilePath(file.path);
    if (seen.has(path)) throw new MakersApiError(`文件重复：${path}`, "InvalidParameter");
    seen.add(path);
    if (!Number.isInteger(file.sizeBytes) || file.sizeBytes < 0) throw new MakersApiError(`sizeBytes 必须是非负整数：${path}`, "InvalidParameter");
    if (file.sizeBytes > DIRECT_FILE_LIMIT_BYTES) {
      throw new MakersApiError(`文件超过直传单文件上限：${path}（${file.sizeBytes} 字节，上限 ${DIRECT_FILE_LIMIT_BYTES}）`, "PayloadTooLarge");
    }
    totalBytes += file.sizeBytes;
    return { path, sizeBytes: file.sizeBytes };
  });
  if (totalBytes > DIRECT_PROJECT_LIMIT_BYTES) {
    throw new MakersApiError(`项目累计超过直传上限（${totalBytes} 字节，上限 ${DIRECT_PROJECT_LIMIT_BYTES}）`, "PayloadTooLarge");
  }
  return { files: normalized, totalBytes };
}

/** 使用临时密钥签名；安全令牌计入签名并随地址下发，地址本身即可完成上传，密钥不出服务端。 */
export const cosPutUrlSigner: UploadUrlSigner = ({ bucket, region, key, secretId, secretKey, token }) => {
  const cos = new COS({ SecretId: secretId, SecretKey: secretKey, SecurityToken: token, Timeout: 10_000 });
  // SDK 只把令牌计入签名，不会把它拼进返回的串，需要在这里补上。
  const auth = cos.getAuth({
    Method: "put",
    Bucket: bucket,
    Region: region,
    Key: key,
    Expires: DIRECT_URL_TTL_SECONDS,
    Query: { "x-cos-security-token": token },
  });
  const object = key.split("/").map(encodeURIComponent).join("/");
  return `https://${bucket}.cos.${region}.myqcloud.com/${object}?${auth}&x-cos-security-token=${encodeURIComponent(token)}`;
};

/**
 * 用读取对象并只取第一个字节的方式确认对象存在并得到大小。实测平台临时凭据对「查询对象属性」和「列目录」
 * 都返回 403，读取对象在权限列表里。如果读取也被拒绝，抛出 UploadCheckDenied，由调用方决定是否继续。
 */
export const cosObjectHeader: ObjectHeader = (input) =>
  new Promise((resolve, reject) => {
    const cos = new COS({ SecretId: input.secretId, SecretKey: input.secretKey, SecurityToken: input.token, Timeout: 10_000 });
    cos.getObject({ Bucket: input.bucket, Region: input.region, Key: input.key, Range: "bytes=0-0" }, (error, data) => {
      if (error) {
        if (error.statusCode === 404) return resolve(null);
        const code = error.statusCode === 403 ? "UploadCheckDenied" : "UploadCheckFailed";
        return reject(new MakersApiError(`无法确认上传对象：${error.message}`, code));
      }
      const headers = (data.headers ?? {}) as Record<string, unknown>;
      const range = String(headers["content-range"] ?? headers["Content-Range"] ?? "");
      const total = Number(range.split("/")[1] ?? NaN);
      resolve({ sizeBytes: Number.isFinite(total) ? total : 0, etag: typeof data.ETag === "string" ? data.ETag : undefined });
    });
  });

function readCredentials(temp: Json): TempCredentials {
  const credentials = (temp.Credentials ?? {}) as Json;
  const value = {
    bucket: text(temp, "Bucket"),
    region: text(temp, "Region"),
    targetPath: text(temp, "TargetPath").replace(/^\/+|\/+$/g, ""),
    secretId: text(credentials, "TmpSecretId"),
    secretKey: text(credentials, "TmpSecretKey"),
    token: text(credentials, "Token"),
  };
  if (!value.bucket || !value.region || !value.targetPath || !value.secretId || !value.secretKey || !value.token) {
    throw new MakersApiError("上传凭据不完整", "UploadCredentialsIncomplete");
  }
  return value;
}

export async function prepareDirectUpload(
  api: MakersApi,
  input: { zoneId: string; projectId: string; files: UploadDeclaration[] },
  signer: UploadUrlSigner = cosPutUrlSigner,
) {
  const plan = checkUploadPlan(input.files);
  const temp = await api.call("DescribePagesCosTempToken", { ZoneId: input.zoneId, ProjectId: input.projectId });
  const credentials = readCredentials(temp);
  const key = `${credentials.targetPath}/${ARCHIVE_NAME}`;
  const url = signer({ ...credentials, key });
  return { uploadId: credentials.targetPath, key, url, files: plan.files, totalBytes: plan.totalBytes };
}

export function parseUploadId(uploadId: string): string {
  if (!UPLOAD_ID_PATTERN.test(uploadId)) throw new MakersApiError("uploadId 格式不正确", "InvalidParameter");
  return uploadId;
}

export async function completeDirectUpload(
  api: MakersApi,
  input: { zoneId: string; projectId: string; uploadId: string; env: "Production" | "Preview" },
  header: ObjectHeader = cosObjectHeader,
) {
  const uploadId = parseUploadId(input.uploadId);
  const key = `${uploadId}/${ARCHIVE_NAME}`;
  const scope = { ZoneId: input.zoneId, ProjectId: input.projectId };
  const temp = await api.call("DescribePagesCosTempToken", scope);
  let head: ObjectHead | null = null;
  let verified = true;
  try {
    head = await header({ ...readCredentials(temp), key });
  } catch (error) {
    // 平台临时凭据可能不允许读取已上传的对象。此时不做拦截，由平台在部署时报告文件问题。
    if (!(error instanceof MakersApiError) || error.code !== "UploadCheckDenied") throw error;
    verified = false;
  }
  if (!verified) {
    // 无法读取对象时跳过大小校验，直接创建部署。
  } else if (!head) {
    throw new MakersApiError(
      "未找到上传的对象。请确认已把 zip 文件 PUT 到 prepare_upload 返回的地址；如果你的运行环境无法访问对象存储域名，请改用 deploy 的内联方式。",
      "UploadNotFound",
    );
  } else if (head.sizeBytes > DIRECT_PROJECT_LIMIT_BYTES) {
    throw new MakersApiError(`上传的压缩包超过上限（${head.sizeBytes} 字节，上限 ${DIRECT_PROJECT_LIMIT_BYTES}）`, "PayloadTooLarge");
  }
  const created = await api.call("CreatePagesDeployment", {
    ...scope,
    Env: input.env,
    ViaMeta: "Upload",
    Provider: "Upload",
    DistType: "Zip",
    TempBucketPath: key,
  });
  return { DeploymentId: String(created.DeploymentId ?? ""), Env: input.env, archiveSizeBytes: verified ? (head?.sizeBytes ?? 0) : null, verified };
}
