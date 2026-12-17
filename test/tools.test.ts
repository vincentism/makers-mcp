import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";

import { handleRequest } from "../src/server.js";
import { checkUploadPlan, cosPutUrlSigner } from "../src/upload.js";
import { CN_ENV, ENV, ZONES_PAYLOAD, callTool, mcpRequest, mockFetch, ok, project, zonesPayload } from "./helpers.js";

type ToolBody = { result: { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> } };

async function invoke(name: string, args: Record<string, unknown>, api: Record<string, unknown> = {}) {
  const mock = mockFetch({ probe: ZONES_PAYLOAD, api });
  const res = await handleRequest(callTool(name, args), ENV, { fetch: mock.fetch });
  const body = (await res.json()) as ToolBody;
  const apiCalls = mock.calls.filter((c) => c.url === ENV.MAKERS_API_BASE);
  return { res, body, apiCalls };
}

const envelope = (body: ToolBody) => JSON.parse(body.result.content[0]!.text) as Record<string, any>;

describe("工具参数映射", () => {
  it("token 原样带给 /v1", async () => {
    const { apiCalls } = await invoke("list_projects", { workspaceId: "zone-a" });
    expect(apiCalls.at(-1)!.init.headers).toMatchObject({ Authorization: "Bearer mkat_good" });
  });

  it("list_workspaces 复用验票结果，不再调 /v1", async () => {
    const { body, apiCalls } = await invoke("list_workspaces", {});
    expect(apiCalls.map((c) => c.body.Action)).toEqual(["DescribePagesAuthorizedZones"]);
    expect(envelope(body).data).toEqual({
      items: [{ workspaceId: "zone-a", name: "A", status: "Normal" }],
      nextCursor: null,
      hasMore: false,
    });
    expect(body.result.structuredContent).toMatchObject({ ok: true, warnings: [] });
    expect(body.result.structuredContent!.requestId).toMatch(/^req_/);
  });

  it("list_workspaces 把停用 / 暂停的空间状态透传给客户端", async () => {
    const mock = mockFetch({
      probe: zonesPayload([
        { ZoneId: "zone-a", ZoneName: "A", Status: "Normal" },
        { ZoneId: "zone-paused", ZoneName: "Paused", Status: "Paused" },
        { ZoneId: "zone-forbidden", ZoneName: "Forbidden", Status: "forbidden" },
      ]),
    });
    const res = await handleRequest(callTool("list_workspaces", {}), ENV, { fetch: mock.fetch });
    expect(res.status).toBe(200);
    expect(envelope((await res.json()) as ToolBody).data.items).toEqual([
      { workspaceId: "zone-a", name: "A", status: "Normal" },
      { workspaceId: "zone-paused", name: "Paused", status: "Paused" },
      { workspaceId: "zone-forbidden", name: "Forbidden", status: "forbidden" },
    ]);
  });

  it("平台没给状态时 list_workspaces 不编造 status，也不丢其它字段", async () => {
    const mock = mockFetch({ probe: zonesPayload([{ ZoneId: "zone-a", ZoneName: "A" }]) });
    const res = await handleRequest(callTool("list_workspaces", {}), ENV, { fetch: mock.fetch });
    expect(envelope((await res.json()) as ToolBody).data.items).toEqual([{ workspaceId: "zone-a", name: "A" }]);
  });

  it("workspaceId 映射到 ZoneId", async () => {
    const { apiCalls } = await invoke("list_projects", { workspaceId: "zone-a", limit: 5 });
    expect(apiCalls.at(-1)!.body).toEqual({
      Action: "DescribePagesProjects",
      ZoneId: "zone-a",
      Offset: 0,
      Limit: 5,
    });
  });

  it.each([
    ["create_project", { name: "site", area: "global" }, { Action: "CreatePagesProject", Name: "site", Provider: "Upload", Channel: "Custom", Source: "mcp-unknown", Area: "global" }],
    ["list_deployments", { projectId: "p1" }, { Action: "DescribePagesDeployments", ProjectId: "p1", Offset: 0, Limit: 20, OrderBy: "CreatedOn", OrderType: "Desc" }],
    ["get_deployment_log", { projectId: "p1", deploymentId: "d1" }, { Action: "DescribePagesDeploymentLog", ProjectId: "p1", DeploymentId: "d1" }],
    ["list_env_vars", { projectId: "p1" }, { Action: "DescribePagesProjectEnvs", ProjectId: "p1" }],
    ["set_env_vars", { projectId: "p1", items: [{ key: "A", value: "1" }] }, { Action: "ModifyPagesProjectEnvs", ProjectId: "p1", EnvVars: [{ Key: "A", Value: "1" }] }],
    ["delete_env_vars", { projectId: "p1", keys: ["A"] }, { Action: "DeletePagesProjectEnvs", ProjectId: "p1", EnvVars: [{ Key: "A", Value: "_" }] }],
  ])("%s", async (name, args, expected) => {
    const { apiCalls, body } = await invoke(name, { workspaceId: "zone-a", ...args });
    expect(body.result.isError).toBeFalsy();
    const business = apiCalls.filter((c) => c.body.Action !== "DescribePagesAuthorizedZones");
    expect(business[0]!.body).toEqual({ ZoneId: "zone-a", ...expected });
    expect(envelope(body).ok).toBe(true);
  });

  it("平台业务错误作为工具错误返回，HTTP 仍是 200", async () => {
    const { res, body } = await invoke(
      "list_projects",
      { workspaceId: "zone-c" },
      { DescribePagesProjects: { Code: 0, Data: { Response: { RequestId: "r9", Error: { Code: "InvalidParameter", Message: "no permission" } } } } },
    );
    expect(res.status).toBe(200);
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toContain("no permission");
    expect(body.result.content[0]!.text).toContain("r9");
    expect(body.result.structuredContent).toMatchObject({ ok: false, error: { code: "INVALID_ARGUMENT", retryable: false, nextAction: "fix_arguments" } });
  });

  describe("rollback_deployment", () => {
    const deployments = (items: Record<string, unknown>[]) => ok({ Deployments: items });
    const rollback = async (items: Record<string, unknown>[]) => {
      const { body, apiCalls } = await invoke(
        "rollback_deployment",
        { workspaceId: "zone-a", projectId: "p1", targetDeploymentId: "d1" },
        { DescribePagesDeployments: deployments(items), RevertPagesDeployment: ok({ DeploymentId: "d1" }) },
      );
      return { body, actions: apiCalls.filter((c) => c.body.Action !== "DescribePagesAuthorizedZones").map((c) => String(c.body.Action)) };
    };

    it("生产环境的成功部署可以回滚：先核对目标，再调用平台回滚", async () => {
      const { body, actions } = await rollback([{ DeploymentId: "d1", Env: "Production", Status: "Success" }]);
      expect(body.result.isError).toBeFalsy();
      expect(envelope(body).data).toEqual({ workspaceId: "zone-a", projectId: "p1", deploymentId: "d1", accepted: true });
      expect(actions).toEqual(["DescribePagesDeployments", "RevertPagesDeployment"]);
    });

    it("预览环境的部署不能作为回滚目标，不调用平台回滚", async () => {
      const { body, actions } = await rollback([{ DeploymentId: "d1", Env: "Preview", Status: "Success" }]);
      expect(body.result.isError).toBe(true);
      expect(body.result.structuredContent).toMatchObject({ ok: false, error: { code: "INVALID_STATE" } });
      expect(body.result.content[0]!.text).toContain("预览环境的部署不能作为回滚目标");
      expect(actions).toEqual(["DescribePagesDeployments"]);
    });

    it("生产环境中未部署成功的版本也不能回滚", async () => {
      const { body, actions } = await rollback([{ DeploymentId: "d1", Env: "Production", Status: "Failed" }]);
      expect(body.result.isError).toBe(true);
      expect(actions).toEqual(["DescribePagesDeployments"]);
    });

    it("已失效的部署不能作为回滚目标，不调用平台回滚", async () => {
      const { body, actions } = await rollback([{ DeploymentId: "d1", Env: "Production", Status: "Invalid" }]);
      expect(body.result.isError).toBe(true);
      expect(body.result.structuredContent).toMatchObject({ ok: false, error: { code: "INVALID_STATE" } });
      expect(body.result.content[0]!.text).toContain("已失效");
      expect(actions).toEqual(["DescribePagesDeployments"]);
    });

    it("找不到目标部署时不调用平台回滚", async () => {
      const { body, actions } = await rollback([{ DeploymentId: "d2", Env: "Production", Status: "Success" }]);
      expect(body.result.isError).toBe(true);
      expect(body.result.structuredContent).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      expect(actions).toEqual(["DescribePagesDeployments"]);
    });
  });

  it("额度超限按契约返回 QUOTA_EXCEEDED + reduce_payload", async () => {
    const { body } = await invoke(
      "create_project",
      { workspaceId: "zone-a", name: "p2" },
      { CreatePagesProject: { Code: 0, Data: { Response: { RequestId: "r11", Error: { Code: "LimitExceeded", Message: "项目数量达到上限" } } } } },
    );
    expect(body.result.structuredContent).toMatchObject({ ok: false, error: { code: "QUOTA_EXCEEDED", retryable: false, nextAction: "reduce_payload" } });
  });

  it("平台 ResourceNotFound 映射为 NOT_FOUND，而不是参数错误", async () => {
    const { body } = await invoke(
      "get_deployment_log",
      { workspaceId: "zone-a", projectId: "p1", deploymentId: "d-missing" },
      {
        DescribePagesDeploymentLog: {
          Code: 0,
          Data: { Response: { RequestId: "r10", Error: { Code: "ResourceNotFound", Message: "Rollback to this deployment version is not allowed" } } },
        },
      },
    );
    expect(body.result.structuredContent).toMatchObject({ ok: false, error: { code: "NOT_FOUND", retryable: false, nextAction: "check_resource" } });
  });

  it("业务 Action 的网关非 token 错误（如 107）作为工具错误返回", async () => {
    const { res, body } = await invoke(
      "list_projects",
      { workspaceId: "zone-a" },
      { DescribePagesProjects: { Code: 107, Message: "Action not allowed" } },
    );
    expect(res.status).toBe(200);
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toContain("Action not allowed");
    expect(body.result.structuredContent).toMatchObject({ ok: false, error: { code: "INSUFFICIENT_SCOPE", nextAction: "reauthorize" } });
  });

  it("参数缺失时不调业务 Action", async () => {
    const { apiCalls, body } = await invoke("get_deployment_log", { workspaceId: "zone-a", projectId: "p1" });
    expect(apiCalls.filter((c) => c.body.Action !== "DescribePagesAuthorizedZones")).toHaveLength(0);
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

  it("target/source 按规划映射，打 zip、上传、再创建部署", async () => {
    const upload = vi.fn(async () => {});
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      // 国际站默认的海外加速区域，不涉及访问参数；这里只验证参数映射与上传流程。
      api: { DescribePagesCosTempToken: credentials, CreatePagesDeployment: ok({ DeploymentId: "d9" }), DescribePagesProjects: project({ Area: "overseas" }) },
    });
    const res = await handleRequest(
      callTool("deploy", {
        workspaceId: "zone-a",
        projectId: "p1",
        target: "production",
        source: {
          type: "inline",
          files: [
            { path: "index.html", content: "<h1>hi</h1>" },
            { path: "img/a.bin", content: Buffer.from([1, 2, 3]).toString("base64"), encoding: "base64" },
          ],
        },
      }),
      ENV,
      { fetch: mock.fetch, upload },
    );
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBeFalsy();
    expect(envelope(body).data).toEqual({
      workspaceId: "zone-a",
      projectId: "p1",
      deploymentId: "d9",
      target: "production",
      accepted: true,
      url: "https://p1.edgeone.cool",
    });

    const apiBodies = mock.calls
      .filter((c) => c.body.Action !== "DescribePagesAuthorizedZones")
      .map((c) => c.body);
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
        Source: "mcp-unknown",
      },
      { Action: "DescribePagesProjects", ZoneId: "zone-a", ProjectIds: ["p1"], Offset: 0, Limit: 1 },
    ]);
    expect(upload).toHaveBeenCalledOnce();
    const req = (upload.mock.calls[0] as unknown as [{ key: string; bucket: string; securityToken: string; body: Buffer }])[0];
    expect(req).toMatchObject({ key: "upload/abc/artifact.zip", bucket: "bucket-1250000000", securityToken: "sts" });
    const zip = await JSZip.loadAsync(req.body);
    expect(await zip.file("index.html")!.async("string")).toBe("<h1>hi</h1>");
    expect([...(await zip.file("img/a.bin")!.async("uint8array"))]).toEqual([1, 2, 3]);
  });

  it("target 缺失时不申请上传凭据", async () => {
    const upload = vi.fn(async () => {});
    const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { DescribePagesCosTempToken: credentials } });
    const res = await handleRequest(
      callTool("deploy", {
        workspaceId: "zone-a",
        projectId: "p1",
        source: { type: "inline", files: [{ path: "index.html", content: "x" }] },
      }),
      ENV,
      { fetch: mock.fetch, upload },
    );
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBe(true);
    expect(mock.calls.filter((c) => c.body.Action !== "DescribePagesAuthorizedZones")).toHaveLength(0);
    expect(upload).not.toHaveBeenCalled();
  });

  it("拒绝越界路径，不申请上传凭据", async () => {
    const upload = vi.fn(async () => {});
    const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { DescribePagesCosTempToken: credentials } });
    const res = await handleRequest(
      callTool("deploy", {
        workspaceId: "zone-a",
        projectId: "p1",
        target: "preview",
        source: { type: "inline", files: [{ path: "../etc/passwd", content: "x" }] },
      }),
      ENV,
      { fetch: mock.fetch, upload },
    );
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBe(true);
    expect(mock.calls.filter((c) => c.body.Action !== "DescribePagesAuthorizedZones")).toHaveLength(0);
    expect(upload).not.toHaveBeenCalled();
  });

  it("反斜线路径按原有行为规范化为 /，部署照常进行", async () => {
    const uploaded: Buffer[] = [];
    const upload = vi.fn(async (request: { body: Buffer }) => {
      uploaded.push(request.body);
    });
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: { DescribePagesCosTempToken: credentials, CreatePagesDeployment: ok({ DeploymentId: "d1" }), DescribePagesProjects: project() },
    });
    const res = await handleRequest(
      callTool("deploy", { workspaceId: "zone-a", projectId: "p1", target: "production", source: { type: "inline", files: [{ path: "img\\a.png", content: "x" }] } }),
      ENV,
      { fetch: mock.fetch, upload },
    );
    expect(((await res.json()) as ToolBody).result.isError).toBeFalsy();
    expect(upload).toHaveBeenCalledTimes(1);
    const archive = await JSZip.loadAsync(uploaded[0]!);
    expect(Object.keys(archive.files).filter((name) => !archive.files[name]!.dir)).toEqual(["img/a.png"]);
  });
});

