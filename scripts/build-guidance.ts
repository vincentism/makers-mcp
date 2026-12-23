/**
 * 生成 src/guidance.generated.ts：把 skills/<name>/SKILL.md（及同目录的中文版 SKILL.zh.md）编译成 search_guidance 用的静态索引。
 *
 *   npm run build:guidance
 *
 * skill 内容更新后重新运行并一起提交；远程部署不需要这一步，构建时直接打包生成好的文件。
 * 中文版只在本仓库维护；它的二级标题必须与英文版数量相同、顺序一致，否则生成失败。
 * 运行时不读取文件、不访问网络。
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import type { GuideSkill, GuideSignals, GuideSkillRaw, GuideText } from "../src/guidance.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const skillsDir = join(root, "skills");
const outFile = join(root, "src", "guidance.generated.ts");
const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;

/** skill 名 → search_guidance 的 topic。没有列出的 skill 不属于任何 topic，任何查询都可能用到。 */
const TOPICS: Record<string, string> = {
  "getting-started": "deployment",
  "edge-functions": "edge-functions",
  "node-functions": "node-functions",
  "python-functions": "python-functions",
  "go-functions": "go-functions",
  middleware: "middleware",
  "kv-storage": "kv-storage",
};

const indentOf = (line: string) => line.length - line.trimStart().length;

function parseScalar(raw: string): unknown {
  const value = raw.trim();
  if (/^(["']).*\1$/.test(value)) return value.slice(1, -1);
  if (value === "[]") return [];
  if (value === "{}") return {};
  if (/^-?\d+$/.test(value)) return Number(value);
  if (value === "true" || value === "false") return value === "true";
  return value;
}

/** 只支持 skill frontmatter 用到的 YAML 子集：对象、字符串数组、折叠标量。 */
function parseBlock(lines: string[], start: number, indent: number): [Record<string, unknown>, number] {
  const result: Record<string, unknown> = {};
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const current = indentOf(line);
    if (current < indent) break;
    if (current > indent) throw new Error(`无法解析的缩进：${line}`);
    const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line.trim());
    if (!match) throw new Error(`无法解析的行：${line}`);
    const [, key, rest] = match;
    if (rest === "") {
      const next = lines[i + 1];
      if (next?.trimStart().startsWith("- ")) {
        const items: unknown[] = [];
        const itemIndent = indentOf(next);
        let j = i + 1;
        while (j < lines.length && lines[j].trimStart().startsWith("- ") && indentOf(lines[j]) === itemIndent) {
          items.push(parseScalar(lines[j].trimStart().slice(2)));
          j += 1;
        }
        result[key] = items;
        i = j;
      } else if (next && indentOf(next) > indent) {
        const [child, j] = parseBlock(lines, i + 1, indentOf(next));
        result[key] = child;
        i = j;
      } else {
        result[key] = null;
        i += 1;
      }
      continue;
    }
    if (rest === ">" || rest === ">-" || rest === "|" || rest === "|-") {
      const parts: string[] = [];
      let j = i + 1;
      while (j < lines.length && (!lines[j].trim() || indentOf(lines[j]) > indent)) {
        if (lines[j].trim()) parts.push(lines[j].trim());
        j += 1;
      }
      result[key] = rest.startsWith(">") ? parts.join(" ") : parts.join("\n");
      i = j;
      continue;
    }
    result[key] = parseScalar(rest);
    i += 1;
  }
  return [result, i];
}

function parseFrontmatter(text: string): Record<string, unknown> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error("缺少 frontmatter");
  return parseBlock(match[1].split(/\r?\n/), 0, 0)[0];
}

/** 按 `## ` 切章节；代码围栏里的 `##` 不算标题。第一段（第一个二级标题之前）作为 intro。 */
function splitSections(body: string): { intro: string; sections: { heading: string; text: string }[] } {
  const intro: string[] = [];
  const sections: { heading: string; text: string[] }[] = [];
  let current: { heading: string; text: string[] } | undefined;
  let fence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const heading = !fence && /^## (.+)$/.exec(line);
    if (heading) {
      current = { heading: heading[1]!.trim(), text: [] };
      sections.push(current);
    } else if (current) current.text.push(line);
    else intro.push(line);
  }
  const clean = (lines: string[]) => lines.join("\n").trim();
  return { intro: clean(intro), sections: sections.map((section) => ({ heading: section.heading, text: clean(section.text) })) };
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && !!item) : []);

