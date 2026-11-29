import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "ui", "card.html"), "utf8");
const js = fs.readFileSync(path.join(root, "ui", "card.js"), "utf8");

const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
const refs = [...js.matchAll(/\$\("([^"]+)"\)/g)].map((match) => match[1]);

test("card HTML ids are unique", () => {
  const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  assert.deepEqual(duplicates, []);
});

test('every $("id") reference exists in the card HTML', () => {
  const missing = [...new Set(refs.filter((id) => !ids.includes(id)))];
  assert.deepEqual(missing, []);
});

test("card keeps the three management tabs", () => {
  for (const tab of ["voices", "speech", "stable"]) {
    assert.ok(ids.includes(`panel${tab[0].toUpperCase()}${tab.slice(1)}`) || html.includes(`data-tab="${tab}"`), `missing tab ${tab}`);
  }
  for (const panel of ["panelVoices", "panelSpeech", "panelStable"]) {
    assert.ok(ids.includes(panel), `missing #${panel}`);
  }
});

test("card exposes voice and model pickers as visible lists, not datalist", () => {
  assert.ok(ids.includes("voiceList"), "音色应渲染成可见列表");
  assert.ok(ids.includes("modelList"), "模型应渲染成可见列表");
  assert.ok(ids.includes("voiceSearch"), "音色/模型列表需要搜索框");
  assert.doesNotMatch(html, /<datalist/i, "不应再使用原生 datalist 下拉");
  assert.doesNotMatch(html, /list="(?:voiceOptions|modelOptions)"/i);
});

test("card no longer ships the legacy settings page", () => {
  for (const legacy of ["settings.html", "settings.js", "settings.css"]) {
    assert.ok(
      !fs.existsSync(path.join(root, "ui", legacy)),
      `${legacy} 属于旧设置页，应已删除`,
    );
  }
});

test("card does not reference removed patch kinds", () => {
  assert.doesNotMatch(js, /csp/i, "CSP 补丁已删除");
  assert.doesNotMatch(js, /autoplay/i, "自动播放补丁已删除");
});

test("no inline event handlers or remote assets", () => {
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /<(?:script|link)[^>]+(?:src|href)="https?:/i);
});