describe("COS 直传", () => {
  const tempToken = ok({
    Bucket: "bucket-1250000000",
    Region: "ap-guangzhou",
    TargetPath: "/1250000000/demo/1796700000000/",
    Credentials: { TmpSecretId: "id", TmpSecretKey: "key", Token: "sts" },
  });
  const files = [{ path: "index.html", sizeBytes: 12 }, { path: "img/a.png", sizeBytes: 2048 }];

  it("签名地址只能 PUT 一个对象，并带上限时令牌", () => {
    const url = new URL(
      cosPutUrlSigner({ bucket: "bucket-1250000000", region: "ap-guangzhou", key: "1250000000/demo/1/mcp-upload/artifact.zip", secretId: "id", secretKey: "key", token: "sts token" }),
    );
    expect(`${url.host}${url.pathname}`).toBe("bucket-1250000000.cos.ap-guangzhou.myqcloud.com/1250000000/demo/1/mcp-upload/artifact.zip");
    expect(url.searchParams.get("x-cos-security-token")).toBe("sts token");
    expect(url.searchParams.get("q-url-param-list")).toContain("x-cos-security-token");
    expect(url.searchParams.get("q-signature")).toMatch(/^[0-9a-f]{40}$/);
    expect(url.toString()).not.toContain("key&");
  });

  it("清单校验规范化路径，拒绝重复、越界和超限", () => {
    expect(checkUploadPlan(files)).toEqual({ files, totalBytes: 2060 });
    expect(() => checkUploadPlan([{ path: "a", sizeBytes: 1 }, { path: "a", sizeBytes: 1 }])).toThrow("文件重复");
    expect(() => checkUploadPlan([{ path: "../etc/passwd", sizeBytes: 1 }])).toThrow("非法文件路径");
    expect(checkUploadPlan([{ path: "img\\a.png", sizeBytes: 1 }]).files).toEqual([{ path: "img/a.png", sizeBytes: 1 }]);
    expect(() => checkUploadPlan([{ path: "a.bin", sizeBytes: 33 * 1024 * 1024 }])).toThrow("单文件上限");
  });

  it("prepare_upload 申请上传地址，不返回临时密钥", async () => {
    const signer = vi.fn(() => "https://cos.example.com/put?sig=x");
    const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { DescribePagesCosTempToken: tempToken } });
    const res = await handleRequest(callTool("prepare_upload", { workspaceId: "zone-a", projectId: "p1", files }), ENV, { fetch: mock.fetch, signer });
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBeFalsy();
    const data = envelope(body).data;
    expect(data).toMatchObject({
      workspaceId: "zone-a",
      projectId: "p1",
      uploadId: "1250000000/demo/1796700000000",
      objectKey: "1250000000/demo/1796700000000/mcp-upload/artifact.zip",
      upload: { method: "PUT", url: "https://cos.example.com/put?sig=x" },
      totalBytes: 2060,
    });
    expect(JSON.stringify(data)).not.toMatch(/TmpSecretKey|"key"|"sts"/);
    expect(signer).toHaveBeenCalledWith(expect.objectContaining({ bucket: "bucket-1250000000", region: "ap-guangzhou", token: "sts" }));
    expect(mock.calls.at(-1)!.body).toEqual({ Action: "DescribePagesCosTempToken", ZoneId: "zone-a", ProjectId: "p1" });
  });

  it("prepare_upload 拒绝越界路径和超限文件，不申请凭据", async () => {
    for (const bad of [[{ path: "../etc/passwd", sizeBytes: 1 }], [{ path: "a.bin", sizeBytes: 33 * 1024 * 1024 }], []]) {
      const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { DescribePagesCosTempToken: tempToken } });
      const res = await handleRequest(callTool("prepare_upload", { workspaceId: "zone-a", projectId: "p1", files: bad }), ENV, { fetch: mock.fetch });
      const body = (await res.json()) as ToolBody;
      expect(body.result.isError || Boolean((body.result as { isError?: boolean; content?: unknown[] }).content === undefined)).toBe(true);
      expect(mock.calls.filter((c) => c.body.Action !== "DescribePagesAuthorizedZones")).toHaveLength(0);
    }
  });

  it("complete_upload 确认对象后创建部署", async () => {
    const head = vi.fn(async () => ({ sizeBytes: 4096 }));
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: {
        DescribePagesCosTempToken: tempToken,
        CreatePagesDeployment: ok({ DeploymentId: "d-direct" }),
        DescribePagesProjects: project({ Area: "overseas" }),
        DescribePagesDeployments: ok({ Deployments: [{ DeploymentId: "d-direct", Env: "Preview", Status: "Pending", PreviewUrl: "https://p1-d-direct.edgeone.cool" }] }),
      },
    });
    const res = await handleRequest(
      callTool("complete_upload", { workspaceId: "zone-a", projectId: "p1", uploadId: "1250000000/demo/1796700000000", target: "preview" }),
      ENV,
      { fetch: mock.fetch, head },
    );
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBeFalsy();
    expect(envelope(body).data).toEqual({
      workspaceId: "zone-a",
      projectId: "p1",
      deploymentId: "d-direct",
      target: "preview",
      accepted: true,
      archiveSizeBytes: 4096,
      verified: true,
      url: "https://p1-d-direct.edgeone.cool",
    });
    expect(envelope(body).warnings).toEqual([]);
    expect(head).toHaveBeenCalledWith(expect.objectContaining({ key: "1250000000/demo/1796700000000/mcp-upload/artifact.zip" }));
    expect(mock.calls.find((c) => c.body.Action === "CreatePagesDeployment")!.body).toEqual({
      Action: "CreatePagesDeployment",
      ZoneId: "zone-a",
      ProjectId: "p1",
      Env: "Preview",
      ViaMeta: "Upload",
      Provider: "Upload",
      DistType: "Zip",
      TempBucketPath: "1250000000/demo/1796700000000/mcp-upload/artifact.zip",
      Source: "mcp-unknown",
    });
  });

  describe("来源标签（创建项目与部署）", () => {
    const sourceCredentials = ok({
      Bucket: "bucket-1250000000",
      Region: "ap-guangzhou",
      TargetPath: "/upload/abc/",
      Credentials: { TmpSecretId: "id", TmpSecretKey: "key", Token: "sts" },
    });
    const withHeaders = (request: Request, headers: Record<string, string>) =>
      new Request(request, { headers: { ...Object.fromEntries(request.headers), ...headers } });
    const projectArgs = { workspaceId: "zone-a", name: "site" };
    const createdProjectSource = async (args: Record<string, unknown>, headers: Record<string, string> = {}) => {
      const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { CreatePagesProject: ok({ ProjectId: "p2" }) } });
      const res = await handleRequest(withHeaders(callTool("create_project", args), headers), ENV, { fetch: mock.fetch });
      expect(((await res.json()) as ToolBody).result.isError).toBeFalsy();
      return mock.calls.find((c) => c.body.Action === "CreatePagesProject")!.body.Source;
    };
    const inline = {
      workspaceId: "zone-a",
      projectId: "p1",
      target: "preview",
      source: { type: "inline", files: [{ path: "index.html", content: "<h1>hi</h1>" }] },
    };

    it("create_project 按请求头识别 WorkBuddy，CreatePagesProject 的 Source 为 mcp-workbuddy", async () => {
      expect(await createdProjectSource(projectArgs, { "user-agent": "WorkBuddy/1.2.3" })).toBe("mcp-workbuddy");
    });

    it("create_project 的 platform 优先于请求头，不合法时回落", async () => {
      const cases: [string | undefined, Record<string, string>, string][] = [
        ["mcp-doubao", { "user-agent": "WorkBuddy/1.2.3" }, "mcp-doubao"],
        ["skill-workbuddy", { "x-ide-type": "WorkBuddy" }, "mcp-workbuddy"],
        [undefined, {}, "mcp-unknown"],
      ];
      for (const [platform, headers, expected] of cases) {
        expect(await createdProjectSource({ ...projectArgs, platform }, headers)).toBe(expected);
      }
    });

    it("create_project 的 platform 不影响同一批量请求里其它调用的来源", async () => {
      const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { CreatePagesProject: ok({ ProjectId: "p2" }) } });
      const batch = [
        { jsonrpc: "2.0", id: 101, method: "tools/call", params: { name: "create_project", arguments: { workspaceId: "zone-a", name: "with-platform", platform: "mcp-doubao" } } },
        { jsonrpc: "2.0", id: 102, method: "tools/call", params: { name: "create_project", arguments: { workspaceId: "zone-a", name: "by-header" } } },
      ];
      const res = await handleRequest(withHeaders(new Request(callTool("list_workspaces"), { body: JSON.stringify(batch) }), { "user-agent": "WorkBuddy/1.2.3" }), ENV, {
        fetch: mock.fetch,
      });
      expect(res.status).toBe(200);
      const sources = mock.calls.filter((c) => c.body.Action === "CreatePagesProject").map((c) => c.body.Source);
      expect(sources.sort()).toEqual(["mcp-doubao", "mcp-workbuddy"]);
    });

    it("deploy 按请求头识别 WorkBuddy，Source 为 mcp-workbuddy", async () => {
      const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { DescribePagesCosTempToken: sourceCredentials, CreatePagesDeployment: ok({ DeploymentId: "d1" }) } });
      const res = await handleRequest(withHeaders(callTool("deploy", inline), { "user-agent": "WorkBuddy/1.2.3 CLI/1.7.8" }), ENV, {
        fetch: mock.fetch,
        upload: async () => {},
      });
      expect(((await res.json()) as ToolBody).result.isError).toBeFalsy();
      expect(mock.calls.find((c) => c.body.Action === "CreatePagesDeployment")!.body.Source).toBe("mcp-workbuddy");
    });

    it("complete_upload 同样带 Source，宿主也可由 X-IDE-Type 识别", async () => {
      const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { DescribePagesCosTempToken: sourceCredentials, CreatePagesDeployment: ok({ DeploymentId: "d2" }) } });
      const res = await handleRequest(
        withHeaders(callTool("complete_upload", { workspaceId: "zone-a", projectId: "p1", uploadId: "1250000000/demo/1796700000000", target: "preview" }), {
          "x-ide-type": "WorkBuddy",
        }),
        ENV,
        { fetch: mock.fetch, head: async () => ({ sizeBytes: 10 }) },
      );
      expect(((await res.json()) as ToolBody).result.isError).toBeFalsy();
      expect(mock.calls.find((c) => c.body.Action === "CreatePagesDeployment")!.body.Source).toBe("mcp-workbuddy");
    });

    it("模型传入的合法 platform 优先于请求头识别", async () => {
      const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { DescribePagesCosTempToken: sourceCredentials, CreatePagesDeployment: ok({ DeploymentId: "d3" }) } });
      const res = await handleRequest(withHeaders(callTool("deploy", { ...inline, platform: "mcp-doubao" }), { "user-agent": "WorkBuddy/1.2.3" }), ENV, {
        fetch: mock.fetch,
        upload: async () => {},
      });
      expect(((await res.json()) as ToolBody).result.isError).toBeFalsy();
      expect(mock.calls.find((c) => c.body.Action === "CreatePagesDeployment")!.body.Source).toBe("mcp-doubao");
    });

    it("platform 不合法时回落到请求头识别，部署照常创建", async () => {
      const cases: [string | undefined, Record<string, string>, string][] = [
        ["skill-workbuddy", { "user-agent": "WorkBuddy/1.2.3" }, "mcp-workbuddy"],
        ["MCP-workbuddy", {}, "mcp-unknown"],
        [undefined, {}, "mcp-unknown"],
      ];
      for (const [platform, headers, expected] of cases) {
        const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { DescribePagesCosTempToken: sourceCredentials, CreatePagesDeployment: ok({ DeploymentId: "d4" }) } });
        const args = { workspaceId: "zone-a", projectId: "p1", uploadId: "1250000000/demo/1796700000000", target: "preview", platform };
        const res = await handleRequest(withHeaders(callTool("complete_upload", args), headers), ENV, {
          fetch: mock.fetch,
          head: async () => ({ sizeBytes: 10 }),
        });
        expect(((await res.json()) as ToolBody).result.isError).toBeFalsy();
        expect(mock.calls.find((c) => c.body.Action === "CreatePagesDeployment")!.body.Source).toBe(expected);
      }
    });

    it("Source 只加在创建项目或创建部署上，其它 Action 不带", async () => {
      const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { DescribePagesProjects: ok({ Projects: [] }) } });
      const res = await handleRequest(withHeaders(callTool("list_projects", { workspaceId: "zone-a" }), { "user-agent": "WorkBuddy/1.2.3" }), ENV, { fetch: mock.fetch });
      expect(((await res.json()) as ToolBody).result.isError).toBeFalsy();
      expect(mock.calls.some((c) => "Source" in c.body)).toBe(false);
    });

    it("platform 参数的说明列出各宿主的标签，请求头识别不到的宿主也能自己填", async () => {
      const mock = mockFetch({ probe: ZONES_PAYLOAD });
      const res = await handleRequest(mcpRequest("tools/list", {}), ENV, { fetch: mock.fetch });
      const tools = ((await res.json()) as { result: { tools: { name: string; inputSchema: { properties?: Record<string, { description?: string }> } }[] } }).result.tools;
      for (const name of ["create_project", "deploy", "complete_upload"]) {
        const description = tools.find((tool) => tool.name === name)!.inputSchema.properties!.platform!.description!;
        for (const label of ["mcp-workbuddy", "mcp-doubao", "mcp-claude-code", "mcp-codex", "mcp-cursor", "mcp-codebuddy"]) {
          expect(description, `${name} 的 platform 说明缺少 ${label}`).toContain(label);
        }
      }
    });
  });

  it("complete_upload 读取对象被拒绝时不拦截，照常创建部署并给出提示", async () => {
    const { MakersApiError } = await import("../src/makers-api.js");
    const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { DescribePagesCosTempToken: tempToken, CreatePagesDeployment: ok({ DeploymentId: "d-unverified" }) } });
    const res = await handleRequest(
      callTool("complete_upload", { workspaceId: "zone-a", projectId: "p1", uploadId: "1250000000/demo/1796700000000", target: "preview" }),
      ENV,
      { fetch: mock.fetch, head: async () => { throw new MakersApiError("Access Denied.", "UploadCheckDenied"); } },
    );
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBeFalsy();
    expect(envelope(body).data).toMatchObject({ deploymentId: "d-unverified", verified: false, archiveSizeBytes: null });
    expect(envelope(body).warnings[0]).toContain("未能确认文件是否完整");
    expect(mock.calls.filter((c) => c.body.Action === "CreatePagesDeployment")).toHaveLength(1);
  });

  it("complete_upload 找不到对象时提示改用内联方式，不创建部署", async () => {
    const mock = mockFetch({ probe: ZONES_PAYLOAD, api: { DescribePagesCosTempToken: tempToken, CreatePagesDeployment: ok({ DeploymentId: "x" }) } });
    const res = await handleRequest(
      callTool("complete_upload", { workspaceId: "zone-a", projectId: "p1", uploadId: "1250000000/demo/1796700000000", target: "production" }),
      ENV,
      { fetch: mock.fetch, head: async () => null },
    );
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toContain("deploy 的内联方式");
    expect(body.result.structuredContent).toMatchObject({ ok: false, error: { code: "UPLOAD_NOT_READY", nextAction: "upload_again" } });
    expect(mock.calls.filter((c) => c.body.Action === "CreatePagesDeployment")).toHaveLength(0);
  });

  it("complete_upload 拒绝格式不合法的 uploadId", async () => {
    const mock = mockFetch({ probe: ZONES_PAYLOAD });
    const res = await handleRequest(callTool("complete_upload", { workspaceId: "zone-a", projectId: "p1", uploadId: "../other", target: "production" }), ENV, { fetch: mock.fetch });
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBe(true);
    expect(mock.calls.filter((c) => c.body.Action !== "DescribePagesAuthorizedZones")).toHaveLength(0);
  });
});

