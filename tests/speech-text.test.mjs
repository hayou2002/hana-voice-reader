import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_EMOTION,
  DEFAULT_STRATEGY,
  EMPHASIS_CLOSE,
  EMPHASIS_OPEN,
  SPEECH_POLICY_VERSION,
  TRUNCATION_NOTICE,
  normalizeForSpeech,
  planSpeech,
} from "../voice/speech-text.js";
import { selectText } from "../voice/text.js";

test("exports the speech policy constants", () => {
  assert.equal(SPEECH_POLICY_VERSION, 2);
  assert.equal(EMPHASIS_OPEN, "\uE100");
  assert.equal(EMPHASIS_CLOSE, "\uE101");
  assert.deepEqual(DEFAULT_STRATEGY, {
    enabled: true,
    codeMode: "announce",
    technicalMode: "pronoun",
    skipUrls: true,
    skipEmoji: true,
    numberMode: "smart",
    paragraphPauseMs: 120,
    sentencePauseMs: 45,
    emphasis: "moderate",
    breathMode: "natural",
    maxChars: 12000,
  });
  assert.deepEqual(DEFAULT_EMOTION, {
    enabled: true,
    intensity: 1,
    sceneMode: "auto",
  });
});

test("removes internal blocks, markdown syntax, urls, emoji and table cells", () => {
  const raw = [
    "<mood>不该读的心情</mood>",
    "<thinking>不该读的思考</thinking>",
    "<tool>不该读的工具</tool>",
    "## **重点**内容 😀 https://example.com/secret",
    "| 名称 | 状态 |",
    "| --- | --- |",
    "| 内部单元格A | 内部单元格B |",
  ].join("\n");
  const result = normalizeForSpeech(raw);

  assert.doesNotMatch(result.text, /不该读|secret|https?:|😀|\*\*|##|\|/);
  assert.doesNotMatch(result.text, /内部单元格/);
  assert.match(result.text, /重点内容/);
  assert.match(result.text, /链接/);
  assert.match(result.text, /一张2列的表格，共1行/);
});

test("unclosed internal tags remove only the internal block, not the body", () => {
  const result = normalizeForSpeech("<thinking>思考\n正文内容。");
  assert.doesNotMatch(result.text, /思考/);
  assert.match(result.text, /正文内容/);

  const several = normalizeForSpeech("<analysis>\n内部第一行\n内部第二行\n\n正文内容。");
  assert.doesNotMatch(several.text, /内部第一行|内部第二行/);
  assert.match(several.text, /正文内容/);

  assert.equal(selectText("<thinking>思考\n正文内容。"), "正文内容。");
});

test("announces fenced code by default and supports skip/read/json", () => {
  const shortCode = "```js\nconst answer = 42;\n```";
  assert.equal(normalizeForSpeech(shortCode).text, "一段代码");

  const longCode = `\`\`\`js\n${Array.from({ length: 7 }, (_, index) => `const x${index} = ${index};`).join("\n")}\n\`\`\``;
  assert.equal(normalizeForSpeech(longCode).text, "一段较长的代码");
  assert.equal(
    normalizeForSpeech("```json\n{\"answer\":42}\n```").text,
    "一段数据",
  );
  assert.equal(
    normalizeForSpeech(shortCode, { strategy: { codeMode: "skip" } }).text,
    "",
  );
  assert.match(
    normalizeForSpeech(shortCode, { strategy: { codeMode: "read" } }).text,
    /const answer = 42/,
  );
  assert.equal(
    normalizeForSpeech("<pre><code>const answer = 42;</code></pre>").text,
    "一段代码",
  );

  const unclosed = normalizeForSpeech("```js\nconst answer = 42;");
  assert.equal(unclosed.text, "一段代码");
  assert.ok(unclosed.warnings.includes("unclosed-code-fence"));
});

test("reads image alt text and markdown link labels but not urls", () => {
  const result = normalizeForSpeech(
    "![示意图](https://example.com/p.png) 和 [项目文档](https://example.com/doc)",
  );
  assert.equal(result.text, "示意图 和 项目文档");
  assert.doesNotMatch(result.text, /https?:|\.png/);

  const bare = normalizeForSpeech("打开 https://example.com/path.js");
  assert.match(bare.text, /链接/);
  assert.doesNotMatch(bare.text, /example\.com|path\.js/);

  const wrapped = normalizeForSpeech("看(https://example.com/a.js)后。");
  assert.equal(wrapped.text, "看(链接)后。");

  const adjacent = normalizeForSpeech("访问https://example.com看看。");
  assert.equal(adjacent.text, "访问链接看看。");

  const html = normalizeForSpeech('<img src="x.png" alt="示意图"><img src="empty.png">');
  assert.equal(html.text, "示意图");
});

test("normalizes technical strings into stable pronouns", () => {
  const sha40 = `${"0123456789abcdef".repeat(2)}01234567`;
  const tokens = [
    ["提交 abc1234", "提交号"],
    [`提交号 ${sha40}`, "提交号"],
    ["编号 550e8400-e29b-41d4-a716-446655440000", "编号"],
    ["标识 0123456789abcdef0123456789abcdef", "一段标识"],
    ["标识 aGVsbG8gV29ybGQ=", "一段标识"],
    ["路径 D:\\AI\\OH-Workspace\\projects\\x\\voice\\text.js", "路径"],
    ["路径 /home/user/app.js", "路径"],
    ["打开 config.json", "config 文件"],
    ["版本 v1.5.118-beta", "版本 1.5.118 beta"],
    ["服务 127.0.0.1:41999", "IP 地址"],
    ["邮箱 dev@example.com", "邮箱地址"],
    ['数据 {"name":"Hana","port":41999}', "一段数据"],
    ["参数 --allow-fs-read", "一个参数"],
    ["订单 1234567890123", "编号"],
  ];

  for (const [input, expected] of tokens) {
    assert.match(normalizeForSpeech(input).text, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("treats bare numeric hashes as numbers unless commit context is explicit", () => {
  assert.doesNotMatch(normalizeForSpeech("编号 1234567").text, /提交号/);
  assert.doesNotMatch(normalizeForSpeech("编号 12345678").text, /提交号/);
  assert.match(normalizeForSpeech("标识 1234567890").text, /编号/);
  assert.match(normalizeForSpeech("提交 1234567").text, /提交号/);
  assert.match(normalizeForSpeech("提交 1234567890").text, /提交号/);
  assert.match(normalizeForSpeech("commit: 1234567").text, /提交号/);
  assert.match(normalizeForSpeech("提交 abc1234").text, /提交号/);
});

test("does not repeat 提交号 when the source already labels it", () => {
  const plan = planSpeech("提交号 a1b2c3d 修复了问题", { strategy: { ...DEFAULT_STRATEGY } });
  const text = plan.chunks.map((chunk) => chunk.text).join("");
  assert.match(text, /^提交号 修复了问题$/);
  assert.doesNotMatch(text, /提交号\s*提交号/);
});

test("protects relative paths before filename and random-token rules", () => {
  const result = normalizeForSpeech(
    "查看 src/voice/text.js 和 ./x/y 以及 ~/docs/readme.md，还有 projects/openhanako/apps/voice-reader/voice/cache.js。",
  );
  assert.match(result.text, /路径 text 文件/);
  assert.match(result.text, /路径 readme 文件/);
  assert.match(result.text, /路径 cache 文件/);
  assert.equal((result.text.match(/路径/g) || []).length, 4);
  assert.doesNotMatch(result.text, /src\/voice|projects\/openhanako|一段标识|提交号/);
});

test("does not duplicate the 版本 label", () => {
  assert.equal(normalizeForSpeech("版本 21.05.1").text, "版本 21.05.1");
  assert.equal(normalizeForSpeech("版本号 1.2.3").text, "版本号 1.2.3");
  assert.equal(normalizeForSpeech("版本 v1.5.118-beta").text, "版本 1.5.118 beta");
  assert.doesNotMatch(normalizeForSpeech("版本 21.05.1").text, /版本\s+版本/);
});

test("does not mistake ordinary english words for long identifiers", () => {
  const result = normalizeForSpeech(
    "普通单词 defaced、feedback、characteristically 和 supercalifragilisticexpialidocious",
  );
  assert.match(result.text, /defaced/);
  assert.match(result.text, /feedback/);
  assert.match(result.text, /characteristically/);
  assert.doesNotMatch(result.text, /提交号|一段标识/);

  const random = normalizeForSpeech("随机串 abcdefghijklmnop 和 zzzzzzzzzzzzzzzz");
  assert.equal((random.text.match(/一段标识/g) || []).length, 2);
});

test("normalizes decimals, thousands, percentages, dates, times, units and seconds", () => {
  const result = normalizeForSpeech(
    "3.14，1,000，50%，2026-11-28，21:05，8°C，5MB，30s。",
  );
  assert.equal(
    result.text,
    "三点一四，一千，百分之五十，二零二六年十一月二十八日，二十一点零五分，八摄氏度，五兆，三十秒。",
  );

  assert.equal(
    normalizeForSpeech("３．１４，５０％").text,
    "三点一四，百分之五十",
  );
  assert.equal(
    normalizeForSpeech("2026/11/28").text,
    "二零二六年十一月二十八日",
    "斜杠日期不能被相对路径规则吃掉",
  );
});

test("preserves paragraph breaks instead of collapsing all whitespace", () => {
  const result = normalizeForSpeech("第一段。\n\n第二段。");
  assert.equal(result.text, "第一段。\n\n第二段。");
});

test("turns html paragraphs into boundaries and html tables into summaries", () => {
  const paragraphs = normalizeForSpeech("<p>第一段。</p><p><strong>第二段。</strong></p>");
  assert.equal(paragraphs.text, "第一段。\n\n第二段。");
  assert.deepEqual(paragraphs.emphasisRanges, [{ start: 6, end: 10 }]);

  const table = normalizeForSpeech(
    "<table><tr><th>名称</th><th>状态</th></tr><tr><td>A</td><td>成功</td></tr></table>",
  );
  assert.match(table.text, /一张2列的表格，共1行/);
  assert.doesNotMatch(table.text, /名称|状态|成功|A/);
});

test("tracks html and markdown emphasis as exact ranges", () => {
  const result = normalizeForSpeech("<strong>重点</strong>和**加粗**");
  assert.equal(result.text, "重点和加粗");
  assert.doesNotMatch(result.text, /[\uE100\uE101\uE300\uE301]/);
  assert.deepEqual(result.emphasisRanges, [
    { start: 0, end: 2 },
    { start: 3, end: 5 },
  ]);
  assert.equal(result.text.slice(0, 2), "重点");
  assert.equal(result.text.slice(3, 5), "加粗");

  const numeric = normalizeForSpeech("<strong>3.14</strong>");
  assert.equal(numeric.text, "三点一四");
  assert.deepEqual(numeric.emphasisRanges, [{ start: 0, end: 4 }]);
});

test("supports emphasis off and literal/skip technical modes", () => {
  const off = normalizeForSpeech("<strong>重点</strong>", {
    strategy: { emphasis: "off" },
  });
  assert.deepEqual(off.emphasisRanges, []);

  const literal = normalizeForSpeech("路径 D:\\AI\\x.js，提交 abc1234", {
    strategy: { technicalMode: "literal" },
  });
  assert.match(literal.text, /D:\\AI\\x\.js/);
  assert.match(literal.text, /abc1234/);

  const skipped = normalizeForSpeech("路径 D:\\AI\\x.js，提交 abc1234", {
    strategy: { technicalMode: "skip" },
  });
  assert.doesNotMatch(skipped.text, /D:\\AI|abc1234/);
});

test("supports nonCode and quotedOnly selection modes", () => {
  const raw = "「要说的话」正文 `inline_code()` 后文\n\n```js\nconst hidden = 1;\n```";
  const nonCode = normalizeForSpeech(raw, { selectionMode: "nonCode" });
  assert.doesNotMatch(nonCode.text, /inline_code|hidden|一段代码/);
  assert.match(nonCode.text, /正文/);

  const quoted = normalizeForSpeech(raw, { selectionMode: "quotedOnly" });
  assert.equal(quoted.text, "要说的话");
});

test("keeps ordered list step order by reading 第一、第二", () => {
  const result = normalizeForSpeech("1. 打开设置\n2. 关闭开关\n12. 保存配置");
  assert.match(result.text, /第一，打开设置/);
  assert.match(result.text, /第二，关闭开关/);
  assert.match(result.text, /第十二，保存配置/);
  assert.doesNotMatch(result.text, /^\s*\d+[.)、]/m);
});

test("respects url and emoji switches", () => {
  const keepUrl = normalizeForSpeech("看 https://example.com/a.js", {
    strategy: { skipUrls: false },
  });
  assert.match(keepUrl.text, /https:\/\/example\.com\/a\.js/);

  const keepFunctionUrl = normalizeForSpeech("看 https://example.com/foo()", {
    strategy: { skipUrls: false },
  });
  assert.match(keepFunctionUrl.text, /https:\/\/example\.com\/foo\(\)/);

  const keepEmoji = normalizeForSpeech("你好 😀", {
    strategy: { skipEmoji: false },
  });
  assert.match(keepEmoji.text, /😀/);
});

test("removes common kaomoji without touching ordinary parentheses", () => {
  const result = normalizeForSpeech("你好(^_^)和(T_T)，版本(2.0)保留。");
  assert.doesNotMatch(result.text, /\^_|T_T/);
  assert.match(result.text, /版本\(二点零\)保留/);
});

test("reads inline function calls without leaking the backticks", () => {
  const result = normalizeForSpeech("调用 `foo_bar()` 即可。");
  assert.equal(result.text, "调用 函数 foo_bar 即可。");
});

test("truncates to the configured character budget with a warning", () => {
  const result = normalizeForSpeech("甲".repeat(200), {
    strategy: { maxChars: 50 },
  });
  assert.equal(result.text.length, 50);
  assert.ok(result.text.endsWith(TRUNCATION_NOTICE) || result.text.endsWith(`，${TRUNCATION_NOTICE}`));
  assert.ok(result.warnings.includes("text-truncated"));
});

test("prefers a sentence boundary and appends the omission notice when truncating", () => {
  const raw = `第一句完整。第二句也比较完整。${"甲".repeat(200)}`;
  const result = normalizeForSpeech(raw, { strategy: { maxChars: 32 } });
  assert.ok(result.text.startsWith("第一句完整。第二句也比较完整。"));
  assert.ok(result.text.includes("后文省略"));
  assert.ok(result.text.length <= 32);
  assert.ok(result.warnings.includes("text-truncated"));

  const plan = planSpeech(raw, {
    strategy: { maxChars: 32 },
    maxChunkChars: 20,
    firstMaxChars: 20,
    hardMaxChars: 40,
  });
  assert.ok(plan.warnings.includes("text-truncated"));
  assert.equal(plan.stats.truncated, true);
});

test("plans short first chunks, bounded later chunks and lossless order", () => {
  const raw = [
    "第一段先给一个很短的开头。",
    "第二段包含**加粗重点**，并且继续说明后面的内容，让文本足够长以便切分。",
    "第三段继续补充信息，确保整体超过首段限制并产生多个片段。",
  ].join("\n\n");
  const plan = planSpeech(raw, {
    context: { sessionTitle: "工作台" },
    maxChunkChars: 60,
    firstMaxChars: 32,
    hardMaxChars: 80,
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.scene, "work");
  assert.ok(plan.chunks.length >= 2);
  assert.ok(plan.chunks[0].chars <= 32);
  assert.ok(plan.chunks.slice(1).every((chunk) => chunk.chars <= 60));
  assert.equal(plan.chunks[0].index, 0);
  assert.equal(plan.chunks.at(-1).pauseAfterMs, 0);
  assert.equal(plan.stats.charsAccountedFor, true);
  assert.equal(
    plan.chunks.map((chunk) => chunk.text).join("").replace(/\s/g, ""),
    plan.text.replace(/\s/g, ""),
  );
  const emphasized = plan.chunks.find((chunk) => chunk.emphasis);
  assert.ok(emphasized);
  assert.match(emphasized.style, /^work\//);
  assert.match(emphasized.instruction, /重读加粗部分/);
});

test("hard-splits a long sentence with no punctuation", () => {
  const raw = "这是一个完全没有标点的超长句子".repeat(20);
  const plan = planSpeech(raw, {
    maxChunkChars: 50,
    firstMaxChars: 30,
    hardMaxChars: 60,
  });

  assert.ok(plan.chunks.length > 2);
  assert.ok(plan.chunks[0].chars <= 30);
  assert.ok(plan.chunks.slice(1).every((chunk) => chunk.chars <= 50));
  assert.equal(
    plan.chunks.map((chunk) => chunk.text).join(""),
    plan.text,
  );
});

test("uses paragraph and sentence pauses for non-final chunks", () => {
  const paragraphA = "第一段内容比较长。".repeat(6);
  const paragraphB = "第二段内容也比较长。".repeat(6);
  const plan = planSpeech(`${paragraphA}\n\n${paragraphB}`, {
    maxChunkChars: 60,
    firstMaxChars: 48,
    hardMaxChars: 80,
  });
  assert.ok(plan.chunks.length > 2);
  assert.ok(plan.chunks.some((chunk) => chunk.pauseAfterMs === 120));
  assert.ok(plan.chunks.some((chunk) => chunk.pauseAfterMs === 45));
});

test("adds the documented short pause between list items", () => {
  const raw = Array.from(
    { length: 5 },
    (_, index) => `第${index + 1}项内容继续补充说明。`,
  ).join("\n");
  const plan = planSpeech(raw, {
    maxChunkChars: 45,
    firstMaxChars: 40,
    hardMaxChars: 60,
  });
  assert.ok(plan.chunks.some((chunk) => chunk.pauseAfterMs === 80));
});

test("disabling emotion removes instructions and zeroes intensity", () => {
  const plan = planSpeech("太好了！！我们完成了。", {
    emotion: { enabled: false, intensity: 2 },
  });
  assert.ok(plan.chunks.length > 0);
  assert.ok(plan.chunks.every((chunk) => chunk.intensity === 0));
  assert.ok(plan.chunks.every((chunk) => chunk.instruction === ""));
  assert.ok(plan.chunks.every((chunk) => chunk.style === ""));
});

test("limits consecutive strong emotion across planned chunks", () => {
  const plan = planSpeech("太好了！！\n\n太棒了！！\n\n真开心！！", {
    emotion: { intensity: 2 },
    context: { sessionTitle: "闲聊" },
    maxChunkChars: 8,
    firstMaxChars: 8,
    hardMaxChars: 12,
  });
  assert.equal(plan.chunks.length, 3);
  assert.equal(plan.chunks[0].intensity, 2);
  assert.equal(plan.chunks[1].intensity, 2);
  assert.equal(plan.chunks[2].intensity, 1);
  assert.match(plan.chunks[2].instruction, /强度 1\/2/);
});

test("disabling the text strategy skips cleanup and emotion instructions but still truncates and chunks", () => {
  const raw = "<thinking>思考\n## 标题 D:\\AI\\x.js 提交 abc1234 版本 1.2.3";
  const plan = planSpeech(raw, {
    strategy: { enabled: false },
    emotion: { enabled: true, intensity: 2 },
    maxChunkChars: 40,
    firstMaxChars: 40,
    hardMaxChars: 60,
  });
  assert.doesNotMatch(plan.text, /思考/);
  assert.match(plan.text, /## 标题/);
  assert.match(plan.text, /D:\\AI\\x\.js/);
  assert.match(plan.text, /abc1234/);
  assert.match(plan.text, /1\.2\.3/);
  assert.ok(plan.chunks.length > 0);
  assert.ok(plan.chunks.every((chunk) => chunk.instruction === ""));

  const truncated = normalizeForSpeech("甲".repeat(200), {
    strategy: { enabled: false, maxChars: 50 },
  });
  assert.equal(truncated.text.length, 50);
  assert.ok(truncated.warnings.includes("text-truncated"));
});

test("reduce breath mode merges short adjacent sentences before synthesis", () => {
  const raw = "第一句。".repeat(8);
  const natural = planSpeech(raw, {
    strategy: { breathMode: "natural" },
    maxChunkChars: 8,
    firstMaxChars: 4,
    hardMaxChars: 40,
  });
  const reduced = planSpeech(raw, {
    strategy: { breathMode: "reduce" },
    maxChunkChars: 8,
    firstMaxChars: 4,
    hardMaxChars: 40,
  });
  assert.ok(natural.chunks.length > reduced.chunks.length);
  assert.equal(reduced.chunks[0].text, "第一句。");
  assert.ok(reduced.chunks[1].text.length > natural.chunks[1].text.length);
});

test("returns a valid empty plan", () => {
  const plan = planSpeech("<mood>只有内部块</mood>");
  assert.equal(plan.ok, true);
  assert.equal(plan.text, "");
  assert.deepEqual(plan.chunks, []);
  assert.ok(plan.warnings.includes("empty-after-filter"));
});
