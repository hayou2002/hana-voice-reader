import test from "node:test";
import assert from "node:assert/strict";
import {
  builtinVoicesFor,
  listVoices,
  listModels,
} from "../voice/tts/voice-listing.js";

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch(handler) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  impl.calls = calls;
  return impl;
}

test("builtinVoicesFor returns copies and empty array for unknown ids", () => {
  const openai = builtinVoicesFor("vr-openai");
  assert.ok(openai.length > 0);
  assert.equal(builtinVoicesFor("not-a-service").length, 0);
  // 返回的是副本，改一个不影响内置表
  openai[0].id = "mutated";
  assert.notEqual(builtinVoicesFor("vr-openai")[0].id, "mutated");
});

test("listVoices falls back to builtin for providers without a public voice endpoint", async () => {
  const result = await listVoices("vr-mimo", { baseUrl: "https://api.xiaomimimo.com/v1", apiKey: "k" });
  assert.equal(result.source, "builtin");
  assert.ok(result.voices.length > 0);
  assert.equal(result.error, undefined);
});

test("listVoices returns builtin when no fetch channel is available", async () => {
  const result = await listVoices("vr-azure", { baseUrl: "https://x", apiKey: "k" });
  assert.equal(result.source, "builtin");
  assert.ok(result.error.includes("网络通道"));
});

test("listVoices fetches ElevenLabs voices from the API", async () => {
  const fetchImpl = mockFetch(() =>
    jsonResponse({
      voices: [
        { voice_id: "v1", name: "Rachel", labels: { language: "English", gender: "Female" } },
        { voice_id: "v2", name: "Antoni", labels: { gender: "Male" } },
      ],
    }),
  );
  const result = await listVoices(
    "vr-elevenlabs",
    { baseUrl: "https://api.elevenlabs.io", apiKey: "sk-test" },
    fetchImpl,
  );
  assert.equal(result.source, "api");
  assert.equal(result.voices.length, 2);
  assert.equal(result.voices[0].id, "v1");
  assert.equal(result.voices[0].displayName, "Rachel");
  assert.equal(result.voices[0].language, "English");
  assert.equal(result.voices[0].gender, "female");
  assert.equal(result.voices[0].source, "api");
  // 请求头带 xi-api-key
  assert.equal(fetchImpl.calls[0].init.headers["xi-api-key"], "sk-test");
});

test("listVoices fetches MiniMax voices from the API", async () => {
  const fetchImpl = mockFetch((url, init) => {
    assert.match(url, /\/get_voice$/);
    assert.equal(init.method, "POST");
    return jsonResponse({
      system_voice: [
        { voice_id: "female-shaonv", voice_name: "少女音色" },
        { voice_id: "presenter_male", voice_name: "男性主持人" },
      ],
    });
  });
  const result = await listVoices(
    "vr-minimax",
    { baseUrl: "https://api.minimaxi.com/v1", apiKey: "k" },
    fetchImpl,
  );
  assert.equal(result.source, "api");
  assert.equal(result.voices.length, 2);
  assert.equal(result.voices[0].id, "female-shaonv");
  assert.equal(result.voices[0].displayName, "少女音色");
});

test("listVoices fetches Fish Audio voices from /model", async () => {
  const fetchImpl = mockFetch((url) => {
    assert.match(url, /\/model$/);
    return jsonResponse({
      total: 2,
      items: [
        { _id: "ref-a", title: "温柔女声" },
        { _id: "ref-b", title: "磁性男声" },
      ],
    });
  });
  const result = await listVoices(
    "vr-fish-audio",
    { baseUrl: "https://api.fish.audio", apiKey: "k" },
    fetchImpl,
  );
  assert.equal(result.source, "api");
  assert.equal(result.voices.length, 2);
  assert.equal(result.voices[0].id, "ref-a");
  assert.equal(result.voices[0].displayName, "温柔女声");
});

