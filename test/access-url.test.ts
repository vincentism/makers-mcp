import { describe, expect, it } from "vitest";

import { bareHost, needsAccessParams } from "../src/access-url.js";

describe("部署链接的访问参数", () => {
  it("是否需要访问参数只取决于项目的加速区域，与接入中国站还是国际站无关", () => {
    expect(needsAccessParams({ area: "global" })).toBe(true);
    expect(needsAccessParams({ area: "mainland" })).toBe(true);
    expect(needsAccessParams({ area: "overseas" })).toBe(false);
  });

  it("拿不到加速区域的项目按需要处理；建站模式不需要", () => {
    expect(needsAccessParams({})).toBe(true);
    expect(needsAccessParams({ isTld: 1 })).toBe(false);
    expect(needsAccessParams({ isTld: 0 })).toBe(true);
    expect(needsAccessParams({ isTld: 1, area: "global" })).toBe(false);
  });

  it("签名接口只接受不带协议的域名", () => {
    expect(bareHost("https://p1.edgeone.cool")).toBe("p1.edgeone.cool");
    expect(bareHost(" p1.edgeone.cool/path?x=1#y ")).toBe("p1.edgeone.cool");
    expect(bareHost("HTTPS://p1.edgeone.cool")).toBe("p1.edgeone.cool");
    expect(bareHost(undefined)).toBe("");
    expect(bareHost("https://")).toBe("");
  });
});