describe("部署链接的访问参数", () => {
  const tempToken = ok({
    Bucket: "bucket-1250000000",
    Region: "ap-guangzhou",
    TargetPath: "/1250000000/demo/1796700000000/",
    Credentials: { TmpSecretId: "id", TmpSecretKey: "key", Token: "sts" },
  });
  const SIGNED = "https://p1.edgeone.cool?eo_token=tok&eo_time=1700000000";
  const encipher = ok({ Token: "tok", Timestamp: 1700000000 });
  const inline = { type: "inline", files: [{ path: "index.html", content: "<h1>hi</h1>" }] };
  const actions = (mock: ReturnType<typeof mockFetch>) => mock.calls.filter((c) => c.body.Action !== "DescribePagesAuthorizedZones").map((c) => String(c.body.Action));
  const encipherTexts = (mock: ReturnType<typeof mockFetch>) => mock.calls.filter((c) => c.body.Action === "DescribePagesEncipherToken").map((c) => c.body.Text);

  it("deploy 返回带访问参数的完整链接", async () => {
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: { DescribePagesCosTempToken: tempToken, CreatePagesDeployment: ok({ DeploymentId: "d9" }), DescribePagesProjects: project(), DescribePagesEncipherToken: encipher },
    });
    const res = await handleRequest(callTool("deploy", { workspaceId: "zone-a", projectId: "p1", target: "production", source: inline }), CN_ENV, { fetch: mock.fetch, upload: async () => {} });
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBeFalsy();
    expect(envelope(body).data).toMatchObject({ deploymentId: "d9", url: SIGNED });
    expect(envelope(body).warnings).toEqual([]);
    expect(encipherTexts(mock)).toEqual(["p1.edgeone.cool"]);
  });

  it("complete_upload 同样返回带访问参数的完整链接，预览环境用这次部署自己的域名", async () => {
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: {
        DescribePagesCosTempToken: tempToken,
        CreatePagesDeployment: ok({ DeploymentId: "d-direct" }),
        DescribePagesProjects: project(),
        DescribePagesDeployments: ok({ Deployments: [{ DeploymentId: "d-direct", Env: "Preview", Status: "Pending", PreviewUrl: "https://p1-d-direct.edgeone.cool" }] }),
        DescribePagesEncipherToken: encipher,
      },
    });
    const res = await handleRequest(
      callTool("complete_upload", { workspaceId: "zone-a", projectId: "p1", uploadId: "1250000000/demo/1796700000000", target: "preview" }),
      CN_ENV,
      { fetch: mock.fetch, head: async () => ({ sizeBytes: 10 }) },
    );
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBeFalsy();
    expect(envelope(body).data).toMatchObject({ deploymentId: "d-direct", url: "https://p1-d-direct.edgeone.cool?eo_token=tok&eo_time=1700000000" });
    expect(envelope(body).warnings).toEqual([]);
    expect(encipherTexts(mock)).toEqual(["p1-d-direct.edgeone.cool"]);
  });

  it("查不到预览部署自己的域名时，与 CLI 一样退回项目域名", async () => {
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: {
        DescribePagesCosTempToken: tempToken,
        CreatePagesDeployment: ok({ DeploymentId: "d-direct" }),
        DescribePagesProjects: project(),
        DescribePagesDeployments: ok({ Deployments: [] }),
        DescribePagesEncipherToken: encipher,
      },
    });
    const res = await handleRequest(
      callTool("complete_upload", { workspaceId: "zone-a", projectId: "p1", uploadId: "1250000000/demo/1796700000000", target: "preview" }),
      CN_ENV,
      { fetch: mock.fetch, head: async () => ({ sizeBytes: 10 }) },
    );
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBeFalsy();
    expect(envelope(body).data).toMatchObject({ url: SIGNED });
    expect(envelope(body).warnings).toEqual([]);
  });

  it("签名申请被拒绝时部署仍然成功，返回不带参数的链接并给出提示", async () => {
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: {
        DescribePagesCosTempToken: tempToken,
        CreatePagesDeployment: ok({ DeploymentId: "d9" }),
        DescribePagesProjects: project(),
        DescribePagesEncipherToken: { Code: 107, Message: "Action not allowed" },
      },
    });
    const res = await handleRequest(callTool("deploy", { workspaceId: "zone-a", projectId: "p1", target: "production", source: inline }), CN_ENV, {
      fetch: mock.fetch,
      upload: async () => {},
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBeFalsy();
    expect(envelope(body).data).toMatchObject({ deploymentId: "d9", url: "https://p1.edgeone.cool" });
    expect(envelope(body).warnings).toHaveLength(1);
    expect(envelope(body).warnings[0]).toContain("401");
  });

  it("签名接口不可用时，不让已经成功的部署变成 503", async () => {
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: {
        DescribePagesCosTempToken: tempToken,
        CreatePagesDeployment: ok({ DeploymentId: "d9" }),
        DescribePagesProjects: project(),
        DescribePagesEncipherToken: new Response("", { status: 502 }),
      },
    });
    const res = await handleRequest(callTool("deploy", { workspaceId: "zone-a", projectId: "p1", target: "production", source: inline }), CN_ENV, {
      fetch: mock.fetch,
      upload: async () => {},
    });
    expect(res.status).toBe(200);
    expect(envelope((await res.json()) as ToolBody).data).toMatchObject({ deploymentId: "d9", url: "https://p1.edgeone.cool" });
  });

  it("海外加速区域和建站模式的项目不申请签名，中国站和国际站一致", async () => {
    for (const [env, fields] of [
      [CN_ENV, { Area: "overseas" }],
      [ENV, { Area: "overseas" }],
      [CN_ENV, { IsTld: 1 }],
      [ENV, { IsTld: 1 }],
    ] as const) {
      const mock = mockFetch({
        probe: ZONES_PAYLOAD,
        api: { DescribePagesCosTempToken: tempToken, CreatePagesDeployment: ok({ DeploymentId: "d9" }), DescribePagesProjects: project(fields) },
      });
      const res = await handleRequest(callTool("deploy", { workspaceId: "zone-a", projectId: "p1", target: "production", source: inline }), env, {
        fetch: mock.fetch,
        upload: async () => {},
      });
      const body = (await res.json()) as ToolBody;
      expect(body.result.isError).toBeFalsy();
      expect(envelope(body).data).toMatchObject({ url: "https://p1.edgeone.cool" });
      expect(envelope(body).warnings).toEqual([]);
      expect(mock.calls.some((c) => c.body.Action === "DescribePagesEncipherToken")).toBe(false);
    }
  });

  it.each([
    ["global", { Area: "global" }],
    ["mainland", { Area: "mainland" }],
  ])("国际站 %s 加速区域的项目同样申请签名，否则链接 401", async (_area, fields) => {
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: {
        DescribePagesCosTempToken: tempToken,
        CreatePagesDeployment: ok({ DeploymentId: "d-intl" }),
        DescribePagesProjects: project(fields),
        DescribePagesEncipherToken: encipher,
      },
    });
    const res = await handleRequest(callTool("deploy", { workspaceId: "zone-a", projectId: "p1", target: "production", source: inline }), ENV, {
      fetch: mock.fetch,
      upload: async () => {},
    });
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBeFalsy();
    expect(envelope(body).data).toMatchObject({ deploymentId: "d-intl", url: SIGNED });
    expect(envelope(body).warnings).toEqual([]);
    expect(encipherTexts(mock)).toEqual(["p1.edgeone.cool"]);
  });

  it("国际站申请签名失败时部署仍然成功，只附带提示", async () => {
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: {
        DescribePagesCosTempToken: tempToken,
        CreatePagesDeployment: ok({ DeploymentId: "d-intl" }),
        DescribePagesProjects: project(),
        DescribePagesEncipherToken: new Response("", { status: 502 }),
      },
    });
    const res = await handleRequest(callTool("deploy", { workspaceId: "zone-a", projectId: "p1", target: "production", source: inline }), ENV, {
      fetch: mock.fetch,
      upload: async () => {},
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ToolBody;
    expect(body.result.isError).toBeFalsy();
    expect(envelope(body).data).toMatchObject({ deploymentId: "d-intl", url: "https://p1.edgeone.cool" });
    expect(envelope(body).warnings).toHaveLength(1);
  });

  it("list_deployments 给已就绪的部署补上访问参数，生产环境统一用项目域名", async () => {
    const row = (DeploymentId: string, Env: string, Status: string) => ({ DeploymentId, Env, Status, PreviewUrl: `https://p1-${DeploymentId.toLowerCase()}.edgeone.cool` });
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: {
        DescribePagesProjects: project(),
        DescribePagesDeployments: ok({
          Deployments: [row("D1", "Production", "Success"), row("D2", "Preview", "Success"), row("D3", "Preview", "Process"), row("D4", "Preview", "Success")],
        }),
        DescribePagesEncipherToken: encipher,
      },
    });
    const res = await handleRequest(callTool("list_deployments", { workspaceId: "zone-a", projectId: "p1" }), CN_ENV, { fetch: mock.fetch });
    const items = envelope((await res.json()) as ToolBody).data.items as { deploymentId: string; previewUrl: string }[];
    expect(items.map((item) => [item.deploymentId, item.previewUrl])).toEqual([
      ["D1", SIGNED],
      ["D2", "https://p1-d2.edgeone.cool?eo_token=tok&eo_time=1700000000"],
      ["D3", "https://p1-d3.edgeone.cool"],
      ["D4", "https://p1-d4.edgeone.cool?eo_token=tok&eo_time=1700000000"],
    ]);
    // 同一个域名只申请一次签名。
    expect(encipherTexts(mock)).toEqual(["p1.edgeone.cool", "p1-d2.edgeone.cool", "p1-d4.edgeone.cool"]);
  });

  it.each([
    ["项目查询成功", project()],
    ["项目查询返回业务错误", { Code: 0, Data: { Response: { RequestId: "r12", Error: { Code: "InvalidParameter", Message: "no permission" } } } }],
    ["项目查询返回空", ok({ Projects: [] })],
  ])("中国站失效的部署不返回裸链接：%s", async (_label, describeProjects) => {
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: {
        DescribePagesProjects: describeProjects,
        DescribePagesDeployments: ok({
          Deployments: [
            { DeploymentId: "D1", Env: "Production", Status: "Invalid", PreviewUrl: "https://p1-d1.edgeone.cool" },
            { DeploymentId: "D2", Env: "Preview", Status: "Invalid", PreviewUrl: "https://p1-d2.edgeone.cool" },
          ],
        }),
        DescribePagesEncipherToken: encipher,
      },
    });
    const res = await handleRequest(callTool("list_deployments", { workspaceId: "zone-a", projectId: "p1" }), CN_ENV, { fetch: mock.fetch });
    const items = envelope((await res.json()) as ToolBody).data.items as { previewUrl: string | null }[];
    expect(items.map((item) => item.previewUrl)).toEqual([null, null]);
    expect(encipherTexts(mock)).toEqual([]);
  });

  it.each([
    ["海外加速区域", project({ Area: "overseas", PresetDomain: "p1.edgeone.app" })],
    ["项目查询返回业务错误", { Code: 0, Data: { Response: { RequestId: "r13", Error: { Code: "InvalidParameter", Message: "no permission" } } } }],
  ])("国际站%s的项目：list_deployments 查项目但不申请签名", async (_label, describeProjects) => {
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: {
        DescribePagesProjects: describeProjects,
        DescribePagesDeployments: ok({ Deployments: [{ DeploymentId: "D1", Env: "Production", Status: "Success", PreviewUrl: "https://p1-d1.edgeone.dev" }] }),
      },
    });
    const res = await handleRequest(callTool("list_deployments", { workspaceId: "zone-a", projectId: "p1" }), ENV, { fetch: mock.fetch });
    expect(envelope((await res.json()) as ToolBody).data.items[0]).toMatchObject({ deploymentId: "D1", previewUrl: "https://p1-d1.edgeone.dev" });
    expect(encipherTexts(mock)).toEqual([]);
  });

  it("国际站 global 加速区域的项目：list_deployments 给已就绪的部署补上访问参数", async () => {
    const mock = mockFetch({
      probe: ZONES_PAYLOAD,
      api: {
        DescribePagesProjects: project({ PresetDomain: "p1.edgeone.cool" }),
        DescribePagesDeployments: ok({ Deployments: [{ DeploymentId: "D1", Env: "Production", Status: "Success", PreviewUrl: "https://p1-d1.edgeone.cool" }] }),
        DescribePagesEncipherToken: encipher,
      },
    });
    const res = await handleRequest(callTool("list_deployments", { workspaceId: "zone-a", projectId: "p1" }), ENV, { fetch: mock.fetch });
    expect(envelope((await res.json()) as ToolBody).data.items[0]).toMatchObject({ deploymentId: "D1", previewUrl: SIGNED });
    expect(encipherTexts(mock)).toEqual(["p1.edgeone.cool"]);
  });
});