test("listVoices falls back to builtin on HTTP failure", async () => {
  const fetchImpl = mockFetch(() => jsonResponse({ error: "nope" }, 401));
  const result = await listVoices(
    "vr-azure",
    { baseUrl: "https://x", apiKey: "k" },
    fetchImpl,
  );
  assert.equal(result.source, "builtin");
  assert.ok(result.error.includes("Azure"));
  assert.ok(result.error.includes("401"));
  assert.ok(result.voices.length > 0);
});

test("listVoices falls back to builtin when the API returns no voices", async () => {
  const fetchImpl = mockFetch(() => jsonResponse({ voices: [] }));
  const result = await listVoices(
    "vr-elevenlabs",
    { baseUrl: "https://api.elevenlabs.io", apiKey: "k" },
    fetchImpl,
  );
  assert.equal(result.source, "builtin");
  assert.ok(result.error.includes("没有返回音色"));
});

test("listVoices never leaks the api key in errors", async () => {
  const secret = "sk-supersecret-123456";
  const fetchImpl = mockFetch(() => {
    throw new Error(`fetch failed with ${secret}`);
  });
  const result = await listVoices(
    "vr-elevenlabs",
    { baseUrl: "https://api.elevenlabs.io", apiKey: secret },
    fetchImpl,
  );
  assert.equal(result.source, "builtin");
  assert.ok(!result.error.includes(secret), "error must not contain the api key");
  assert.ok(result.error.includes("[REDACTED]"));
});

test("listModels parses OpenAI-compatible /models", async () => {
  const fetchImpl = mockFetch((url) => {
    assert.match(url, /\/models$/);
    return jsonResponse({ data: [{ id: "tts-1" }, { id: "gpt-4o-mini-tts" }] });
  });
  const result = await listModels("vr-openai", { baseUrl: "https://api.openai.com/v1", apiKey: "k" }, fetchImpl);
  assert.equal(result.source, "api");
  assert.deepEqual(result.models, [
    { id: "tts-1", displayName: "tts-1" },
    { id: "gpt-4o-mini-tts", displayName: "gpt-4o-mini-tts" },
  ]);
});

test("listModels parses Gemini models and strips the models/ prefix", async () => {
  const fetchImpl = mockFetch((url) => {
    assert.match(url, /\/models\?key=/);
    return jsonResponse({ models: [{ name: "models/gemini-2.5-flash-preview-tts", displayName: "TTS" }] });
  });
  const result = await listModels("vr-gemini", { baseUrl: "https://generativelanguage.googleapis.com/v1beta", apiKey: "k" }, fetchImpl);
  assert.equal(result.source, "api");
  assert.deepEqual(result.models, [
    { id: "gemini-2.5-flash-preview-tts", displayName: "TTS" },
  ]);
});

test("listModels parses ElevenLabs models", async () => {
  const fetchImpl = mockFetch((url) => {
    assert.match(url, /\/v1\/models$/);
    return jsonResponse({ data: [{ id: "eleven_multilingual_v2", name: "Multilingual v2" }] });
  });
  const result = await listModels("vr-elevenlabs", { baseUrl: "https://api.elevenlabs.io", apiKey: "k" }, fetchImpl);
  assert.equal(result.source, "api");
  assert.deepEqual(result.models, [
    { id: "eleven_multilingual_v2", displayName: "Multilingual v2" },
  ]);
});

test("listModels returns empty for providers without a public model endpoint", async () => {
  const result = await listModels("vr-mimo", { baseUrl: "https://api.xiaomimimo.com/v1", apiKey: "k" });
  assert.equal(result.source, "builtin");
  assert.deepEqual(result.models, []);
  assert.ok(result.error.includes("没有公开的模型列表接口"));
});

test("listModels does not leak the api key in errors", async () => {
  const secret = "sk-modelsecret-abcdef";
  const fetchImpl = mockFetch(() => {
    throw new Error(`boom ${secret}`);
  });
  const result = await listModels("vr-openai", { baseUrl: "https://api.openai.com/v1", apiKey: secret }, fetchImpl);
  assert.equal(result.source, "builtin");
  assert.ok(!result.error.includes(secret));
  assert.ok(result.error.includes("[REDACTED]"));
});
