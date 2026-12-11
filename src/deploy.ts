import COS from "cos-nodejs-sdk-v5";
import JSZip from "jszip";

import { MakersApiError, type MakersApi } from "./makers-api.js";

export interface DeployFile {
  /** 相对路径，例如 index.html、assets/app.js */
  path: string;
  content: string;
  encoding?: "utf-8" | "base64";
}

export interface UploadRequest {
  bucket: string;
  region: string;
  key: string;
  body: Buffer;
  secretId: string;
  secretKey: string;
  securityToken: string;
}

export type Uploader = (request: UploadRequest) => Promise<void>;

/** 用 DescribePagesCosTempToken 返回的临时密钥把 zip 写进平台指定的 COS 位置。 */
export const cosUploader: Uploader = async (request) => {
  const cos = new COS({
    SecretId: request.secretId,
    SecretKey: request.secretKey,
    SecurityToken: request.securityToken,
    Timeout: 60_000,
  });
  await cos.putObject({
    Bucket: request.bucket,
    Region: request.region,
    Key: request.key,
    Body: request.body,
    ContentLength: request.body.length,
    ContentType: "application/zip",
  });
};

/** 拒绝绝对路径、..、反斜线、控制字符和空路径，避免 zip 里出现越界或异常条目。 */
export function normalizeFilePath(raw: string): string {
  const path = raw.replace(/^\.\/+/, "");
  const segments = path.split("/");
  if (!path || /[\\\x00-\x1f\x7f]/.test(raw) || path.startsWith("/") || segments.some((s) => s === ".." || s === "")) {
    throw new MakersApiError(`非法文件路径：${raw}`, "InvalidParameter");
  }
  return path;
}

export async function buildZip(files: DeployFile[]): Promise<Buffer> {
  if (files.length === 0) throw new MakersApiError("files 不能为空", "InvalidParameter");
  const zip = new JSZip();
  const seen = new Set<string>();
  for (const file of files) {
    const path = normalizeFilePath(file.path);
    if (seen.has(path)) throw new MakersApiError(`文件重复：${path}`, "InvalidParameter");
    seen.add(path);
    zip.file(path, file.encoding === "base64" ? Buffer.from(file.content, "base64") : file.content);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

const text = (record: Record<string, unknown>, key: string): string | undefined =>
  typeof record[key] === "string" && record[key] ? (record[key] as string) : undefined;

/**
 * 直传部署，流程与 makers-sdk Deployments.deploy 一致：
 * DescribePagesCosTempToken → 上传 {TargetPath}/artifact.zip → CreatePagesDeployment(Provider/ViaMeta=Upload, DistType=Zip)。
 */
export async function deployFiles(
  api: MakersApi,
  input: { zoneId?: string; projectId: string; env: "Production" | "Preview"; files: DeployFile[] },
  upload: Uploader = cosUploader,
): Promise<{ DeploymentId: string; ProjectId: string; Env: string }> {
  const archive = await buildZip(input.files);
  const scope = input.zoneId ? { ZoneId: input.zoneId } : {};
  const temp = await api.call("DescribePagesCosTempToken", { ...scope, ProjectId: input.projectId });
  const credentials = (temp.Credentials ?? {}) as Record<string, unknown>;
  const bucket = text(temp, "Bucket");
  const region = text(temp, "Region");
  const targetPath = text(temp, "TargetPath");
  const secretId = text(credentials, "TmpSecretId");
  const secretKey = text(credentials, "TmpSecretKey");
  const securityToken = text(credentials, "Token");
  if (!bucket || !region || !targetPath || !secretId || !secretKey || !securityToken) {
    throw new MakersApiError("上传凭据不完整", "UploadCredentialsIncomplete");
  }
  const key = `${targetPath.replace(/^\/+/, "").replace(/\/+$/, "")}/artifact.zip`;
  await upload({ bucket, region, key, body: archive, secretId, secretKey, securityToken });
  const created = await api.call("CreatePagesDeployment", {
    ...scope,
    ProjectId: input.projectId,
    Env: input.env,
    ViaMeta: "Upload",
    Provider: "Upload",
    DistType: "Zip",
    TempBucketPath: key,
  });
  return { DeploymentId: String(created.DeploymentId ?? ""), ProjectId: input.projectId, Env: input.env };
}
