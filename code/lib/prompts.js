import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = join(__dirname, 'prompts');

/** Load a prompt markdown file from lib/prompts/ (deployed with the API). */
export async function loadPrompt(name) {
  const file = name.endsWith('.md') ? name : `${name}.md`;
  const text = await readFile(join(PROMPTS_DIR, file), 'utf8');
  return extractPrompt(text);
}

/**
 * 周边 mockup 口令：从 product-mockup-v1.md 按段拼【通用 + 对应 SKU 补充 + 负面约束】。
 * 不能用通用 loadPrompt（它会把所有 SKU 段拼在一起）。productType: baseball_cap|figurine|stickers
 */
export async function loadMockupPrompt(productType) {
  const md = await readFile(join(PROMPTS_DIR, 'product-mockup-v1.md'), 'utf8');
  const sections = md.split(/^## /m).slice(1).map((s) => {
    const nl = s.indexOf('\n');
    const heading = (nl < 0 ? s : s.slice(0, nl)).trim();
    const m = (nl < 0 ? '' : s.slice(nl)).match(/```text\s*([\s\S]*?)```/);
    return { heading, text: m ? m[1].trim() : '' };
  });
  const pick = (pred) => (sections.find((s) => pred(s.heading)) || {}).text || '';
  const general = pick((h) => h.includes('通用'));
  const sku = pick((h) => h.includes(productType));
  const negative = pick((h) => h.includes('负面'));
  if (!sku) throw new Error(`product-mockup: 未知 productType "${productType}"`);
  return [general, sku, negative].filter(Boolean).join('\n\n');
}

/** Pull ```text blocks from markdown; fall back to full file. */
export function extractPrompt(markdown) {
  // ⚠️ 必须【行首锚定】(^ + m 标志)：不加的话，文档正文里随手写的行内 text 围栏
  //    也会被当成一个代码块，把说明文字拼进出图口令末尾（注意力最高位）。
  //    2026-08-09 栽过一次（vision 识别指令泄漏）；2026-08-10 写「防复发警告」时又栽了第二次。
  //    验证：loadPrompt('image-cn-v1') 的结果里不许出现反引号或 lib/prompts。
  const blocks = [...markdown.matchAll(/^```text[^\n]*\n([\s\S]*?)^```/gm)].map((m) => m[1].trim());
  const joined = blocks.join('\n\n').trim();
  return joined || markdown.trim();
}

/** Negative prompt from markdown code fence without language tag. */
export function extractNegativePrompt(markdown) {
  const blocks = [...markdown.matchAll(/```\s*\n([\s\S]*?)```/g)]
    .map((m) => m[1].trim())
    .filter((t) => t && !t.startsWith('text'));
  return blocks[0] || '';
}
