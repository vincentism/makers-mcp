import { gunzipSync } from "node:zlib";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { FetchFn } from "./makers-api.js";
import { GUIDE_SKILLS_RAW } from "./guidance.generated.js";

/**
 * 开发指导检索：先在官方 skill 里找与查询相关的段落（引言或章节）并返回内容，skill 没有命中时再搜索官方文档。
 *
 * - skill 索引由 scripts/build-guidance.ts 生成，运行时不读文件、不访问网络。
 * - 所有 skill 的段落都参与检索；skill 的 promptSignals（phrases / allOf / anyOf / noneOf / minScore）只影响排序，
 *   其中 noneOf 仍然用来排除不适用的情况（查询在问别的平台）。结果确定、可复现。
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

/** 可以按名称限定的 skill；和注册的全文资源一一对应。 */
export const GUIDE_SKILL_NAMES = GUIDE_SKILLS.map((skill) => skill.name) as [string, ...string[]];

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
  /** skill 结果用的语言，就是本次查询指定的语言（不传时按查询里有没有中文判断）。 */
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
  /** 只在该 skill（及它指定的语言版本）里找；由调用方按工具描述里的路由表选定。 */
  skill?: string;
  /** 1–10，默认 5。 */
  limit?: number;
  /** 返回文本的语言，文档兜底也用该语言。不传时查询里有中文就用 zh，否则用 en。中英文版段落一一对应，任一语言的版本命中都会被搜到。 */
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
/**
 * 中文查询里不参与打分的词，切分前先整体剔除，避免产生跨词边界的片段（「怎么部署」里的「么部」）。
 * 除了虚词，还包括「访问」「使用」这类通用动词：它们只出现在少数段落里，会被当成稀有词加权，压过真正要查的名词（「访问 PostgreSQL」）。
 */
const CJK_STOPWORDS = new Set([
  "怎么", "怎样", "如何", "什么", "为什么", "为何", "哪些", "哪个", "能否", "可以", "是否", "一下", "一个", "这个", "那个", "时候", "应该", "进行", "帮我", "请问",
  "访问", "使用", "调用", "创建", "添加", "删除", "修改", "查看", "获取", "读取", "写入", "实现", "处理", "支持", "开发",
]);
const CJK_STOPWORD_RE = new RegExp([...CJK_STOPWORDS].join("|"), "g");
/** 文档结果只接受官方文档站的文档页；博客、解决方案等即使出现在结果里也不返回。 */
const DOCS_URL_RE = /^https:\/\/pages\.edgeone\.ai\/document\//;
const CJK_RE = /[\u3400-\u9fff]/;

const lower = (value: string) => value.toLowerCase();

/** 三个字符以内的英文词或数字（go、sse、kv）按整词匹配，否则会命中 google、assert 这类词的中间部分；更长的词和中文仍按子串匹配（deploy 命中 deployment）。 */
const SHORT_TOKEN_RE = /^[a-z0-9]{1,3}$/;
const wholeWordRes = new Map<string, RegExp>();
const hasToken = (text: string, token: string): boolean => {
  if (!SHORT_TOKEN_RE.test(token)) return text.includes(token);
  let re = wholeWordRes.get(token);
  if (!re) wholeWordRes.set(token, (re = new RegExp(`(?<![\\p{L}\\p{N}])${token}(?![\\p{L}\\p{N}])`, "u")));
  return re.test(text);
};

/**
 * 英文按词、中文按两字切分；连字符的词同时保留整词和拆开的部分（node-functions → node、functions）。
 * 带点的名称（Next.js、Node.js）只保留整体：拆出来的「js」几乎每个段落都有，会让不相关的段落过命中门槛。
 */
