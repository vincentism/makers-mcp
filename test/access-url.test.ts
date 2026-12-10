import { describe, expect, it } from "vitest";

import { bareHost, needsAccessParams, siteNeedsAccessParams } from "../src/access-url.js";

const INTL = "https://pages-api.edgeone.ai/v1";
const CN = "https://pages-api.cloud.tencent.com/v1";

describe("部署链接的访问参数", () => {
  it("只有中国站接口需要访问参数", () => {
    expect(siteNeedsAccessParams(INTL)).toBe(false);
    expect(siteNeedsAccessParams(CN)).toBe(true);
  });

  it("海外加速区域和建站模式的项目不需要", () => {
    expect(needsAccessParams(CN, { area: "global" })).toBe(true);
    expect(needsAccessParams(CN, { area: "mainland" })).toBe(true);
    expect(needsAccessParams(CN, { area: "overseas" })).toBe(false);
    expect(needsAccessParams(CN, { isTld: 1 })).toBe(false);
    expect(needsAccessParams(CN, { isTld: 0 })).toBe(true);
    expect(needsAccessParams(INTL, { area: "global" })).toBe(false);
  });

  it("签名接口只接受不带协议的域名", () => {
    expect(bareHost("https://p1.edgeone.cool")).toBe("p1.edgeone.cool");
    expect(bareHost(" p1.edgeone.cool/path?x=1#y ")).toBe("p1.edgeone.cool");
    expect(bareHost("HTTPS://p1.edgeone.cool")).toBe("p1.edgeone.cool");
    expect(bareHost(undefined)).toBe("");
    expect(bareHost("https://")).toBe("");
  });
});
