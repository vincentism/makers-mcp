import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_DOCS_API_BASE } from "../src/config.js";
import { GUIDE_SKILLS } from "../src/guidance.js";
import { GUIDE_RESOURCE_PREFIX, searchGuidance, tokenizeGuidanceQuery, type GuideSection } from "../src/guidance.js";
import { handleRequest } from "../src/server.js";
import { ENV, ZONES_PAYLOAD, callTool, mockFetch, mcpRequest } from "./helpers.js";

const DOCS_URL = DEFAULT_DOCS_API_BASE;
/** 同时命中多个 skill 的查询，用来测条数上限和总篇幅预算。 */
const BROAD_QUERY = "deploy edgeone pages project with node function, python function, middleware, kv storage, cli, go function and edge function";
const KV_QUERY = "how to use kv storage";
const NO_HIT_QUERY = "量子力学原理";

type Rpc = { result: Record<string, any> };

const entry = (href: string, fragment = "片段", title = "标题") => ({ title, href, fragment, content_type: "document", language: "zh" });
const docsOk = (contents: unknown[]) =>
  new Response(JSON.stringify({ code: 0, data: { code: 0, data: { total: contents.length, contents } } }), { status: 200 });

/** 只服务文档入口的 fetch；不期望被调用时会让用例失败。 */
function docsFetch(respond: (init: RequestInit) => Response) {
  const calls: RequestInit[] = [];
  const fetchFn = vi.fn(async (_input: unknown, init: RequestInit = {}) => {
    calls.push(init);
    return respond(init);
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

/** /v1 走 mockFetch，文档入口单独记录；其它地址一律抛错。 */
function serverFetch(respond: (init: RequestInit) => Response) {
  const mock = mockFetch({ probe: ZONES_PAYLOAD });
  const docsCalls: RequestInit[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    if (String(input) === DOCS_URL) {
      docsCalls.push(init);
      return respond(init);
    }
    return mock.fetch(input, init);
  });
  return { fetch: fetch as unknown as typeof fetch, apiCalls: mock.calls, docsCalls };
}

const skillNames = (items: { skill?: string }[]) => items.map((item) => item.skill);

describe("search_guidance：skill 检索", () => {
  it("生成的索引覆盖 skills/ 下的全部 skill，且每个都有章节", () => {
    expect(GUIDE_SKILLS.map((skill) => skill.name).sort()).toEqual([
      "edge-functions",
      "getting-started",
      "go-functions",
      "kv-storage",
      "middleware",
      "node-functions",
      "python-functions",
      "recipes",
      "troubleshooting",
    ]);
    expect(GUIDE_SKILLS.reduce((sum, skill) => sum + skill.en.sections.length, 0)).toBe(78);
    for (const skill of GUIDE_SKILLS) {
      expect(skill.en.sections.length, skill.name).toBeGreaterThan(0);
      expect(skill.en.content, skill.name).not.toMatch(/^---/);
      // 中文版与英文版章节一一对应。
      expect(skill.zh, skill.name).toBeDefined();
      expect(skill.zh!.sections.length, skill.name).toBe(skill.en.sections.length);
      expect(skill.zh!.content, skill.name).not.toMatch(/^---/);
      expect(skill.zh!.content, skill.name).toMatch(/[\u3400-\u9fff]/);
      // 本服务不依赖 CLI：内置文本不能让模型去安装 CLI 或启动本地开发服务器。
      for (const text of [skill.en.content, skill.zh!.content]) {
        expect(text, skill.name).not.toMatch(/npm install -g|\bmakers (dev|link|login|init|env)\b|Install CLI/);
      }
    }
  });

  it("生成文件经过 EdgeOne CLI 打包时的文本替换后，skill 文本不变", async () => {
    // CLI 打包云函数时会对整份产物做下面这组纯文本替换（见 ef-dev-tools 的 tef-cli），不区分代码和字符串。
    // skill 示例代码里的 `export function`、`export default` 曾因此在线上被改写，所以生成文件里的文本必须是压缩后的 base64。
    const source = await readFile(new URL("../src/guidance.generated.ts", import.meta.url), "utf8");
    const packedTexts = (text: string) => [...text.matchAll(/"(?:en|zh)": "([A-Za-z0-9+/=]+)"/g)].map((match) => match[1]!);
    expect(packedTexts(source)).toHaveLength(GUIDE_SKILLS.length * 2);

    const rebuilt = source
      .replace(/export (async )?function/g, "$1function")
      .replace(/export const/g, "const")
      .replace(/export let/g, "let")
      .replace(/export var/g, "var")
      .replace(/export default/g, "");
    expect(packedTexts(rebuilt)).toEqual(packedTexts(source));

    const node = GUIDE_SKILLS.find((skill) => skill.name === "node-functions")!;
    expect(node.en.content).toContain("export function onRequestGet(context) {");
    expect(node.en.content).toContain("export default app;");
    expect(node.zh!.content).toContain("export function onRequestGet(context) {");
  });

  it("分词：英文保留整词和连字符拆开的部分，中文按两字切分并去掉虚词", () => {
    const tokens = tokenizeGuidanceQuery("KV 存储过期 node-functions, a 怎么设置");
    expect(tokens).toEqual(expect.arrayContaining(["kv", "存储", "储过", "过期", "node-functions", "node", "functions", "设置"]));
    expect(tokens).not.toContain("a");
    expect(tokens).not.toContain("怎么");
  });

  it("分词：带点的名称保持整体，虚词两侧不产生跨边界的片段", () => {
    expect(tokenizeGuidanceQuery("Next.js 怎么部署")).toEqual(["next.js", "部署"]);
    expect(tokenizeGuidanceQuery("Node.js 能否连接 PostgreSQL")).toEqual(["node.js", "连接", "postgresql"]);
    // 虚词剔除后剩下的单字太泛，也不要。
    expect(tokenizeGuidanceQuery("为什么失败")).toEqual(["失败"]);
    // 通用动词不是要查的内容：「访问 PostgreSQL」只留下 PostgreSQL。
    expect(tokenizeGuidanceQuery("访问 PostgreSQL")).toEqual(["postgresql"]);
  });

  it("命中 skill 时返回章节正文、所属 skill 和全文资源地址", async () => {
    const docs = docsFetch(() => docsOk([entry("https://pages.edgeone.ai/document/x")]));
    const result = await searchGuidance({ query: KV_QUERY }, { docsApiBase: DOCS_URL, fetchFn: docs.fetchFn });

    expect(result.source).toBe("skill");
    // 其它 skill 里讲到 KV 的段落也会被搜到，默认 5 条装不下。
    expect(result.truncated).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(skillNames(result.items)[0]).toBe("kv-storage");
    expect(result.items[0]).toMatchObject({
      source: "skill",
      skill: "kv-storage",
      topic: "kv-storage",
      language: "en",
      title: "Prerequisites (MUST complete before using KV)",
      resourceUri: "makers://skill/kv-storage",
    });
    expect(result.items[0]!.content).toContain("KV");
    expect(result.items[0]!.sourceUrl).toBeUndefined();
    // skill 有结果就不去搜文档。
    expect(docs.calls).toHaveLength(0);
  });

  it("标题命中的章节排在只命中正文的章节前面", async () => {
    const { items } = await searchGuidance({ query: KV_QUERY });
    expect(items[0]!.title).toMatch(/KV/);
    expect(items[0]!.title).not.toBe("Production Deployment");
  });

  it("返回文本的语言由查询语言决定：中文查询返回中文版段落，英文查询返回英文版段落", async () => {
    const zhTexts = new Set(GUIDE_SKILLS.flatMap((skill) => [skill.zh!.intro, ...skill.zh!.sections.map((section) => section.text)]));
    const enTexts = new Set(GUIDE_SKILLS.flatMap((skill) => [skill.en.intro, ...skill.en.sections.map((section) => section.text)]));
    const zh = await searchGuidance({ query: "中间件怎么做重定向" });
    expect(skillNames(zh.items)).toContain("middleware");
    expect(zh.items.length).toBeGreaterThan(0);
    for (const item of zh.items) {
      expect(item).toMatchObject({ language: "zh", resourceUri: `makers://skill/${item.skill}/zh` });
      // 正文就是该 skill 中文版里的段落（有的段落只有代码，不含中文）。
      expect(zhTexts.has(item.content), `${item.skill} ${item.title}`).toBe(true);
    }
    const en = await searchGuidance({ query: KV_QUERY });
    for (const item of en.items) {
      expect(item).toMatchObject({ language: "en", resourceUri: `makers://skill/${item.skill}` });
      expect(enTexts.has(item.content), `${item.skill} ${item.title}`).toBe(true);
    }
  });

  it("指定 language 时，同一个查询返回同一批段落，只换语言", async () => {
    const zh = await searchGuidance({ query: "中间件重定向", language: "zh" });
    const en = await searchGuidance({ query: "中间件重定向", language: "en" });
    expect(zh.items.length).toBeGreaterThan(0);
    expect(en.items.map((item) => item.skill)).toEqual(zh.items.map((item) => item.skill));
    for (const [index, item] of en.items.entries()) {
      expect(item.language).toBe("en");
      // 中英文版的段落一一对应，所以两条结果在各自版本里是同一段。
      expect(GUIDE_SKILLS.find((skill) => skill.name === item.skill)!.en.sections.findIndex((section) => section.text === item.content)).toBe(
        GUIDE_SKILLS.find((skill) => skill.name === item.skill)!.zh!.sections.findIndex((section) => section.text === zh.items[index]!.content),
      );
    }
  });

  it("每个 skill 最多贡献两个章节，结果覆盖多个 skill", async () => {
    const { items } = await searchGuidance({ query: BROAD_QUERY });
    const names = skillNames(items);
    expect(new Set(names).size).toBeGreaterThan(2);
    for (const name of new Set(names)) expect(names.filter((value) => value === name).length, name).toBeLessThanOrEqual(2);
  });

  it("没有任何 skill 命中时不返回结果，也不编造，并提示可以读取的全文", async () => {
    const result = await searchGuidance({ query: NO_HIT_QUERY });
    expect(result).toMatchObject({ items: [], truncated: false, source: null });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("没有找到相关内容");
    for (const skill of GUIDE_SKILLS) expect(result.warnings[0]).toContain(`makers://skill/${skill.name}`);

    const scoped = await searchGuidance({ query: NO_HIT_QUERY, topic: "kv-storage", language: "en" });
    expect(scoped.warnings[0]).toContain("makers://skill/kv-storage");
    expect(scoped.warnings[0]).not.toContain("makers://skill/node-functions");
  });

  it("查询在问别的平台时不用内置 skill 回答", async () => {
    const result = await searchGuidance({ query: "vercel edge functions" });
    expect(result.items).toEqual([]);
  });

  it("查询词不含 skill 的特征词时也能搜到对应章节", async () => {
    // 以前查询必须先命中 skill 的 promptSignals 才会搜它的章节，EventContext、Limits 这类具体名词因此搜不到。
    const context = await searchGuidance({ query: "EventContext" });
    expect(context.items[0]).toMatchObject({ skill: "edge-functions", title: "EventContext object", language: "en" });
    expect(context.items.map((item) => item.skill)).toContain("node-functions");

    for (const [language, heading] of [["zh", "限制"], ["en", "Limits"]] as const) {
      const limits = await searchGuidance({ query: language === "zh" ? "限制" : "Limits", language });
      expect(limits.items.length).toBeGreaterThanOrEqual(4);
      for (const item of limits.items) expect(item, item.skill ?? "").toMatchObject({ language, title: expect.stringContaining(heading) });
    }
  });

  it("引言参与检索：运行时提示能被搜到", async () => {
    const edge = GUIDE_SKILLS.find((skill) => skill.name === "edge-functions")!;
    const result = await searchGuidance({ query: "Response.json" });
    expect(result.items[0]).toMatchObject({ skill: "edge-functions", title: "Edge Functions", language: "en" });
    expect(result.items[0]!.content).toBe(edge.en.intro);
    expect(result.items[0]!.content).toContain("Response.json()");
  });

  it("查询点名了 skill 时，返回回答具体问题的章节，而不是引言", async () => {
    const limits = await searchGuidance({ query: "边缘函数限制" });
    expect(limits.items[0]).toMatchObject({ skill: "edge-functions", title: "限制", language: "zh" });
    const context = await searchGuidance({ query: "边缘函数 EventContext" });
    expect(context.items[0]).toMatchObject({ skill: "edge-functions", title: "EventContext 对象" });
  });

  it("长问句不会被只含泛泛词语的段落接住", async () => {
    const { items } = await searchGuidance({ query: "怎么给边缘函数配置自定义域名并绑定证书" });
    expect(items.length).toBeGreaterThan(0);
    // 「函数」「配置」在边缘函数 skill 里到处都有，但这个 skill 并没有回答自定义域名和证书的问题。
    expect(items[0]!.skill).not.toBe("edge-functions");
    for (const item of items.slice(0, 2)) expect(`${item.title}${item.content}`).toMatch(/域名|证书|domain|certificate/i);
  });

  it("查询提到其它平台（noneOf）时不返回被压制的 skill", async () => {
    const { items } = await searchGuidance({ query: "vercel edge functions" });
    expect(skillNames(items)).not.toContain("edge-functions");
  });

  it("topic 只保留该主题和通用 skill；部署相关的问题落到入门 skill", async () => {
    const query = "部署项目到 EdgeOne Pages";
    const all = skillNames((await searchGuidance({ query })).items);
    expect(all).toContain("getting-started");

    // 入门 skill 属于 deployment 主题，指定其它主题时同样被排除；通用 skill（示例、排错）不受限。
    const names = skillNames((await searchGuidance({ query, topic: "kv-storage" })).items);
    expect(names).not.toContain("getting-started");
    expect(names).not.toContain("node-functions");
    const cli = await searchGuidance({ query: "edgeone cli login", topic: "deployment" });
    expect(skillNames(cli.items)).toContain("getting-started");
  });

  it("指定 skill 时只在该 skill 里找；没有命中时只提示该 skill 的全文", async () => {
    // 不限定时排在前面的都是边缘函数的泛泛章节；限定后直接命中 node-functions 里讲 PostgreSQL 的段落。
    const scoped = await searchGuidance({ query: "边缘函数 访问 PostgreSQL", skill: "node-functions" });
    expect(scoped.items.length).toBeGreaterThan(0);
    for (const item of scoped.items) expect(item, item.title).toMatchObject({ skill: "node-functions", resourceUri: "makers://skill/node-functions/zh" });
    expect(scoped.items[0]!.content).toMatch(/PostgreSQL/);

    const missed = await searchGuidance({ query: NO_HIT_QUERY, skill: "kv-storage", language: "en" });
    expect(missed.items).toEqual([]);
    expect(missed.warnings[0]).toContain("makers://skill/kv-storage");
    expect(missed.warnings[0]).not.toContain("makers://skill/node-functions");
  });

  it("Next.js 这类带点的名称不会被拆成到处都有的「js」：部署问题不再被 KV API 参考接住", async () => {
    const { items } = await searchGuidance({ query: "Next.js 部署" });
    expect(items[0]).toMatchObject({ skill: "getting-started", title: "部署文件" });
    expect(items.some((item) => item.skill === "kv-storage" && /API 参考/.test(item.title))).toBe(false);
  });

  it("短的英文词按整词匹配：查 SSE 不会命中 assert、passed 这类词", async () => {
    expect((await searchGuidance({ query: "SSE" })).items).toEqual([]);
    // kv 仍能命中「KV 存储」「kv-storage」这类写法。
    expect(skillNames((await searchGuidance({ query: "kv" })).items)).toContain("kv-storage");
  });

  it("关于授权、创建项目、环境变量的问题由入门 skill 回答", async () => {
    for (const query of ["怎么创建项目", "环境变量怎么设置", "怎么回滚到上一个版本"]) {
      const result = await searchGuidance({ query });
      expect(result.source, query).toBe("skill");
      expect(result.items[0], query).toMatchObject({ skill: "getting-started", language: "zh" });
    }
  });

  it("「怎么开发」里的「开发」不是要查的内容：不会因此排到「本地开发」章节", async () => {
    const edge = await searchGuidance({ query: "边缘函数怎么开发" });
    expect(edge.items[0]).toMatchObject({ skill: "edge-functions" });
    const node = await searchGuidance({ query: "Node.js 云函数怎么开发" });
    expect(node.items[0]).toMatchObject({ skill: "node-functions" });
    expect(node.items[0]!.title).not.toBe("本地开发");
  });

  it("limit 限制条数，被丢掉的候选记为 truncated", async () => {
    const full = await searchGuidance({ query: KV_QUERY });
    expect(full.items.length).toBeGreaterThan(1);

    const limited = await searchGuidance({ query: KV_QUERY, limit: 1 });
    expect(limited.items).toEqual(full.items.slice(0, 1));
    expect(limited.truncated).toBe(true);
  });

  it("总篇幅有预算：超出时截断最后一条并标记 truncated", async () => {
    // 现有内容最宽的查询也到不了 16000 字符，临时给三个 skill 各加两个长章节来触发上限，测完还原。
    // 长章节的正文带上查询词，否则按「至少命中两个查询词」的规则不会被选中。
    const added: { en: GuideSection[]; zh: GuideSection[] }[] = [];
    const long = "budget node function python go ".repeat(400).trim();
    for (const skill of GUIDE_SKILLS.filter((item) => ["node-functions", "python-functions", "go-functions"].includes(item.name))) {
      const en = ["Budget one", "Budget two"].map((heading) => ({ heading, text: long }));
      const zh = en.map((section) => ({ ...section, text: `${section.text} 预算` }));
      skill.en.sections.push(...en);
      skill.zh!.sections.push(...zh);
      added.push({ en, zh });
    }
    try {
      const result = await searchGuidance({ query: "node function python function go function budget", limit: 10 });
      // 每条 4000 字符，四条正好用满 16000 的预算。
      expect(result.items.length).toBeGreaterThanOrEqual(4);
      expect(result.items.length).toBeLessThanOrEqual(6);
      expect(result.items.reduce((sum, item) => sum + item.content.length, 0)).toBeLessThanOrEqual(16000);
      expect(result.items.at(-1)!.content).toContain("内容已截断");
      expect(result.truncated).toBe(true);
    } finally {
      for (const { en, zh } of added.reverse()) {
        GUIDE_SKILLS.find((skill) => skill.en.sections.at(-1) === en.at(-1))!.en.sections.splice(-en.length);
        GUIDE_SKILLS.find((skill) => skill.zh!.sections.at(-1) === zh.at(-1))!.zh!.sections.splice(-zh.length);
      }
    }
  });

  it("现有内容在最宽的查询下也不会超出条数和篇幅上限", async () => {
    const result = await searchGuidance({ query: BROAD_QUERY, limit: 10 });
    expect(result.items.length).toBeLessThanOrEqual(10);
    expect(result.items.reduce((sum, item) => sum + item.content.length, 0)).toBeLessThanOrEqual(16000);
  });
});

describe("search_guidance：文档兜底", () => {
  it("skill 没有命中时搜索官方文档：固定入口、只取文档页、去掉高亮标签", async () => {
    const docs = docsFetch(() =>
      docsOk([
        entry("https://pages.edgeone.ai/document/kv", '给 <span class="red">量子纠缠</span> 设置 &amp; 过期', "量子纠缠 过期时间"),
        entry("https://evil.example.com/document/kv", "量子纠缠 伪造的文档站"),
        entry("https://pages.edgeone.ai/blog/post", "博客不纳入"),
        { title: "量子纠缠 没有片段", href: "https://pages.edgeone.ai/document/empty", fragment: 42 },
      ]),
    );
    const result = await searchGuidance({ query: "量子纠缠", limit: 3, language: "en" }, { docsApiBase: DOCS_URL, fetchFn: docs.fetchFn });

    expect(docs.calls).toHaveLength(1);
    const [init] = docs.calls;
    expect(JSON.parse(String(init.body))).toEqual({
      Action: "search/query",
      Data: { offset: 0, limit: 3, query: "量子纠缠", labels: [], tags: [], language: "en", content_source: "pages", content_type: "document" },
    });
    expect(init.method).toBe("POST");
    expect(init.signal).toBeInstanceOf(AbortSignal);

    expect(result.source).toBe("docs");
    expect(result.items).toEqual([
      { source: "docs", title: "量子纠缠 过期时间", content: "给 量子纠缠 设置 & 过期", sourceUrl: "https://pages.edgeone.ai/document/kv" },
      { source: "docs", title: "量子纠缠 没有片段", content: "（搜索接口未返回片段，请打开文档地址查看）", sourceUrl: "https://pages.edgeone.ai/document/empty" },
    ]);
  });

  it("文档语言不传时按查询是否含中文判断", async () => {
    const docs = docsFetch(() => docsOk([]));
    await searchGuidance({ query: "量子纠缠" }, { docsApiBase: DOCS_URL, fetchFn: docs.fetchFn });
    await searchGuidance({ query: "quantum entanglement" }, { docsApiBase: DOCS_URL, fetchFn: docs.fetchFn });
    expect(docs.calls.map((init) => (JSON.parse(String(init.body)) as { Data: { language: string } }).Data.language)).toEqual(["zh", "en"]);
  });

  it("指定 topic 时文档结果无法按主题过滤：多取结果、把地址或标题含该主题的排在前面，并给出提示", async () => {
    const docs = docsFetch(() =>
      docsOk([
        entry("https://pages.edgeone.ai/document/billing-faq", "量子力学 计费", "计费常见问题"),
        entry("https://pages.edgeone.ai/document/platform-middleware", "量子力学 平台", "平台请求中间件"),
        entry("https://pages.edgeone.ai/document/edge-functions", "量子力学 边缘", "Edge Functions"),
      ]),
    );
    const result = await searchGuidance({ query: NO_HIT_QUERY, topic: "edge-functions", limit: 2 }, { docsApiBase: DOCS_URL, fetchFn: docs.fetchFn });

    // limit 是 2，向文档接口取 3 倍。
    expect((JSON.parse(String(docs.calls[0]!.body)) as { Data: { limit: number } }).Data.limit).toBe(6);
    expect(result.source).toBe("docs");
    expect(result.items.map((item) => item.title)).toEqual(["Edge Functions", "计费常见问题"]);
    expect(result.truncated).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("edge-functions");
  });

  it("没有配置文档入口时不做兜底", async () => {
    const docs = docsFetch(() => docsOk([entry("https://pages.edgeone.ai/document/x")]));
    const result = await searchGuidance({ query: NO_HIT_QUERY }, { fetchFn: docs.fetchFn });
    expect(result.items).toEqual([]);
    expect(docs.calls).toHaveLength(0);
  });

  it("文档结果与查询无关时不返回；只有一个查询词时不设这道门槛", async () => {
    const docs = docsFetch(() => docsOk([entry("https://pages.edgeone.ai/document/weather", "今天的天气", "天气")]));
    const irrelevant = await searchGuidance({ query: NO_HIT_QUERY }, { docsApiBase: DOCS_URL, fetchFn: docs.fetchFn });
    expect(irrelevant.items).toEqual([]);
    expect(irrelevant.warnings[0]).toContain("没有找到相关内容");

    // 单个词可能是缩写（CORS、SSE），文档里写的是全称，不能要求字面出现。
    const single = await searchGuidance({ query: "CORS" }, { docsApiBase: DOCS_URL, fetchFn: docs.fetchFn });
    expect(single.items.map((item) => item.title)).toEqual(["天气"]);
  });

  it("skill 只有特征词命中、没有命中任何章节时，仍然搜索官方文档，并排在退回引言的条目之后", async () => {
    // 「上线」命中入门 skill 的特征词，但没有任何章节含这个词，只会退回它的引言；退回引言不足以回答问题，所以还要查文档。
    const docs = docsFetch(() => docsOk([entry("https://pages.edgeone.ai/document/go-live", "上线 片段", "上线部署")]));
    const result = await searchGuidance({ query: "上线" }, { docsApiBase: DOCS_URL, fetchFn: docs.fetchFn });

    expect(docs.calls).toHaveLength(1);
    expect(result.items.map((item) => item.source)).toEqual(["skill", "docs"]);
    expect(result.items[0]).toMatchObject({ skill: "getting-started", title: "getting-started" });
    expect(result.items.at(-1)).toMatchObject({ source: "docs", title: "上线部署" });

    // 正文太短的段落（排错 skill 只有一句话的引言）命中了也不返回。
    const short = await searchGuidance({ query: "部署 报错 排查" });
    expect(skillNames(short.items)).toContain("troubleshooting");
    for (const item of short.items) expect(item.content.length, item.title).toBeGreaterThanOrEqual(40);

    // 真正命中了章节就不查文档。
    const hit = docsFetch(() => docsOk([entry("https://pages.edgeone.ai/document/kv", "kv 片段")]));
    await searchGuidance({ query: KV_QUERY }, { docsApiBase: DOCS_URL, fetchFn: hit.fetchFn });
    expect(hit.calls).toHaveLength(0);
  });

  it("查询里有内置 skill 没有的产品名时，即使 skill 有沾边的命中也查文档，文档结果排在前面", async () => {
    // 「Claude Agent SDK」会命中只含 sdk 的段落（PostgreSQL 的 SDK 文档链接），和 Claude 无关；没有这道规则时文档兜底会被跳过。
    const docs = docsFetch(() => docsOk([entry("https://pages.edgeone.ai/document/claude-agent", "Claude Agent SDK 片段", "Claude Agent SDK")]));
    const result = await searchGuidance({ query: "Claude Agent SDK", language: "zh" }, { docsApiBase: DOCS_URL, fetchFn: docs.fetchFn });
    expect(docs.calls).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ source: "docs", title: "Claude Agent SDK" });
    expect(result.items.slice(1).some((item) => item.source === "skill")).toBe(true);
    expect(result.items.length).toBeLessThanOrEqual(5);

    // 没有配置文档入口时照常只返回 skill 的结果。
    expect((await searchGuidance({ query: "Claude Agent SDK", language: "zh" })).items.every((item) => item.source === "skill")).toBe(true);
  });

  it.each([
    ["业务错误（HTTP 200 但 code 非 0）", () => new Response(JSON.stringify({ code: 0, data: { code: "InvalidParameter", data: { total: 0, contents: [] } } }), { status: 200 }), "InvalidParameter"],
    ["HTTP 错误", () => new Response("bad gateway", { status: 502 }), "HTTP 502"],
    ["无法识别的响应", () => new Response("<html>", { status: 200 }), "无法识别"],
    ["网络异常", () => { throw new TypeError("fetch failed"); }, "fetch failed"],
  ])("%s 不影响调用，只给出提示", async (_name, respond, expected) => {
    const docs = docsFetch(respond);
    const result = await searchGuidance({ query: NO_HIT_QUERY }, { docsApiBase: DOCS_URL, fetchFn: docs.fetchFn });
    expect(result).toMatchObject({ items: [], source: null, truncated: false });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain(expected);
  });
});

