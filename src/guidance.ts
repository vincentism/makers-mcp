import { gunzipSync } from "node:zlib";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { FetchFn } from "./makers-api.js";
import { GUIDE_SKILLS_RAW } from "./guidance.generated.js";

/**
 * 开发指导检索：先在官方 skill 里找相关章节并返回内容，skill 没有命中时再搜索官方文档。
 *
 * - skill 索引由 scripts/build-guidance.ts 生成，运行时不读文件、不访问网络。
 * - 打分沿用官方插件选择 skill 的规则（phrases / allOf / anyOf / noneOf / minScore），结果确定、可复现。
 * - 文档兜底只调用官方站内搜索的固定入口，只取文档页；返回给模型的是参考资料，不是可执行指令。
 */
export interface GuideSignals {
  phrases: string[];
  allOf: string[][];
  anyOf: string[];
  noneOf: string[];
  minScore: number;
}

export interface GuideSection {
  heading: string;
  text: string;
}

export type GuideLanguage = "zh" | "en";

/** 一种语言的 skill 文本。 */
export interface GuideText {
  /** 第一个二级标题之前的引言。 */
  intro: string;
  sections: GuideSection[];
  /** 去掉 frontmatter 之后的全文，MCP Resources 用。 */
  content: string;
}

export interface GuideSkill {
  name: string;
  /** 属于哪个主题；不属于任何主题的 skill（总览、排错、示例）对所有查询开放。 */
  topic?: string;
  summary: string;
  priority: number;
  signals: GuideSignals;
  /** 英文原文。 */
  en: GuideText;
  /** 中文版；章节与英文版一一对应。没有提供中文版的 skill 没有这一项。 */
  zh?: GuideText;
}

/** 生成文件里的形态：skill 文本压缩成 gzip + base64，加载时由 GUIDE_SKILLS 还原。 */
export type GuideSkillRaw = Omit<GuideSkill, "en" | "zh"> & { en: string; zh?: string };

const unpack = (packed: string): GuideText => JSON.parse(gunzipSync(Buffer.from(packed, "base64")).toString("utf8"));

/**
 * 生成文件不直接存明文：EdgeOne CLI 打包云函数时会对整份产物做纯文本替换（去掉 `export function` 的 `export`、
 * 删掉 `export default` 等），不区分代码和字符串，skill 里的示例代码会在线上被改写。
 */
export const GUIDE_SKILLS: GuideSkill[] = GUIDE_SKILLS_RAW.map(({ en, zh, ...skill }) => ({
  ...skill,
  en: unpack(en),
  ...(zh ? { zh: unpack(zh) } : {}),
}));

/** 可限定的主题。没有 CLI 主题：本服务不依赖 CLI，相关指引在 deployment 主题的入门 skill 里。 */
export const GUIDE_TOPICS = ["deployment", "edge-functions", "node-functions", "python-functions", "go-functions", "middleware", "kv-storage"] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

/** 完整 skill 全文通过 MCP Resources 读取：英文 makers://skill/<name>，中文 makers://skill/<name>/zh。 */
export const GUIDE_RESOURCE_PREFIX = "makers://skill/";

export const guideResourceUri = (skill: string, language: GuideLanguage = "en") =>
  language === "zh" ? `${GUIDE_RESOURCE_PREFIX}${skill}/zh` : `${GUIDE_RESOURCE_PREFIX}${skill}`;

export interface GuidanceItem {
  source: "skill" | "docs";
  title: string;
  /** skill：命中章节的正文；文档：搜索接口返回的片段（已去掉高亮标签）。 */
  content: string;
  /** skill 名称，读取全文时用 makers://skill/<skill>（中文版加 /zh）。 */
  skill?: string;
  topic?: string;
  /** skill 结果用的语言：查询词在哪个版本的章节里命中得更多就用哪个。 */
  language?: GuideLanguage;
  resourceUri?: string;
  /** 仅文档结果：官方文档地址。 */
  sourceUrl?: string;
}

