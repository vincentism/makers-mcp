import { describe, expect, it } from "vitest";

import { DEPLOYMENT_SOURCE_UNKNOWN, isProvidedSource, resolveClient, resolveDeploymentSource } from "../src/source.js";

const headers = (init: Record<string, string>) => new Headers(init);

describe("部署来源", () => {
  it("WorkBuddy 的两种请求头标识都识别为 workbuddy", () => {
    expect(resolveClient(headers({ "user-agent": "WorkBuddy/1.2.3 CLI/1.7.8" }))).toBe("workbuddy");
    expect(resolveClient(headers({ "x-ide-type": " workbuddy " }))).toBe("workbuddy");
  });

  it("识别不到宿主时来源为 mcp-unknown", () => {
    expect(resolveDeploymentSource(new Headers())).toBe(DEPLOYMENT_SOURCE_UNKNOWN);
    expect(resolveClient(headers({ "user-agent": "node" }))).toBeUndefined();
    expect(resolveClient(headers({ "user-agent": "my-WorkBuddy-wrapper/1.0" }))).toBeUndefined();
    expect(resolveClient(headers({ "x-ide-type": "codebuddy" }))).toBeUndefined();
  });

  it("来源标签始终是合法的小写标签", () => {
    const cases: Record<string, string>[] = [{}, { "user-agent": "WorkBuddy/9.9.9" }, { "x-ide-type": "WORKBUDDY" }];
    for (const init of cases) {
      expect(resolveDeploymentSource(headers(init))).toMatch(/^mcp-[a-z0-9-]+$/);
    }
  });

  it("模型传入的来源只接受 mcp-<宿主>", () => {
    expect(isProvidedSource("mcp-workbuddy")).toBe(true);
    expect(isProvidedSource("mcp-doubao")).toBe(true);
    for (const value of ["skill-workbuddy", "workbuddy", "MCP-workbuddy", "mcp-", "mcp-a_b", "mcp-a b", `mcp-${"a".repeat(64)}`, "", undefined, 1]) {
      expect(isProvidedSource(value)).toBe(false);
    }
  });
});
