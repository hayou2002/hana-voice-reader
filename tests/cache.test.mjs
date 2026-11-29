import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  cacheKeyFor,
  cacheMetrics,
  cacheStats,
  cachedSynthesize,
  clearDiskCache,
  clearMemoryCache,
  configureCachePolicy,
  memoryCacheStats,
  pruneDiskCache,
  resetCacheMetrics,
} from "../voice/cache.js";

const DEFAULT_POLICY = {
  enabled: true,
  maxBytes: 200 * 1024 * 1024,
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  maxEntries: 2000,
};

function setup(t) {
  configureCachePolicy(DEFAULT_POLICY);
  clearMemoryCache();
  resetCacheMetrics();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-cache-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fileStats(stats) {
  return {
    files: stats.files,
    bytes: stats.bytes,
    oldestMs: stats.oldestMs,
    newestMs: stats.newestMs,
    buckets: stats.buckets,
    byFormat: stats.byFormat,
  };
}

function parts(overrides = {}) {
  return {
    protocolId: "openai-audio",
    baseUrl: "https://api.example.com",
    model: "tts-1",
    voice: "alloy",
    speed: 1,
    format: "mp3",
    language: "zh",
    emotion: "neutral",
    instruction: "",
    outputFormat: "mp3",
    preprocessVersion: 1,
    styleVersion: 1,
    text: "你好，世界。",
    ...overrides,
  };
}

function audio(...values) {
  return { bytes: new Uint8Array(values), mime: "audio/mpeg", format: "mp3" };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function listCacheFiles(dir) {
  const files = [];
  for (const bucket of fs.readdirSync(dir)) {
    const bucketDir = path.join(dir, bucket);
    if (!fs.statSync(bucketDir).isDirectory()) continue;
    for (const name of fs.readdirSync(bucketDir)) {
      const file = path.join(bucketDir, name);
      if (fs.statSync(file).isFile()) files.push(file);
    }
  }
  return files;
}

function setMtime(file, mtimeMs) {
  const seconds = mtimeMs / 1000;
  fs.utimesSync(file, seconds, seconds);
}

function legacyKeyFor(keyParts) {
  const payload = JSON.stringify({
    v: 1,
    protocolId: keyParts.protocolId || "",
    baseUrl: keyParts.baseUrl || "",
    model: keyParts.model || "",
    voice: keyParts.voice || "",
    speed: keyParts.speed ?? 1,
    format: keyParts.format || "",
    instruction: keyParts.instruction || "",
    text: keyParts.text || "",
  });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

test("key 对影响音频的字段敏感，相同输入稳定", () => {
  const base = parts();
  const baseKey = cacheKeyFor(base);

  assert.match(baseKey, /^[0-9a-f]{64}$/);
  assert.equal(baseKey, cacheKeyFor({ ...base }));
  assert.equal(
    baseKey,
    cacheKeyFor(Object.fromEntries(Object.entries(base).reverse())),
    "传参顺序不应改变 key",
  );

  const changes = {
    voice: "nova",
    speed: 1.5,
    emotion: "happy",
    instruction: "温柔一些",
    language: "en",
    format: "wav",
    text: "另一段文字",
    apiKeyHash: "sk-secret-value",
  };
  for (const [field, value] of Object.entries(changes)) {
    assert.notEqual(baseKey, cacheKeyFor({ ...base, [field]: value }), `${field} 变化应改变 key`);
  }
});

test("写入后磁盘命中，命中时更新 mtime 并回到内存", async (t) => {
  const dir = setup(t);
  let calls = 0;
  const synthesize = async () => {
    calls += 1;
    return audio(1, 2, 3);
  };

  const first = await cachedSynthesize({ cacheDir: dir }, parts(), synthesize);
  assert.deepEqual([...first.bytes], [1, 2, 3]);
  const before = cacheStats(dir);
  assert.equal(before.files, 1);
  assert.equal(before.bytes, 3);
  assert.equal(before.byFormat.mp3.files, 1);

  await delay(30);
  clearMemoryCache();
  const second = await cachedSynthesize({ cacheDir: dir }, parts(), synthesize);
  assert.equal(calls, 1, "第二次应命中磁盘");
  assert.deepEqual([...second.bytes], [1, 2, 3]);
  assert.ok(cacheStats(dir).newestMs > before.newestMs, "命中应更新 mtime");

  const third = await cachedSynthesize({ cacheDir: dir }, parts(), synthesize);
  assert.equal(calls, 1, "内存层也应命中");
  assert.deepEqual([...third.bytes], [1, 2, 3]);
});

test("磁盘实际格式与请求格式不同仍能命中", async (t) => {
  const dir = setup(t);
  let calls = 0;
  const synthesize = async () => {
    calls += 1;
    return { bytes: new Uint8Array([7, 8]), mime: "audio/wav", format: "wav" };
  };

  const requested = parts({ format: "mp3" });
  const first = await cachedSynthesize({ cacheDir: dir }, requested, synthesize);
  assert.equal(first.format, "wav");
  assert.equal(calls, 1);

  clearMemoryCache();
  const second = await cachedSynthesize({ cacheDir: dir }, requested, synthesize);
  assert.equal(calls, 1, "扩展名不匹配时应查找同 hash 的实际文件");
  assert.equal(second.format, "wav");
  assert.equal(second.mime, "audio/wav");
  assert.deepEqual([...second.bytes], [7, 8]);
  assert.equal(cacheStats(dir).byFormat.wav.files, 1);
});

test("旧版 v1 key 的磁盘条目仍能命中", async (t) => {
  const dir = setup(t);
  const legacyParts = {
    protocolId: "openai-audio",
    baseUrl: "https://api.example.com",
    model: "tts-1",
    voice: "alloy",
    speed: 1,
    format: "mp3",
    instruction: "",
    text: "旧缓存内容",
  };
  const legacyKey = legacyKeyFor(legacyParts);
  const bucket = path.join(dir, legacyKey.slice(0, 2));
  fs.mkdirSync(bucket, { recursive: true });
  fs.writeFileSync(path.join(bucket, `${legacyKey}.mp3`), Buffer.from([4, 5, 6]));

  let calls = 0;
  const synthesize = async () => {
    calls += 1;
    return audio(0);
  };

  const hit = await cachedSynthesize({ cacheDir: dir }, legacyParts, synthesize);
  assert.equal(calls, 0);
  assert.deepEqual([...hit.bytes], [4, 5, 6]);

  // 一旦提供了新增字段，语义变了，就不能再回退到旧 key。
  await cachedSynthesize({ cacheDir: dir }, { ...legacyParts, emotion: "happy" }, synthesize);
  assert.equal(calls, 1);
});

test("读取时 TTL 过期会重新合成", async (t) => {
  const dir = setup(t);
  let calls = 0;
  const synthesize = async () => {
    calls += 1;
    return audio(1);
  };
  const deps = { cacheDir: dir, policy: { maxAgeMs: 40 } };

  await cachedSynthesize(deps, parts(), synthesize);
  await delay(80);
  clearMemoryCache();
  await cachedSynthesize(deps, parts(), synthesize);
  assert.equal(calls, 2);
});

test("prune 按 TTL 清理过期文件并删除空目录", async (t) => {
  const dir = setup(t);
  await cachedSynthesize({ cacheDir: dir }, parts(), async () => audio(1, 2));

  const [file] = listCacheFiles(dir);
  setMtime(file, Date.now() - 60_000);

  const result = pruneDiskCache(dir, {
    maxAgeMs: 1000,
    maxBytes: Infinity,
    maxEntries: Infinity,
  });
  assert.equal(result.removed, 1);
  assert.equal(result.bytes, 2);
  assert.equal(result.files, 0);
  assert.deepEqual(fileStats(cacheStats(dir)), {
    files: 0,
    bytes: 0,
    oldestMs: null,
    newestMs: null,
    buckets: 0,
    byFormat: {},
  });
  assert.equal(fs.existsSync(path.dirname(file)), false, "空 bucket 应被删除");
  assert.equal(fs.existsSync(dir), true, "缓存根目录必须保留");
});

test("prune 按容量从旧到新淘汰", async (t) => {
  const dir = setup(t);
  for (let index = 0; index < 3; index += 1) {
    await cachedSynthesize(
      { cacheDir: dir },
      parts({ text: `第 ${index} 段` }),
      async () => audio(...Array(100).fill(index)),
    );
  }

  const files = listCacheFiles(dir);
  assert.equal(files.length, 3);
  files.forEach((file, index) => setMtime(file, Date.now() - (files.length - index) * 1000));

  const result = pruneDiskCache(dir, {
    maxBytes: 150,
    maxAgeMs: Infinity,
    maxEntries: Infinity,
  });
  assert.equal(result.removed, 2);
  assert.equal(result.bytes, 200);
  assert.equal(result.files, 1);
  const stats = cacheStats(dir);
  assert.equal(stats.files, 1);
  assert.equal(stats.bytes, 100);
});

test("prune 按 maxEntries 从旧到新淘汰", async (t) => {
  const dir = setup(t);
  for (let index = 0; index < 4; index += 1) {
    await cachedSynthesize(
      { cacheDir: dir },
      parts({ text: `条目 ${index}` }),
      async () => audio(1),
    );
  }

  const files = listCacheFiles(dir);
  assert.equal(files.length, 4);
  files.forEach((file, index) => setMtime(file, Date.now() - (files.length - index) * 1000));

  const result = pruneDiskCache(dir, {
    maxEntries: 2,
    maxBytes: Infinity,
    maxAgeMs: Infinity,
  });
  assert.equal(result.removed, 2);
  assert.equal(result.files, 2);
  assert.equal(cacheStats(dir).files, 2);
});

test("prune 清理 tmp，clear 清空磁盘但保留根目录", async (t) => {
  const dir = setup(t);
  const keyParts = parts();
  await cachedSynthesize({ cacheDir: dir }, keyParts, async () => audio(1, 2, 3, 4));

  const key = cacheKeyFor(keyParts);
  const bucket = path.join(dir, key.slice(0, 2));
  const tmp = path.join(bucket, `${key}.mp3.999.123.tmp`);
  fs.writeFileSync(tmp, "partial");

  const pruned = pruneDiskCache(dir, {
    maxAgeMs: Infinity,
    maxBytes: Infinity,
    maxEntries: Infinity,
  });
  assert.equal(pruned.removed, 1);
  assert.equal(fs.existsSync(tmp), false);
  assert.equal(cacheStats(dir).files, 1);

  const staleTmp = path.join(bucket, "deadbeef.mp3.1.1.tmp");
  fs.writeFileSync(staleTmp, "partial");
  const cleared = clearDiskCache(dir);
  assert.equal(cleared.removed, 2);
  assert.ok(cleared.bytes > 0);
  assert.equal(fs.existsSync(tmp), false);
  assert.equal(fs.existsSync(staleTmp), false);
  assert.equal(fs.existsSync(dir), true);
  assert.deepEqual(fileStats(cacheStats(dir)), {
    files: 0,
    bytes: 0,
    oldestMs: null,
    newestMs: null,
    buckets: 0,
    byFormat: {},
  });
});

test("同一 key 并发合成只调用一次 synthesize", async (t) => {
  const dir = setup(t);
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const synthesize = async () => {
    calls += 1;
    await gate;
    return audio(9, 9);
  };

  const first = cachedSynthesize({ cacheDir: dir }, parts(), synthesize);
  const second = cachedSynthesize({ cacheDir: dir }, parts(), synthesize);
  await delay(20);
  assert.equal(calls, 1, "并发调用应共享同一个在途 Promise");

  release();
  const [left, right] = await Promise.all([first, second]);
  assert.deepEqual([...left.bytes], [9, 9]);
  assert.deepEqual([...right.bytes], [9, 9]);
  assert.equal(cacheStats(dir).files, 1);
});

test("合成失败不写磁盘、不污染内存", async (t) => {
  const dir = setup(t);
  let attempts = 0;
  const failing = async () => {
    attempts += 1;
    throw new Error("合成失败");
  };

  await assert.rejects(cachedSynthesize({ cacheDir: dir }, parts(), failing), /合成失败/);
  assert.equal(attempts, 1);
  assert.equal(cacheStats(dir).files, 0);

  const recovered = await cachedSynthesize({ cacheDir: dir }, parts(), async () => {
    attempts += 1;
    return audio(5);
  });
  assert.equal(attempts, 2, "失败条目应从内存清掉，重试会再次合成");
  assert.deepEqual([...recovered.bytes], [5]);
  assert.equal(cacheStats(dir).files, 1);
});

test("policy disabled 时不读写磁盘，只保留在途去重", async (t) => {
  const dir = setup(t);
  let calls = 0;
  const synthesize = async () => {
    calls += 1;
    return audio(3);
  };
  const deps = { cacheDir: dir, policy: { enabled: false } };

  const first = cachedSynthesize(deps, parts(), synthesize);
  const second = cachedSynthesize(deps, parts(), synthesize);
  const [left, right] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.deepEqual([...left.bytes], [3]);
  assert.deepEqual([...right.bytes], [3]);
  assert.equal(cacheStats(dir).files, 0);

  await cachedSynthesize(deps, parts(), synthesize);
  assert.equal(calls, 2, "禁用后再次调用应重新合成，不能读盘或命中内存");
  assert.equal(cacheStats(dir).files, 0);
  assert.deepEqual(memoryCacheStats(), { entries: 0, bytes: 0 }, "禁用时完成后不保留内存结果");
});

test("禁用缓存后不再读取已经存在的内存条目", async (t) => {
  const dir = setup(t);
  let calls = 0;
  const keyParts = parts({ text: "已存在的内存条目" });
  const synthesize = async () => {
    calls += 1;
    return audio(4);
  };

  await cachedSynthesize({ cacheDir: dir }, keyParts, synthesize);
  assert.equal(calls, 1);
  await cachedSynthesize({ cacheDir: dir, policy: { enabled: false } }, keyParts, synthesize);
  assert.equal(calls, 2, "策略关闭时不能继续命中内存");
  assert.equal(cacheStats(dir).files, 1, "禁用后不清理也不新增磁盘文件");
});

test("超过 8MB 或空 byte 不落盘", async (t) => {
  const dir = setup(t);
  await cachedSynthesize({ cacheDir: dir }, parts({ text: "大文件" }), async () => ({
    bytes: new Uint8Array(8 * 1024 * 1024 + 1),
    mime: "audio/mpeg",
    format: "mp3",
  }));
  assert.equal(cacheStats(dir).files, 0);

  await cachedSynthesize({ cacheDir: dir }, parts({ text: "空文件" }), async () => ({
    bytes: new Uint8Array(0),
    mime: "audio/mpeg",
    format: "mp3",
  }));
  assert.equal(cacheStats(dir).files, 0);
});

test("写入成功后立即清理配额，且不删除刚写入的最新条目", async (t) => {
  const dir = setup(t);
  const deps = {
    cacheDir: dir,
    policy: { maxBytes: 10, maxAgeMs: Infinity, maxEntries: Infinity },
  };

  await cachedSynthesize(deps, parts({ text: "旧条目" }), async () => audio(1, 2, 3, 4, 5, 6));
  await delay(5);
  await cachedSynthesize(deps, parts({ text: "新条目" }), async () => audio(7, 8, 9, 10, 11, 12));

  const stats = cacheStats(dir);
  assert.equal(stats.files, 1, "写后清理应收敛到配额内");
  assert.ok(stats.bytes <= 10);
  const newestKey = cacheKeyFor(parts({ text: "新条目" }));
  const newest = listCacheFiles(dir).find((file) => path.basename(file).startsWith(newestKey));
  assert.ok(newest, "刚写入的最新条目不能被清理掉");
});

test("内存层按条目上限做 LRU 淘汰", async (t) => {
  setup(t);
  const deps = { cacheDir: "" };
  for (let index = 0; index < 130; index += 1) {
    await cachedSynthesize(deps, parts({ text: `内存条目 ${index}` }), async () => audio(1));
  }

  let calls = 0;
  await cachedSynthesize(deps, parts({ text: "内存条目 0" }), async () => {
    calls += 1;
    return audio(2);
  });
  assert.equal(calls, 1, "最早的条目应被淘汰");

  calls = 0;
  await cachedSynthesize(deps, parts({ text: "内存条目 129" }), async () => {
    calls += 1;
    return audio(3);
  });
  assert.equal(calls, 0, "最新条目应命中内存");
  assert.ok(memoryCacheStats().entries <= 128);
});

test("内存层按 64MB 字节上限淘汰", async (t) => {
  setup(t);
  const deps = { cacheDir: "" };
  const bytes = new Uint8Array(8 * 1024 * 1024);
  for (let index = 0; index < 9; index += 1) {
    await cachedSynthesize(deps, parts({ text: `大内存条目 ${index}` }), async () => ({
      bytes,
      mime: "audio/mpeg",
      format: "mp3",
    }));
  }

  const stats = memoryCacheStats();
  assert.ok(stats.bytes <= 64 * 1024 * 1024, "内存字节数不能超过 64MB");
  assert.ok(stats.entries <= 8);

  let calls = 0;
  await cachedSynthesize(deps, parts({ text: "大内存条目 0" }), async () => {
    calls += 1;
    return { bytes, mime: "audio/mpeg", format: "mp3" };
  });
  assert.equal(calls, 1, "最早的 8MB 条目应被字节上限淘汰");
});

test("统计内存/磁盘命中，并在内存命中时节流刷新磁盘 mtime", async (t) => {
  const dir = setup(t);
  let calls = 0;
  const synthesize = async () => {
    calls += 1;
    return audio(1, 2, 3);
  };

  await cachedSynthesize({ cacheDir: dir }, parts(), synthesize);
  const [file] = listCacheFiles(dir);
  const oldMtime = Date.now() - 60 * 60 * 1000;
  setMtime(file, oldMtime);

  await cachedSynthesize({ cacheDir: dir }, parts(), synthesize);
  assert.equal(calls, 1, "第二次应命中内存");
  assert.ok(fs.statSync(file).mtimeMs > oldMtime, "内存命中应刷新旧 mtime");

  let stats = cacheStats(dir);
  assert.equal(stats.misses, 1);
  assert.equal(stats.hits, 1);
  assert.equal(stats.memoryHits, 1);
  assert.equal(stats.diskHits, 0);
  assert.equal(stats.hitRate, 0.5);

  clearMemoryCache();
  await cachedSynthesize({ cacheDir: dir }, parts(), synthesize);
  assert.equal(calls, 1, "清空内存后应命中磁盘");
  stats = cacheStats(dir);
  assert.equal(stats.misses, 1);
  assert.equal(stats.hits, 2);
  assert.equal(stats.memoryHits, 1);
  assert.equal(stats.diskHits, 1);
  assert.equal(stats.hitRate, 2 / 3);
});