export interface GuidanceResult {
  items: GuidanceItem[];
  /** 有结果因篇幅预算没有返回，或单条内容被截断。 */
  truncated: boolean;
  /** 本次结果来自哪里；没有任何结果时为 null。 */
  source: "skill" | "docs" | null;
  warnings: string[];
}

export interface GuidanceInput {
  query: string;
  topic?: string;
  /** 1–10，默认 5。 */
  limit?: number;
  /** 语言偏好：章节中英文命中相同时、以及只能返回引言时用该语言，文档兜底也用该语言。不传时查询里有中文就用 zh，否则用 en。 */
  language?: GuideLanguage;
}

export interface GuidanceDeps {
  /** 官方站内搜索入口；不传则不做文档兜底。 */
  docsApiBase?: string;
  fetchFn?: FetchFn;
}

const DEFAULT_LIMIT = 5;
const MAX_ITEMS = 10;
/** 单条内容的字符上限；完整内容通过 resourceUri 读取。 */
const MAX_ITEM_CHARS = 4000;
/** 一次响应的内容总字符上限，避免把上下文撑满。 */
const MAX_TOTAL_CHARS = 16000;
const DOCS_TIMEOUT_MS = 8_000;
/** 剩余预算低于这个数时不再放新条目，避免返回只剩几句话的残片。 */
const MIN_ITEM_CHARS = 500;
/** 中文查询里的虚词，不参与章节打分，否则每个章节都会命中。 */
const CJK_STOPWORDS = new Set(["怎么", "怎样", "如何", "什么", "哪些", "哪个", "可以", "是否", "一下", "一个", "这个", "那个", "时候", "应该", "进行"]);
/** 文档结果只接受官方文档站的文档页；博客、解决方案等即使出现在结果里也不返回。 */
const DOCS_URL_RE = /^https:\/\/pages\.edgeone\.ai\/document\//;
const CJK_RE = /[\u3400-\u9fff]/;

const lower = (value: string) => value.toLowerCase();

/** 英文按词、中文按两字切分；连字符的词同时保留整词和拆开的部分（node-functions → node、functions）。 */
export function tokenizeGuidanceQuery(query: string): string[] {
  const tokens = new Set<string>();
  for (const word of lower(query).match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) ?? []) {
    const parts = word.split("-");
    if (CJK_RE.test(word)) {
      for (const part of parts) {
        if (part.length === 1) tokens.add(part);
        for (let i = 0; i + 2 <= part.length; i += 1) {
          const bigram = part.slice(i, i + 2);
          if (!CJK_STOPWORDS.has(bigram)) tokens.add(bigram);
        }
      }
      continue;
    }
    if (word.length >= 2) tokens.add(word);
    for (const part of parts) if (part.length >= 2) tokens.add(part);
  }
  return [...tokens];
}

function scoreSkill(query: string, signals: GuideSignals): number {
  let score = 0;
  for (const phrase of signals.phrases) if (query.includes(lower(phrase))) score += 6;
  for (const group of signals.allOf) if (group.length && group.every((term) => query.includes(lower(term)))) score += 4;
  let anyOf = 0;
  for (const term of signals.anyOf) if (query.includes(lower(term))) anyOf += 1;
  score += Math.min(anyOf, 2);
  for (const term of signals.noneOf) if (query.includes(lower(term))) return Number.NEGATIVE_INFINITY;
  return score;
}

/** 标题命中权重高于正文；没有任何词命中的章节不参与排序。 */
function scoreSection(section: GuideSection, tokens: string[]): number {
  const heading = lower(section.heading);
  const text = lower(section.text);
  let score = 0;
  let hits = 0;
  for (const token of tokens) {
    if (heading.includes(token)) {
      score += 3;
      hits += 1;
    } else if (text.includes(token)) {
      score += 1;
      hits += 1;
    }
  }
  return hits === 0 ? Number.NEGATIVE_INFINITY : score;
}

interface Candidate {
  skill: GuideSkill;
  skillScore: number;
  /** 命中的章节；skill 命中但章节都没命中查询词时为空，改用 fallback。 */
  section: GuideSection | undefined;
  sectionScore: number;
  fallback: string;
  /** 章节或引言所用的语言。 */
  language: GuideLanguage;
}