describe("search_guidance：MCP 接入", () => {
  const listTools = async () => {
    const mock = mockFetch({ probe: ZONES_PAYLOAD });
    const body = (await (await handleRequest(mcpRequest("tools/list", {}), ENV, { fetch: mock.fetch })).json()) as Rpc;
    return body.result.tools as { name: string; description?: string; annotations: Record<string, unknown>; inputSchema: { required?: string[]; properties?: Record<string, { enum?: string[] }> } }[];
  };

  it("出现在 tools/list，标记为只读，只有 query 必填", async () => {
    const tool = (await listTools()).find((item) => item.name === "search_guidance");
    expect(tool).toMatchObject({ annotations: { readOnlyHint: true, idempotentHint: true }, inputSchema: { required: ["query"] } });
    // 描述里是概念到 skill 的路由表，skill 参数的枚举和注册的全文资源一一对应。
    expect(tool!.inputSchema.properties?.skill?.enum).toEqual(GUIDE_SKILLS.map((skill) => skill.name));
    expect(tool!.description).toContain("getting-started");
    expect(tool!.description).toContain("makers://skill");
  });

  it("skill 命中：除验票外不调用任何接口", async () => {
    const mock = serverFetch(() => docsOk([entry("https://pages.edgeone.ai/document/x")]));
    const body = (await (await handleRequest(callTool("search_guidance", { query: KV_QUERY }), ENV, { fetch: mock.fetch })).json()) as Rpc;

    expect(mock.apiCalls.map((call) => call.body.Action)).toEqual(["DescribePagesAuthorizedZones"]);
    expect(mock.docsCalls).toHaveLength(0);
    // 其它 skill 里讲到 KV 的段落也会被搜到，默认 5 条装不下。
    expect(body.result.structuredContent).toMatchObject({ ok: true, warnings: [], data: { source: "skill", truncated: true } });
    expect(skillNames(body.result.structuredContent.data.items)[0]).toBe("kv-storage");
    // data 里不重复 warnings。
    expect(body.result.structuredContent.data).not.toHaveProperty("warnings");
  });

  it("skill 没有命中时走文档兜底，使用默认的国际站入口", async () => {
    const mock = serverFetch(() => docsOk([entry("https://pages.edgeone.ai/document/x", "量子力学 片段")]));
    const body = (await (await handleRequest(callTool("search_guidance", { query: NO_HIT_QUERY }), ENV, { fetch: mock.fetch })).json()) as Rpc;

    expect(mock.apiCalls).toHaveLength(1);
    expect(mock.docsCalls).toHaveLength(1);
    expect(JSON.parse(String(mock.docsCalls[0]!.body))).toMatchObject({ Data: { query: NO_HIT_QUERY, language: "zh", content_source: "pages" } });
    expect(body.result.structuredContent).toMatchObject({ ok: true, warnings: [], data: { source: "docs" } });
    expect(body.result.structuredContent.data.items[0].sourceUrl).toBe("https://pages.edgeone.ai/document/x");
  });

  it("文档兜底失败时仍返回成功结果，并在 warnings 里说明", async () => {
    const mock = serverFetch(() => new Response("", { status: 500 }));
    const body = (await (await handleRequest(callTool("search_guidance", { query: NO_HIT_QUERY }), ENV, { fetch: mock.fetch })).json()) as Rpc;

    expect(body.result.isError).toBeUndefined();
    expect(body.result.structuredContent).toMatchObject({ ok: true, data: { items: [], source: null } });
    expect(body.result.structuredContent.warnings[0]).toContain("HTTP 500");
  });

  it("MAKERS_DOCS_API_BASE 可以替换文档入口", async () => {
    const mock = mockFetch({ probe: ZONES_PAYLOAD });
    const custom = vi.fn(async () => docsOk([]));
    const fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) =>
      String(input) === "https://docs.example.com" ? custom() : mock.fetch(input, init),
    );
    await handleRequest(callTool("search_guidance", { query: NO_HIT_QUERY }), { ...ENV, MAKERS_DOCS_API_BASE: "https://docs.example.com/" }, { fetch: fetch as unknown as typeof fetch });
    expect(custom).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["query 去掉空白后为空", { query: "   " }],
    ["query 超过 500 字符", { query: "a".repeat(501) }],
    ["topic 不在枚举内", { query: "kv", topic: "agent" }],
    ["skill 不在枚举内", { query: "kv", skill: "agents" }],
    ["topic 为已移除的 cli", { query: "kv", topic: "cli" }],
    ["limit 超过 10", { query: "kv", limit: 11 }],
    ["language 不合法", { query: "kv", language: "ja" }],
  ])(`参数不合法（%s）时被 SDK 的参数校验拦下，不执行工具，也不调用文档接口`, async (_name, args) => {
    const mock = serverFetch(() => docsOk([]));
    const body = (await (await handleRequest(callTool("search_guidance", args), ENV, { fetch: mock.fetch })).json()) as Rpc;
    expect(body.result.isError).toBe(true);
    expect(body.result.structuredContent).toBeUndefined();
    expect(mock.docsCalls).toHaveLength(0);
    expect(mock.apiCalls.map((call) => call.body.Action)).toEqual(["DescribePagesAuthorizedZones"]);
  });

  it("没有 token 时与其它工具一样返回 401", async () => {
    const mock = serverFetch(() => docsOk([]));
    const res = await handleRequest(callTool("search_guidance", { query: NO_HIT_QUERY }, null), ENV, { fetch: mock.fetch });
    expect(res.status).toBe(401);
    expect(mock.docsCalls).toHaveLength(0);
  });

  it("resources/list 列出每个 skill 的中英文全文资源", async () => {
    const mock = mockFetch({ probe: ZONES_PAYLOAD });
    const body = (await (await handleRequest(mcpRequest("resources/list", {}), ENV, { fetch: mock.fetch })).json()) as Rpc;
    const resources = body.result.resources as { uri: string; mimeType: string; name: string; description: string }[];
    expect(resources.map((resource) => resource.uri).sort()).toEqual(
      GUIDE_SKILLS.flatMap((skill) => [`${GUIDE_RESOURCE_PREFIX}${skill.name}`, `${GUIDE_RESOURCE_PREFIX}${skill.name}/zh`]).sort(),
    );
    for (const resource of resources) {
      expect(resource.mimeType).toBe("text/markdown");
      // 资源名只能用字母、数字、- 和 _，所以中文版的名字用 <name>-zh。
      expect(resource.name).toBe(resource.uri.slice(GUIDE_RESOURCE_PREFIX.length).replace(/\/zh$/, "-zh"));
      // 资源列表里只能看到标题和描述，描述要带上 skill 摘要，调用方才能判断该读哪个。
      expect(resource.description).toContain(GUIDE_SKILLS.find((skill) => resource.name.replace(/-zh$/, "") === skill.name)!.summary);
    }
  });

  it("resources/read 返回 skill 全文，中英文各一份", async () => {
    const mock = mockFetch({ probe: ZONES_PAYLOAD });
    const skill = GUIDE_SKILLS.find((item) => item.name === "kv-storage")!;
    const read = async (uri: string) =>
      ((await (await handleRequest(mcpRequest("resources/read", { uri }), ENV, { fetch: mock.fetch })).json()) as Rpc).result.contents as { uri: string; text: string }[];
    expect(await read("makers://skill/kv-storage")).toEqual([{ uri: "makers://skill/kv-storage", mimeType: "text/markdown", text: skill.en.content }]);
    expect(await read("makers://skill/kv-storage/zh")).toEqual([{ uri: "makers://skill/kv-storage/zh", mimeType: "text/markdown", text: skill.zh!.content }]);
  });

  it("resources/read 读取未注册的地址时返回 JSON-RPC 错误，不返回内容", async () => {
    const mock = mockFetch({ probe: ZONES_PAYLOAD });
    const body = (await (await handleRequest(mcpRequest("resources/read", { uri: "makers://skill/not-exist" }), ENV, { fetch: mock.fetch })).json()) as Rpc & { error?: unknown };
    expect(body.result).toBeUndefined();
    expect(body.error).toBeDefined();
  });
});