/** 没有 promptSignals 的通用 skill 用哪些词匹配；描述正文里全是普通词，不能直接拿来当匹配词。 */
const GENERIC_PHRASES: Record<string, string[]> = {
  recipes: ["recipes", "recipe", "example", "示例", "样例", "模板"],
  troubleshooting: ["troubleshooting", "debug", "error", "报错", "排错", "排查", "失败", "不生效"],
};

function signalsOf(name: string, frontmatter: Record<string, unknown>): GuideSignals {
  const raw = (frontmatter.metadata as Record<string, unknown> | undefined)?.promptSignals;
  if (raw && typeof raw === "object") {
    const signal = raw as Record<string, unknown>;
    return {
      phrases: strings(signal.phrases),
      allOf: Array.isArray(signal.allOf) ? signal.allOf.map(strings) : [],
      anyOf: strings(signal.anyOf),
      noneOf: strings(signal.noneOf),
      minScore: typeof signal.minScore === "number" ? signal.minScore : 6,
    };
  }
  const phrases = GENERIC_PHRASES[name];
  if (!phrases) throw new Error(`skills/${name}/SKILL.md 没有 metadata.promptSignals，也没有在 GENERIC_PHRASES 里指定匹配词`);
  return { phrases, allOf: [], anyOf: [], noneOf: [], minScore: 6 };
}

const skills: GuideSkill[] = readdirSync(skillsDir)
  .filter((name) => statSync(join(skillsDir, name)).isDirectory())
  .sort()
  .map((name) => {
    const text = readFileSync(join(skillsDir, name, "SKILL.md"), "utf8");
    const frontmatter = parseFrontmatter(text);
    if (frontmatter.name !== name) throw new Error(`skills/${name}/SKILL.md 的 name 是 ${String(frontmatter.name)}，与目录名不一致`);
    const summary = typeof frontmatter.summary === "string" ? frontmatter.summary : String(frontmatter.description ?? name);
    const metadata = (frontmatter.metadata as Record<string, unknown> | undefined) ?? {};
    const body = text.replace(FRONTMATTER_RE, "");
    const en = splitSections(body);
    // 中文版可选；章节必须与英文版一一对应，检索时按章节序号取命中率更高的语言。
    const zhPath = join(skillsDir, name, "SKILL.zh.md");
    let zh: GuideText | undefined;
    if (existsSync(zhPath)) {
      const zhBody = readFileSync(zhPath, "utf8").replace(FRONTMATTER_RE, "");
      const parsed = splitSections(zhBody);
      if (parsed.sections.length !== en.sections.length) {
        throw new Error(`skills/${name}/SKILL.zh.md 有 ${parsed.sections.length} 个二级标题，英文版有 ${en.sections.length} 个，两者必须一一对应`);
      }
      zh = { ...parsed, content: zhBody.trim() };
    }
    return {
      name,
      topic: TOPICS[name],
      summary,
      priority: typeof metadata.priority === "number" ? metadata.priority : 5,
      signals: signalsOf(name, frontmatter),
      en: { ...en, content: body.trim() },
      ...(zh ? { zh } : {}),
    };
  });

/**
 * skill 文本压缩后以 base64 写入生成文件。
 *
 * 原因：EdgeOne CLI 打包云函数时会对整份产物做纯文本替换（`export function` → `function`、删掉 `export default` 等），
 * 不区分代码和字符串，skill 里的示例代码因此在线上被改写。base64 里不会出现这些词，运行时再解压还原。
 */
const pack = (text: GuideText): string => gzipSync(Buffer.from(JSON.stringify(text), "utf8")).toString("base64");

const rawSkills: GuideSkillRaw[] = skills.map(({ en, zh, ...rest }) => ({
  ...rest,
  en: pack(en),
  ...(zh ? { zh: pack(zh) } : {}),
}));

const zhCount = skills.filter((skill) => skill.zh).length;
const banner = `// 由 scripts/build-guidance.ts 生成，不要手工修改。来源：skills/<name>/SKILL.md，中文版 skills/<name>/SKILL.zh.md
// skill 文本经 gzip + base64 保存，由 src/guidance.ts 在加载时解压；不要改成明文，见 build-guidance.ts 里的说明。

`;
const body = `import type { GuideSkillRaw } from "./guidance.js";\n\n/** search_guidance 的检索源：官方 skill 的章节索引与全文（en / zh 为 gzip + base64）。 */\nexport const GUIDE_SKILLS_RAW: GuideSkillRaw[] = ${JSON.stringify(rawSkills, null, 2)};\n`;
writeFileSync(outFile, banner + body);
console.log(`已生成 ${skills.length} 个 skill（中文版 ${zhCount} 个）、${skills.reduce((sum, skill) => sum + skill.en.sections.length, 0)} 个章节 → ${outFile}`);