export function tokenizeGuidanceQuery(query: string): string[] {
  const tokens = new Set<string>();
  for (const word of lower(query).match(/[\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+)*/gu) ?? []) {
    const parts = word.split("-");
    if (CJK_RE.test(word)) {
      for (const part of parts) {
        // 原本就是单字的词照常保留；剔除虚词后剩下的单字（「为什么」里的「为」）太泛，不要。
        if (part.length === 1) tokens.add(part);
        for (const piece of part.split(CJK_STOPWORD_RE)) {
          for (let i = 0; i + 2 <= piece.length; i += 1) tokens.add(piece.slice(i, i + 2));
        }
      }
      continue;
    }
    if (word.length < 2) continue;
    tokens.add(word);
    if (word.includes(".")) continue;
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

/**
 * 可检索的段落：引言（第一个二级标题之前的部分，标题取一级标题）或一个章节。
 * 引言里有运行时限制、不可用的 API 这类关键提示，所以和章节一样参与检索。
 */
interface Chunk {
  heading: string;
  text: string;
}

const chunksOf = (text: GuideText): Chunk[] => [{ heading: text.intro.match(/^# (.+)$/m)?.[1] ?? "", text: text.intro }, ...text.sections];

/**
 * 标题命中权重高于正文。每个查询词按稀有程度加权（weight）：出现在越多段落里的词权重越低，
 * 这样「函数」「项目」这类几乎每段都有的词不会把不相关的段落顶上来。hits 是命中的查询词个数，不带权重。
 */
function scoreChunk(chunk: LowerChunk, tokens: string[], weight: Map<string, number>): { score: number; hits: number } {
  let score = 0;
  let hits = 0;
  for (const token of tokens) {
    const w = weight.get(token) ?? 1;
    if (hasToken(chunk.heading, token)) {
      score += 3 * w;
      hits += 1;
    } else if (hasToken(chunk.text, token)) {
      score += w;
      hits += 1;
    }
  }
  return { score, hits };
}

interface LowerChunk {
  heading: string;
  text: string;
}

/**
 * 查询词不超过两个时命中一个词就算相关；查询词更多时至少要命中两个。
 * 否则长问句会被只含一个泛泛的词的段落接住（例如问到自定义域名，却因为带有「函数」二字返回「基础函数」）。
 */
export const minHitsForQuery = (tokenCount: number): number => (tokenCount <= 2 ? 1 : 2);

/** 查询点名了某个 skill、并且除标识词外还有至少这么多个词时，视为长问句：该 skill 的段落至少要命中 LONG_QUERY_HITS 个具体词。 */
const LONG_QUERY_TOKENS = 8;
const LONG_QUERY_HITS = 3;
/** 查询里用来点名 skill 的标识词（「边缘函数」「kv storage」里的词）在段落打分中的权重系数。 */
const IDENTITY_WEIGHT = 0.25;

/** 查询的特征词命中某个 skill 的 promptSignals 时，该 skill 的段落整体加分；特征词只影响排序，不决定能不能被搜到。 */
const MAX_SIGNAL_BOOST = 6;
/** 权重达到这个值的查询词算稀有词：只出现在一到两个段落里（权重 1 / 0.77；三个段落是 0.68）。 */
const RARE_WEIGHT = 0.75;

/** 查询明确在问别的平台（各 skill 的 noneOf）时，内置 skill 都不适用，直接去搜官方文档。 */
const OTHER_PLATFORM_TERMS = [...new Set(GUIDE_SKILLS.flatMap((skill) => skill.signals.noneOf.map(lower)))];

interface Candidate {
  skill: GuideSkill;
  skillScore: number;
  /** 段落得分加上 skill 特征词加分，用来排序。 */
  rank: number;
  /** 命中的段落，文本是指定语言的版本；skill 特征词命中但没有任何段落含查询词时为空，改用引言。 */
  chunk: Chunk | undefined;
  fallback: string;
  language: GuideLanguage;
}

const textOf = (skill: GuideSkill, language: GuideLanguage) => (language === "zh" ? skill.zh : undefined) ?? skill.en;

/** 没有命中章节时退回的内容：引言，引言为空时用摘要。 */
const candidateFallback = (intro: Chunk | undefined, skill: GuideSkill): string => intro?.text.trim() || skill.summary;
/** 作为结果返回的段落至少要有这么多字符；现有 skill 里除排错 skill 的引言（9 / 29 字符）外，最短的段落也有 90 字符。 */
const MIN_CONTENT_CHARS = 40;

/** 每个查询词的权重：1 / (1 + log10(含该词的段落数))。只在一个段落里出现的词权重是 1，10 个段落里是 0.5，100 个段落里约 0.33。中英文版算同一段落。 */
function tokenWeights(scope: LowerChunk[][][], tokens: string[]): Map<string, number> {
  const weights = new Map<string, number>();
  for (const token of tokens) {
    let count = 0;
    for (const variants of scope) {
      for (let index = 0; index < Math.min(...variants.map((chunks) => chunks.length)); index += 1) {
        if (variants.some((chunks) => hasToken(chunks[index]!.heading, token) || hasToken(chunks[index]!.text, token))) count += 1;
      }
    }
    if (count > 0) weights.set(token, 1 / (1 + Math.log10(count)));
  }
  return weights;
}

/** 指定 skill 时只看它；否则指定主题时只看该主题的 skill 和通用 skill（总览、排错、示例），其它主题的 skill 不参与。 */
const inScope = (skill: GuideSkill, skillName: string | undefined, topic: string | undefined): boolean =>
  skillName ? skill.name === skillName : !topic || !skill.topic || skill.topic === topic;

/**
 * 所有 skill 的段落都参与检索，skill / topic 只用来缩小范围。中英文版的段落一一对应，
 * 按任意一个语言的版本命中来挑选段落，返回的文本固定用指定语言。
 */
function collectSkillCandidates(query: string, tokens: string[], skillName: string | undefined, topic: string | undefined, language: GuideLanguage): Candidate[] {
  if (OTHER_PLATFORM_TERMS.some((term) => query.includes(term))) return [];
  const skills = GUIDE_SKILLS.filter((skill) => inScope(skill, skillName, topic));
  const variantsOf = (skill: GuideSkill) => (["en", "zh"] as const).filter((variant) => variant === "en" || skill.zh).map((variant) => chunksOf(textOf(skill, variant)));
  const lowered = new Map(skills.map((skill) => [skill, variantsOf(skill).map((chunks) => chunks.map((chunk) => ({ heading: lower(chunk.heading), text: lower(chunk.text) }))) ]));
  const weights = tokenWeights([...lowered.values()], tokens);
  // 稀有词：在这批段落里最多出现在两个段落里（weight ≥ 0.75）。段落只要命中一个就算相关，
  // 不受「至少命中两个查询词」的限制：「边缘函数 访问 PostgreSQL」里讲 PostgreSQL 的那一节只命中这一个词。
  const rare = tokens.filter((token) => (weights.get(token) ?? 0) >= RARE_WEIGHT);

  const candidates: Candidate[] = [];
  for (const skill of skills) {
    const variants = variantsOf(skill);
    const lowerVariants = lowered.get(skill)!;
    const output = language === "zh" && skill.zh ? variants[1]! : variants[0]!;
    const skillScore = scoreSkill(query, skill.signals);
    // 出现在 skill 名称或标题里的特征词短语（如「边缘函数」「kv storage」）只说明该查哪个 skill，不说明该看哪一段。
    // 查询里去掉这些短语后剩下的词（「边缘函数限制」里的「限制」）才是问句具体要问的内容。
    // 其它短语（入门 skill 的「创建项目」「回滚」等）本身就是要找的内容，不算标识词。
    const identity = lower([skill.name.replace(/-/g, " "), ...variants.map((chunks) => chunks[0]?.heading ?? "")].join(" "));
    const identityPhrases = skill.signals.phrases.map(lower).filter((phrase) => identity.includes(phrase) && query.includes(phrase));
    const own = identityPhrases.length ? tokens.filter((token) => !identityPhrases.some((phrase) => phrase.includes(token) || token.includes(phrase))) : tokens;
    // 标识词在打分时降权：否则 skill 的引言（标题就是「边缘函数」）会压过真正回答问题的章节。
    const identityTokens = new Set(tokens.filter((token) => !own.includes(token)));
    const skillWeights = identityTokens.size ? new Map([...weights].map(([token, w]) => [token, identityTokens.has(token) ? w * IDENTITY_WEIGHT : w])) : weights;
    // 覆盖率只看这批段落里出现过的具体词，分词产生的、哪儿都没有的词不算。
    const known = own.filter((token) => weights.has(token));
    const coverageBase = known.length || own.length;
    // 问句很长时（去掉标识词后还有不少词），段落必须覆盖足够多的具体词，不能只沾到「函数」「配置」这样的泛泛的词。
    const requireSpecific = identityPhrases.length > 0 && own.length >= LONG_QUERY_TOKENS;
    const scored: { index: number; rank: number }[] = [];
    // 特征词加分按段落覆盖了多少具体查询词打折：段落只沾到一两个词时，skill 再对口也排不到前面。
    const boost = Math.min(skillScore, MAX_SIGNAL_BOOST) + (topic && skill.topic === topic ? MAX_SIGNAL_BOOST : 0);
    for (let index = 0; index < Math.min(...lowerVariants.map((chunks) => chunks.length)); index += 1) {
      const bestOf = (words: string[]) =>
        lowerVariants.map((chunks) => scoreChunk(chunks[index]!, words, skillWeights)).reduce((top, item) => (item.score > top.score ? item : top));
      const all = bestOf(tokens);
      const ownHits = own === tokens ? all.hits : Math.max(...lowerVariants.map((chunks) => scoreChunk(chunks[index]!, own, skillWeights).hits));
      const rareHit = rare.some((token) => lowerVariants.some((chunks) => hasToken(chunks[index]!.heading, token) || hasToken(chunks[index]!.text, token)));
      // 段落要么命中稀有词，要么覆盖足够多的查询词或具体词（「边缘函数 EventContext」里的 EventContext）。
      if (!rareHit && all.hits < minHitsForQuery(tokens.length) && ownHits < minHitsForQuery(own.length)) continue;
      if (!rareHit && requireSpecific && ownHits < LONG_QUERY_HITS) continue;
      scored.push({ index, rank: all.score + boost * Math.sqrt(ownHits / coverageBase) });
    }
    const base = {
      skill,
      skillScore,
      fallback: candidateFallback(output[0], skill),
      language,
    };
    // 正文太短的段落（排错 skill 只有一句话的引言）对调用方没有价值，命中了也不返回。
    const hits = scored.filter((item) => output[item.index]!.text.trim().length >= MIN_CONTENT_CHARS);
    // 没有可用的段落时，如果特征词命中就退回它的引言，排在所有段落命中之后；引言同样要有足够的内容。
    if (hits.length === 0) {
      const fallback = candidateFallback(output[0], skill);
      if (skillScore >= skill.signals.minScore && fallback.length >= MIN_CONTENT_CHARS) {
        candidates.push({ ...base, fallback, rank: Number.NEGATIVE_INFINITY, chunk: undefined });
      }
      continue;
    }
    hits.sort((a, b) => b.rank - a.rank);
    // 每个 skill 最多贡献两个段落，保证结果覆盖多个 skill。
    for (const item of hits.slice(0, 2)) {
      candidates.push({ ...base, rank: item.rank, chunk: output[item.index] });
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
async function searchDocs(query: string, language: "zh" | "en", fetchLimit: number, deps: Required<GuidanceDeps>): Promise<GuidanceItem[]> {
  let response: Response;
  try {
    response = await deps.fetchFn(deps.docsApiBase, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "makers-mcp/0.1.0" },
      body: JSON.stringify({
        Action: "search/query",
        Data: { offset: 0, limit: fetchLimit, query, labels: [], tags: [], language, content_source: "pages", content_type: "document" },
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

/** 文档搜索接口不支持按主题过滤（labels、tags 为空）：指定了 topic 时多取一些结果，把标题或地址里带该主题的排在前面，其余保持原顺序。 */
function preferTopic(items: GuidanceItem[], topic: string): GuidanceItem[] {
  const needles = [topic, topic.replace(/-/g, " "), topic.replace(/-/g, "")];
  const matches = (item: GuidanceItem) => needles.some((needle) => lower(`${item.title} ${item.sourceUrl ?? ""}`).includes(needle));
  return [...items.filter(matches), ...items.filter((item) => !matches(item))];
}

/** 没有查到内容时告诉调用方可以读哪些全文，避免它把「没查到」当成「没有这项功能」。 */
function noResultHint(skillName: string | undefined, topic: string | undefined, language: GuideLanguage): string {
  const skills = GUIDE_SKILLS.filter((skill) => inScope(skill, skillName, topic));
  return `可以读取 skill 全文：${skills.map((skill) => guideResourceUri(skill.name, language)).join("，")}`;
}

/**
 * 文档搜索对无关的问题也会返回结果：标题、片段或地址里至少要含一个查询词才算相关。
 * 只有一个查询词时不设这道门槛，因为它可能是缩写（SSE），文档里写的是全称。
 */
const mentionsQuery = (item: GuidanceItem, tokens: string[]): boolean =>
  tokens.length < 2 || tokens.some((token) => lower(`${item.title} ${item.content} ${item.sourceUrl ?? ""}`).includes(token));

const ALL_SKILL_TEXT = GUIDE_SKILLS.map((skill) => lower(skill.en.content + (skill.zh?.content ?? "")));
/** 查询里内置 skill 完全没出现过的英文产品名（claude、agents）。只看四个字母以上的英文词，中文查询里的专有名词无法这样判断。 */
const unknownNames = (tokens: string[]): string[] => tokens.filter((token) => /^[a-z]{4,}$/.test(token) && !ALL_SKILL_TEXT.some((text) => text.includes(token)));

export async function searchGuidance(input: GuidanceInput, deps: GuidanceDeps = {}): Promise<GuidanceResult> {
  const query = input.query.trim();
  const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_ITEMS);
  const tokens = tokenizeGuidanceQuery(query);
  const language = input.language ?? (CJK_RE.test(query) ? "zh" : "en");
  const warnings: string[] = [];

  const candidates = collectSkillCandidates(lower(query), tokens, input.skill, input.topic, language).sort(
    (a, b) => b.rank - a.rank || b.skillScore - a.skillScore || b.skill.priority - a.skill.priority || a.skill.name.localeCompare(b.skill.name),
  );

  let items: GuidanceItem[] = [];
  let truncated = false;
  let used = 0;
  // 真正命中了章节的条数；只退回引言的条目不算，这种结果不足以回答问题。
  let matched = 0;
  for (const candidate of candidates) {
    const room = MAX_TOTAL_CHARS - used;
    // 条数到上限，或剩余预算放不下一条有意义的内容：后面的候选都算被截断。
    if (items.length >= limit || room < MIN_ITEM_CHARS) {
      truncated = true;
      break;
    }
    const skill = candidate.skill;
    const content = candidate.chunk?.text || candidate.fallback;
    const piece = clip(content, Math.min(MAX_ITEM_CHARS, room), "完整内容请通过 resourceUri 读取");
    truncated = truncated || piece.truncated;
    if (candidate.chunk) matched += 1;
    items.push({
      source: "skill",
      skill: skill.name,
      ...(skill.topic ? { topic: skill.topic } : {}),
      // 引言的一级标题可能为空，这时用 skill 名称。
      title: candidate.chunk?.heading || skill.name,
      content: piece.text,
      language,
      resourceUri: guideResourceUri(skill.name, language),
    });
    used += piece.text.length;
  }

  // skill 没有命中任何章节，或查询里有内置 skill 完全没出现过的产品名时，去搜官方文档；文档搜索失败不影响本次调用，只给出提示。
  let docsError: string | undefined;
  const unknown = unknownNames(tokens);
  if ((matched === 0 || unknown.length > 0) && deps.docsApiBase && deps.fetchFn) {
    let fetched: GuidanceItem[] = [];
    try {
      fetched = (await searchDocs(query, language, input.topic ? Math.min(limit * 3, MAX_ITEMS * 3) : limit, { docsApiBase: deps.docsApiBase, fetchFn: deps.fetchFn })).filter((item) => mentionsQuery(item, tokens));
      if (input.topic) fetched = preferTopic(fetched, input.topic);
    } catch (error) {
      docsError = error instanceof DocsSearchError ? error.message : "未知错误";
    }
    // 查询里有 skill 没有的产品名时，skill 的结果多半只是沾边（「Claude Agent SDK」命中只含 sdk 的段落），文档结果排在前面。
    const docsItems = fetched.slice(0, unknown.length > 0 ? limit : Math.max(limit - items.length, 0)).map((item) => ({ ...item, content: clip(item.content, MAX_ITEM_CHARS, "完整内容请打开 sourceUrl 查看").text }));
    truncated = truncated || fetched.length > docsItems.length || items.length + docsItems.length > limit;
    items = unknown.length > 0 ? [...docsItems, ...items].slice(0, limit) : [...items, ...docsItems];
    if (docsItems.length > 0 && input.topic) {
      warnings.push(`官方文档搜索不支持按主题过滤，以下文档结果不一定属于主题「${input.topic}」；标题或地址含该主题的条目已排在前面。`);
    }
  }

  if (items.length === 0) {
    warnings.push(docsError ? `官方文档搜索没有成功（${docsError}），本次没有找到相关内容。${noResultHint(input.skill, input.topic, language)}` : `本次没有找到相关内容。${noResultHint(input.skill, input.topic, language)}`);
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
          // 资源列表里只有标题和描述可看，描述带上摘要和主题，调用方才能判断该读哪个 skill 的全文。
          description: `官方 skill「${skill.name}」${isZh ? "中文版" : ""}的完整内容${skill.topic ? `，主题 ${skill.topic}` : ""}：${skill.summary}`,
        },
        async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: textOf(skill, language).content }] }),
      );
    }
  }
}