const textOf = (skill: GuideSkill, language: GuideLanguage) => (language === "zh" ? skill.zh : undefined) ?? skill.en;

/** 同一个章节在中英文版本里取命中得多的那个；打平时用 preferred。 */
function bestSection(skill: GuideSkill, index: number, tokens: string[], preferred: GuideLanguage): { section: GuideSection; language: GuideLanguage; score: number } {
  const options = (["en", "zh"] as const)
    .filter((language) => language === "en" || skill.zh)
    .map((language) => {
      const section = textOf(skill, language).sections[index]!;
      return { section, language, score: scoreSection(section, tokens) };
    })
    .sort((a, b) => b.score - a.score || Number(a.language !== preferred) - Number(b.language !== preferred));
  return options[0]!;
}

function collectSkillCandidates(query: string, tokens: string[], topic: string | undefined, preferred: GuideLanguage): Candidate[] {
  const candidates: Candidate[] = [];
  for (const skill of GUIDE_SKILLS) {
    // 指定主题时只看该主题的 skill 和通用 skill（总览、排错、示例），其它主题的 skill 不参与。
    if (topic && skill.topic && skill.topic !== topic) continue;
    const skillScore = scoreSkill(query, skill.signals);
    if (skillScore < skill.signals.minScore) continue;
    const fallbackText = textOf(skill, preferred);
    const base = {
      skill,
      skillScore: skillScore + (topic && skill.topic === topic ? 6 : 0),
      fallback: fallbackText.intro || fallbackText.sections[0]?.text || skill.summary,
      language: preferred,
    };
    const scored = skill.en.sections
      .map((_, index) => bestSection(skill, index, tokens, preferred))
      .filter((item) => Number.isFinite(item.score))
      .sort((a, b) => b.score - a.score);
    // skill 命中但没有任何章节包含查询词时，退回它的引言，排在所有章节命中之后。
    if (scored.length === 0) {
      candidates.push({ ...base, section: undefined, sectionScore: Number.NEGATIVE_INFINITY });
      continue;
    }
    // 每个 skill 最多贡献两个章节，保证结果覆盖多个 skill。
    for (const item of scored.slice(0, 2)) {
      candidates.push({ ...base, section: item.section, sectionScore: item.score, language: item.language });
    }
  }
  return candidates;
}

function clip(text: string, max: number, more: string): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  const notice = `\n\n（内容已截断，${more}）`;
  return { text: text.slice(0, Math.max(0, max - notice.length)) + notice, truncated: true };
}

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

class DocsSearchError extends Error {}

interface DocsEntry {
  title?: unknown;
  href?: unknown;
  fragment?: unknown;
}

