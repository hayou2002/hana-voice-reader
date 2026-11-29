/**
 * 探测 Hana 1.6.x 里「消息操作行」和「顶栏」的 DOM 特征，
 * 用来确认朗读补丁的选择器是否还成立。
 */

import fs from "node:fs";
import path from "node:path";

const home = process.argv[2] || path.join(process.env.USERPROFILE || "", ".hanako");
const root = path.join(home, "artifacts", "renderer");
const dir = fs
  .readdirSync(root)
  .map((n) => path.join(root, n))
  .filter((p) => fs.existsSync(path.join(p, "index.html")))[0];
if (!dir) {
  console.error("no renderer");
  process.exit(1);
}

const assets = path.join(dir, "assets");
const keys = [
  "message-actions-inline",
  "messageFooterActions",
  "data-message-actions",
  "titlebar-action-island",
  "data-window-titlebar",
  "data-window-controls",
];

for (const name of fs.readdirSync(assets)) {
  if (!name.endsWith(".js")) continue;
  const src = fs.readFileSync(path.join(assets, name), "utf8");
  const hits = keys
    .map((k) => [k, src.split(k).length - 1])
    .filter(([, n]) => n > 0);
  if (hits.length) {
    console.log(`${name} (${src.length})`);
    for (const [k, n] of hits) console.log(`   ${k} × ${n}`);
  }
}

/* 顺带确认两个 App 的注入脚本都在、且各自独立。 */
const files = [
  ["语音输入", "hana-voice-input-mic.js", "__hanaVoiceMicInstalled"],
  ["语音朗读", "voice-reader-icon.js", "__hanaVoiceReaderLite"],
];
console.log("--- injected scripts ---");
for (const [label, file, flag] of files) {
  const p = path.join(dir, file);
  if (!fs.existsSync(p)) {
    console.log(`${label}: ${file} 缺失`);
    continue;
  }
  const src = fs.readFileSync(p, "utf8");
  console.log(`${label}: ${file} ${src.length}B flag=${src.includes(flag)}`);
}
const html = fs.readFileSync(path.join(dir, "index.html"), "utf8");
console.log("voice-input 注入:", html.includes("data-hana-voice-input-mic"));
console.log("voice-reader 注入:", html.includes("data-hana-voice-reader-icon"));
