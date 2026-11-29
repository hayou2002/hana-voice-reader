import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = fs.readFileSync(path.join(root, "index.js"), "utf8");

/**
 * 从 index.js 里收集「被调用的本地函数名」与「已定义的函数名」。
 *
 * 这一层是为了拦住「删掉一段代码时顺手删掉了别处还在用的函数」——
 * 语法检查发现不了，要等运行时才炸成 500。Voice Reader 拆分 ASR 时
 * 就踩过一次：patchStatusAll 被误删，/patch-status 直接 500。
 */
function definedFunctions(text) {
  const names = new Set();
  // 顶格与缩进的定义都要算：defineApp 回调里的辅助函数是缩进的。
  for (const match of text.matchAll(/^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm)) {
    names.add(match[1]);
  }
  for (const match of text.matchAll(/^\s*const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/gm)) {
    names.add(match[1]);
  }
  // 对象字面量里的方法简写：`async checkAuth() {` / `submit(params) {`。
  for (const match of text.matchAll(/^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*\{/gm)) {
    names.add(match[1]);
  }
  // import 进来的名字同样是「存在」的，不该被当成缺失。
  for (const match of text.matchAll(/^import\s+(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*["'][^"']+["']/gm)) {
    if (match[1]) names.add(match[1]);
    if (match[2]) {
      for (const part of match[2].split(",")) {
        const name = part.split(/\s+as\s+/).pop()?.trim();
        if (name) names.add(name);
      }
    }
  }
  for (const match of text.matchAll(/^import\s+([A-Za-z_$][\w$]*)\s+from\s*["'][^"']+["']/gm)) {
    names.add(match[1]);
  }
  return names;
}

/** 运行时全局函数：语言/宿主提供，不该要求本文件定义。 */
const RUNTIME_GLOBALS = new Set([
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "queueMicrotask",
  "structuredClone",
  "fetch",
  "atob",
  "btoa",
  "TextEncoder",
  "TextDecoder",
  "AbortController",
  "URL",
  "URLSearchParams",
  "Blob",
  "File",
  "FormData",
  "Response",
  "Request",
  "Headers",
  "Buffer",
  "console",
  "require",
]);

function calledIdentifiers(text) {
  const names = new Set();
  // 只取「裸调用」：`foo(` 且前面不是 . 、不是 function/方法定义。
  for (const match of text.matchAll(/(^|[^.\w$])([a-z][A-Za-z0-9_$]*)\s*\(/g)) {
    const name = match[2];
    if (name === "if" || name === "for" || name === "while" || name === "switch" || name === "catch") {
      continue;
    }
    names.add(name);
  }
  return names;
}

test("every locally defined helper that is called actually exists", () => {
  const defined = definedFunctions(source);
  const called = calledIdentifiers(source);

  /*
   * 只检查「看起来像本项目辅助函数」的名字：以小写字母开头、
   * 且包含大写字母（camelCase）或在本文件里出现过定义。
   * 这样不会把 fs/path 的成员调用、语言关键字误判成缺失。
   */
  const suspicious = [...called].filter((name) => {
    if (defined.has(name)) return false;
    if (RUNTIME_GLOBALS.has(name)) return false;
    if (!/[A-Z]/.test(name)) return false;
    if (name.startsWith("URL") || name.startsWith("JSON")) return false;
    return true;
  });

  assert.deepEqual(
    suspicious,
    [],
    `这些函数被调用但没有定义（多半是删代码时误删）：${suspicious.join(", ")}`,
  );
});

test("routes referenced by the card exist in the app", () => {
  const uiSource = fs.readFileSync(path.join(root, "ui", "card.js"), "utf8");
  const routes = new Set();
  for (const match of uiSource.matchAll(/\b(?:get|post|request)\(\s*"(\/[^"]+)"/g)) {
    routes.add(match[1]);
  }
  for (const match of uiSource.matchAll(/\b(?:get|post|request)\(\s*`(\/[^`$]+)`/g)) {
    routes.add(match[1]);
  }

  const missing = [...routes].filter((route) => {
    const base = route.split("?")[0];
    // 模板里带参数的路径（如 /asr/host-transcribe/:jobId）在 UI 里不会出现，
    // 这里只校验静态路由是否在 index.js 中注册过。
    return !source.includes(`"${base}"`) && !source.includes(`\`${base}`);
  });

  assert.deepEqual(missing, [], `设置页调用了未注册的路由：${missing.join(", ")}`);
});

test("patch status routes are wired to the aggregator", () => {
  assert.match(source, /function patchStatusAll\(/);
  assert.match(source, /function patchStatusFor\(/);
  assert.ok(source.includes('"/patch-status"'), "/patch-status 路由没有注册");
  const routeAt = source.indexOf('"/patch-status"');
  const handler = source.slice(routeAt, routeAt + 200);
  assert.ok(
    handler.includes("patchStatusAll"),
    "/patch-status 没有调用 patchStatusAll（会 500）",
  );
  /*
   * 只有「注入脚本」这一种补丁。CSP / 自动播放补丁会改写宿主打包代码，
   * Hana 升级就失效，已经删除；这里断言它们没有偷偷回来。
   */
  assert.ok(source.includes('"icon"'), "补丁种类 icon 没有出现在 index.js 里");
  for (const removed of ["csp", "autoplay"]) {
    assert.ok(
      !source.includes(`"${removed}"`),
      `已废弃的补丁种类 ${removed} 又出现了（它会改写宿主代码）`,
    );
  }
});