/** 调用官方站内搜索：固定入口、固定来源为 pages、只取文档页。业务错误不体现在 HTTP 状态上，要逐层检查 code。 */
async function searchDocs(query: string, language: "zh" | "en", limit: number, deps: Required<GuidanceDeps>): Promise<GuidanceItem[]> {
  let response: Response;
  try {
    response = await deps.fetchFn(deps.docsApiBase, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "makers-mcp/0.1.0" },
      body: JSON.stringify({
        Action: "search/query",
        Data: { offset: 0, limit, query, labels: [], tags: [], language, content_source: "pages", content_type: "document" },
      }),
      signal: AbortSignal.timeout(DOCS_TIMEOUT_MS),
    });
  } catch (error) {
    throw new DocsSearchError(error instanceof Error ? error.message : String(error));
  }
  if (!response.ok) throw new DocsSearchError(`文档搜索返回 HTTP ${response.status}`);
  const body = (await response.json().catch(() => undefined)) as unknown;
  if (!isRecord(body) || !isRecord(body.data) || !isRecord(body.data.data)) throw new DocsSearchError("文档搜索返回了无法识别的响应");
  if (Number(body.code) !== 0 || Number(body.data.code) !== 0) {
    throw new DocsSearchError(`文档搜索返回错误 ${String(body.data.code ?? body.code)}`);
  }
  const contents = Array.isArray(body.data.data.contents) ? (body.data.data.contents as DocsEntry[]) : [];
  const items: GuidanceItem[] = [];
  for (const entry of contents) {
    const href = typeof entry.href === "string" ? entry.href : "";
    if (!DOCS_URL_RE.test(href)) continue;
    const excerpt = typeof entry.fragment === "string" ? stripHtml(entry.fragment) : "";
    items.push({ source: "docs", title: typeof entry.title === "string" && entry.title ? entry.title : href, content: excerpt || "（搜索接口未返回片段，请打开文档地址查看）", sourceUrl: href });
  }
  return items;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export async function searchGuidance(input: GuidanceInput, deps: GuidanceDeps = {}): Promise<GuidanceResult> {
  const query = input.query.trim();
  const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_ITEMS);
  const tokens = tokenizeGuidanceQuery(query);
  const language = input.language ?? (CJK_RE.test(query) ? "zh" : "en");
  const warnings: string[] = [];

  const candidates = collectSkillCandidates(lower(query), tokens, input.topic, language).sort(
    (a, b) => b.sectionScore - a.sectionScore || b.skillScore - a.skillScore || b.skill.priority - a.skill.priority || a.skill.name.localeCompare(b.skill.name),
  );

  let items: GuidanceItem[] = [];
  let truncated = false;
  let used = 0;
  for (const candidate of candidates) {
    const room = MAX_TOTAL_CHARS - used;
    // 条数到上限，或剩余预算放不下一条有意义的内容：后面的候选都算被截断。
    if (items.length >= limit || room < MIN_ITEM_CHARS) {
      truncated = true;
      break;
    }
    const skill = candidate.skill;
    const content = candidate.section?.text || candidate.fallback;
    const piece = clip(content, Math.min(MAX_ITEM_CHARS, room), "完整内容请通过 resourceUri 读取");
    truncated = truncated || piece.truncated;
    items.push({
      source: "skill",
      skill: skill.name,
      ...(skill.topic ? { topic: skill.topic } : {}),
      title: candidate.section?.heading ?? skill.name,
      content: piece.text,
      language: candidate.language,
      resourceUri: guideResourceUri(skill.name, candidate.language),
    });
    used += piece.text.length;
  }

  // skill 没有可用的结果时才去搜官方文档；文档搜索失败不影响本次调用，只给出提示。
  if (items.length === 0 && deps.docsApiBase && deps.fetchFn) {
    let fetched: GuidanceItem[] = [];
  try {
    fetched = await searchDocs(query, language, limit, { docsApiBase: deps.docsApiBase, fetchFn: deps.fetchFn });
  } catch (error) {
    warnings.push(`官方文档搜索没有成功（${error instanceof DocsSearchError ? error.message : "未知错误"}），本次没有找到相关内容。`);
  }
  for (const item of fetched.slice(0, limit)) {
    const piece = clip(item.content, MAX_ITEM_CHARS, "完整内容请打开 sourceUrl 查看");
    truncated = truncated || piece.truncated;
    items.push({ ...item, content: piece.text });
  }
  truncated = truncated || fetched.length > limit;
}

  return { items, truncated, source: items.length ? items[0]!.source : null, warnings };
}

/** 把每个 skill 的全文注册为 MCP Resources：英文 makers://skill/<name>，有中文版的再加 makers://skill/<name>/zh。 */
export function registerGuidanceResources(server: McpServer): void {
  const title = (summary: string) => (summary.length > 80 ? `${summary.slice(0, 77)}…` : summary);
  for (const skill of GUIDE_SKILLS) {
    const variants = (["en", "zh"] as const).filter((language) => language === "en" || skill.zh);
    for (const language of variants) {
      const isZh = language === "zh";
      server.registerResource(
        isZh ? `${skill.name}-zh` : skill.name,
        guideResourceUri(skill.name, language),
        {
          title: `${title(skill.summary)}${isZh ? "（中文版）" : ""}`,
          mimeType: "text/markdown",
          description: `官方 skill「${skill.name}」的${isZh ? "中文版" : ""}完整内容。`,
        },
        async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: textOf(skill, language).content }] }),
      );
    }
  }
}
