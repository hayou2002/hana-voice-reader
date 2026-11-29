#!/usr/bin/env node
/**
 * 把朗读脚本注入 Hana 聊天页。
 *
 * 定位、幂等、写后校验都在共用组件 `tools/hana-patch` 里，
 * 这里只声明「本 App 独有」的三件事：脚本名、注入标记、版本号。
 *
 * 两个 App 的这三个值必须互不相同，否则会互相覆盖：
 *   语音输入 → data-hana-voice-input-mic / hana-voice-input-mic.js
 *   语音朗读 → data-hana-voice-reader-icon / voice-reader-icon.js
 *
 * 用法：node apply.mjs --home <hana-home> --app <app-dir> --state <json> [--remove]
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
/*
 * 组件源码在仓库 `tools/hana-patch/index.mjs`，
 * 这里用的是同步副本（App 安装后只有自己的目录）。
 * 改组件请改 tools，再跑 `node scripts/sync-hana-patch.mjs`。
 */
import { applyInjection, removeInjection, resolveHanaHome } from "./hana-patch.mjs";

const MARKER = "data-hana-voice-reader-icon";
const SCRIPT_NAME = "voice-reader-icon.js";
/* 改脚本内容时 +1，浏览器才会丢掉缓存里的旧版本。 */
const VERSION = "44";
const SCRIPT_FLAG = "__hanaVoiceReaderLite";
const SOURCE_REL = path.join("patch", "reader-lite.js");

const HERE = path.dirname(fileURLToPath(import.meta.url));

function readArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) continue;
    if (key === "--remove") {
      args.remove = true;
      continue;
    }
    args[key.slice(2)] = argv[index + 1];
    index += 1;
  }
  return args;
}

function emit(result) {
  process.stdout.write(`PATCH_RESULT ${JSON.stringify(result)}\n`);
}

function fail(message) {
  emit({
    ok: false,
    installed: false,
    error: String(message ?? "未知错误").replace(/[\r\n]+/g, " ").trim(),
  });
  process.exit(1);
}

function main() {
  const args = readArgs(process.argv.slice(2));
  const appDir = path.resolve(args.app || path.dirname(HERE));
  const hanaHome = resolveHanaHome(args.home);
  if (!hanaHome) fail("找不到 Hana 主目录，请用 --home 指定。");

  try {
    if (args.remove) {
      const result = removeInjection({ hanaHome, scriptName: SCRIPT_NAME, marker: MARKER });
      emit({
        ok: true,
        installed: false,
        version: VERSION,
        changed: result.changed,
        renderers: result.renderers,
        detail: result.changed ? `移除 ${result.changed} 处` : "没有检测到注入",
      });
      return;
    }

    const sourceFile = path.join(appDir, SOURCE_REL);
    const result = applyInjection({
      hanaHome,
      appDir,
      sourceFile,
      scriptName: SCRIPT_NAME,
      marker: MARKER,
      version: VERSION,
    });
    emit({
      ok: true,
      installed: true,
      version: VERSION,
      changed: result.changed,
      alreadyPatched: result.changed === 0,
      renderers: result.renderers,
      detail: result.changed
        ? `注入 ${result.renderers} 个渲染器，改动 ${result.changed} 处`
        : "已是最新，无需改动",
      report: result.report,
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

main();
