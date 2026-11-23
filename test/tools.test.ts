import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";

import { handleRequest } from "../src/server.js";
import { ACTIVE, ENV, callTool, mockFetch, ok } from "./helpers.js";

type ToolBody = { result: { isError?: boolean; content: { text: string }[] } };

async function invoke(name: string, args: Record<string, unknown>, api: Record<string, unknown> = {}, upload?: never) {
  const mock = mockFetch({ introspect: ACTIVE, api });
  const res = await handleRequest(callTool(name, args), ENV, { fetch: mock.fetch, ...(upload ? { upload } : {}) });
  const body = (await res.json()) as ToolBody;
  const apiCalls = mock.calls.filter((c) => c.url === ENV.MAKERS_API_BASE);
  return { res, body, apiCalls };
}

describe("工具参数映射", () => {
  it("token 原样带给 /v1", async () => {
    const { apiCalls } = await invoke("list_workspaces", {});
    expect(apiCalls[0]!.body).toEqual({ Action: "DescribePagesAuthorizedZones" });
    expect(apiCalls[0]!.init.headers).toMatchObject({ Authorization: "Bearer mkat_good" });
  });

  it("workspace_id 映射到 ZoneId，不填时不传", async () => {
    const withZone = await invoke("list_projects", { workspace_id: "zone-a", limit: 5 });
    expect(withZone.apiCalls[0]!.body).toEqual({ Action: "DescribePagesProjects", ZoneId: "zone-a", Offset: 0, Limit: 5 });
    const without = await invoke("list_projects", {});
    expect(without.apiCalls[0]!.body).not.toHaveProperty("ZoneId");
  });

  it.each([
    ["create_project", { name: "site", area: "global" }, { Action: "CreatePagesProject", Name: "site", Provider: "Upload", Channel: "Custom", Source: "mcp", Area: "global" }],
    ["list_deployments", { project_id: "p1" }, { Action: "DescribePagesDeployments", ProjectId: "p1", Offset: 0, Limit: 20, OrderBy: "CreatedOn", OrderType: "Desc" }],
    ["get_deployment_log", { project_id: "p1", deployment_id: "d1" }, { Action: "DescribePagesDeploymentLog", ProjectId: "p1", DeploymentId: "d1" }],
    ["rollback_deployment", { project_id: "p1", deployment_id: "d1" }, { Action: "RevertPagesDeployment", ProjectId: "p1", DeploymentId: "d1" }],
    ["get_env_vars", { project_id: "p1" }, { Action: "DescribePagesProjectEnvs", ProjectId: "p1" }],
    ["set_env_vars", { project_id: "p1", env_vars: [{ key: "A", value: "1" }] }, { Action: "ModifyPagesProjectEnvs", ProjectId: "p1", EnvVars: [{ Key: "A", Value: "1" }] }],
    ["delete_env_vars", { project_id: "p1", keys: ["A"] }, { Action: "DeletePagesProjectEnvs", ProjectId: "p1", EnvVars: [{ Key: "A", Value: "_" }] }],
  ])("%s", async (name, args, expected) => {
    const { apiCalls, body } = await invoke(name, { workspace_id: "zone-a", ...args });
    expect(body.result.isError).toBeFalsy();
    expect(apiCalls[0]!.body).toEqual({ ZoneId: "zone-a", ...expected });
  });

  it("平台业务错误作为工具错误返回，HTTP 仍是 200", async () => {
    const { res, body } = await invoke(
      "list_projects",
      { workspace_id: "zone-c" },
      { DescribePagesProjects: { Code: 0, Data: { Response: { RequestId: "r9", Error: { Code: "InvalidParameter", Message: "no permission" } } } } },
    );
    expect(res.status).toBe(200);
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toContain("no permission");
    expect(body.result.content[0]!.text).toContain("r9");
  });

  it("网关非 token 错误（如 107）也作为工具错误返回", async () => {
    const { res, body } = await invoke("list_workspaces", {}, { DescribePagesAuthorizedZones: { Code: 107, Message: "Action not allowed" } });
    expect(res.status).toBe(200);
    expect(body.result.isError).toBe(true);
  });

  it("参数缺失时不调 /v1", async () => {
    const { apiCalls, body } = await invoke("get_deployment_log", { project_id: "p1" });
    expect(apiCalls).toHaveLength(0);
    expect(body.result.isError).toBe(true);
  });
});

describe("deploy", () => {
  const credentials = ok({
    Bucket: "bucket-1250000000",
    Region: "ap-guangzhou",
    TargetPath: "/upload/abc/",
    Credentials: { TmpSecretId: "id", TmpSecretKey: "key", Token: "sts" },
  });

  it("打 zip、上传到 TargetPath/artifact.zip、再创建部署", async () => {
    const upload = vi.fn(async () => {});
    const mock = mockFetch({
      introspect: ACTIVE,
      api: { DescribePagesCosTempToken: credentials, CreatePagesDeployment: ok({ DeploymentId: "d9" }) },
    });
    const res = await handleRequest(
      callTool("deploy", {
        workspace_id: "zone-a",
        project_id: "p1",
        files: [
          { path: "index.html", content: "<h1>hi</h1>" },
          { path: "img/a.bin", content: Buffer.from([1, 2, 3]).toString("base64"), encoding: "base64" },
        ],
      }),
      ENV,
      { fetch: mock.fetch, upload },
    );
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBeFalsy();
    expect(JSON.parse(body.result.content[0]!.text)).toEqual({ DeploymentId: "d9", ProjectId: "p1", Env: "Production" });

    const apiBodies = mock.calls.filter((c) => c.url === ENV.MAKERS_API_BASE).map((c) => c.body);
    expect(apiBodies).toEqual([
      { Action: "DescribePagesCosTempToken", ZoneId: "zone-a", ProjectId: "p1" },
      {
        Action: "CreatePagesDeployment",
        ZoneId: "zone-a",
        ProjectId: "p1",
        Env: "Production",
        ViaMeta: "Upload",
        Provider: "Upload",
        DistType: "Zip",
        TempBucketPath: "upload/abc/artifact.zip",
      },
    ]);
    expect(upload).toHaveBeenCalledOnce();
    const req = (upload.mock.calls[0] as unknown as [{ key: string; bucket: string; securityToken: string; body: Buffer }])[0];
    expect(req).toMatchObject({ key: "upload/abc/artifact.zip", bucket: "bucket-1250000000", securityToken: "sts" });
    const zip = await JSZip.loadAsync(req.body);
    expect(await zip.file("index.html")!.async("string")).toBe("<h1>hi</h1>");
    expect([...(await zip.file("img/a.bin")!.async("uint8array"))]).toEqual([1, 2, 3]);
  });

  it("拒绝越界路径，不申请上传凭据", async () => {
    const upload = vi.fn(async () => {});
    const mock = mockFetch({ introspect: ACTIVE, api: { DescribePagesCosTempToken: credentials } });
    const res = await handleRequest(
      callTool("deploy", { project_id: "p1", files: [{ path: "../etc/passwd", content: "x" }] }),
      ENV,
      { fetch: mock.fetch, upload },
    );
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBe(true);
    expect(mock.calls.filter((c) => c.url === ENV.MAKERS_API_BASE)).toHaveLength(0);
    expect(upload).not.toHaveBeenCalled();
  });
});
