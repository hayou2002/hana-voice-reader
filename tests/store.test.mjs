import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CONFIG,
  normalizeConfig,
  normalizeScheme,
  normalizeCustomPreset,
  toPublicConfig,
  writeConfig,
  readConfig,
  CONFIG_KEY,
} from "../voice/store.js";

function memorySdk(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    storage: {
      global: {
        async get(key, fallback) {
          return store.has(key) ? store.get(key) : fallback;
        },
        async set(key, value) {
          store.set(key, value);
        },
      },
    },
    _store: store,
  };
}

test("normalizes defaults and clamps unsafe numbers", () => {
  const config = normalizeConfig({
    speed: 100,
    maxChunkLength: 1,
    cache: { maxMB: 1, maxAgeDays: 999, maxEntries: 1 },
    speech: { strategy: { paragraphPauseMs: -1, emphasis: "loud" }, emotion: { intensity: 9 } },
  });
  assert.equal(config.speed, 2);
  assert.equal(config.maxChunkLength, 40);
  assert.equal(config.cache.maxMB, 20);
  assert.equal(config.cache.maxAgeDays, 90);
  assert.equal(config.cache.maxEntries, 50);
  assert.equal(config.speech.strategy.paragraphPauseMs, 0);
  assert.equal(config.speech.strategy.emphasis, "moderate");
  assert.equal(config.speech.emotion.intensity, 2);
});

test("keeps follow-global speed as undefined and never turns it into 1", () => {
  const scheme = normalizeScheme({
    serviceId: "vr-mimo",
    name: "MiMo",
    model: "mimo-v2.5-tts",
    voice: "茉莉",
    speed: "",
  });
  assert.equal(scheme.speed, undefined);
  const config = normalizeConfig({ schemes: [scheme] });
  assert.equal(config.schemes[0].speed, undefined);
  assert.equal(config.activeSchemeId, scheme.id);
});

test("public config hides keys but reports presence", () => {
  const config = normalizeConfig({
    schemes: [{ serviceId: "vr-openai", name: "A", apiKey: "sk-secret" }],
  });
  const pub = toPublicConfig(config);
  assert.equal(pub.schemes[0].apiKey, "");
  assert.equal(pub.schemes[0].hasApiKey, true);
  assert.doesNotMatch(JSON.stringify(pub), /sk-secret/);
});

test("writing a masked API key keeps the previous secret", async () => {
  const sdk = memorySdk({
    [CONFIG_KEY]: normalizeConfig({
      schemes: [{ id: "sch_1", serviceId: "vr-openai", name: "A", apiKey: "sk-old" }],
    }),
  });
  const current = await readConfig(sdk);
  const next = await writeConfig(sdk, {
    ...current,
    schemes: [{ ...current.schemes[0], apiKey: "", hasApiKey: true }],
  });
  assert.equal(next.schemes[0].apiKey, "sk-old");
});

test("explicit clearApiKey removes the secret", async () => {
  const sdk = memorySdk({
    [CONFIG_KEY]: normalizeConfig({
      schemes: [{ id: "sch_1", serviceId: "vr-openai", name: "A", apiKey: "sk-old" }],
    }),
  });
  const current = await readConfig(sdk);
  const next = await writeConfig(sdk, {
    ...current,
    schemes: [{ ...current.schemes[0], apiKey: "", clearApiKey: true }],
  });
  assert.equal(next.schemes[0].apiKey, "");
});

test("default config is idempotent", () => {
  const once = normalizeConfig(DEFAULT_CONFIG);
  const twice = normalizeConfig(once);
  assert.deepEqual(twice, once);
});

test("voice reader no longer carries ASR config", () => {
  const config = normalizeConfig({ asr: { enabled: true, profiles: [{ presetId: "mimo" }] } });
  assert.equal(config.asr, undefined, "识别已迁到语音输入扩展");
});

test("legacy persona and quirk values survive a reload", () => {
  const config = normalizeConfig({
    speech: {
      persona: { mode: "gentle", custom: "", quirk: "light" },
    },
  });
  assert.equal(config.speech.persona.mode, "warm-friend");
  assert.equal(config.speech.persona.quirk, "tease");

  const reloaded = normalizeConfig(config);
  assert.deepEqual(reloaded.speech.persona, config.speech.persona);
});

test("custom speech presets keep speed, pauses and style", () => {
  const preset = normalizeCustomPreset({
    id: "sp_demo",
    name: "  我的朗读方案  ",
    speed: 1.08,
    instruction: "  像朋友聊天，句间留一点呼吸。  ",
    strategy: { sentencePauseMs: 210, paragraphPauseMs: 480, breathMode: "natural" },
    emotion: { enabled: true, intensity: 1, sceneMode: "chat" },
    persona: { mode: "warm-friend", custom: "", quirk: "off" },
  });
  assert.equal(preset.name, "我的朗读方案");
  assert.equal(preset.instruction, "像朋友聊天，句间留一点呼吸。");
  assert.equal(preset.strategy.sentencePauseMs, 210);
  assert.equal(preset.strategy.paragraphPauseMs, 480);
  assert.equal(preset.emotion.sceneMode, "chat");
  assert.equal(preset.persona.mode, "warm-friend");
});

test("presetId only resolves to a real preset", () => {
  const config = normalizeConfig({
    speech: {
      presetId: "sp_missing",
      customPresets: [],
    },
  });
  assert.equal(config.speech.presetId, "");

  const withPreset = normalizeConfig({
    speech: {
      presetId: "sp_demo",
      customPresets: [{ id: "sp_demo", name: "演示" }],
    },
  });
  assert.equal(withPreset.speech.presetId, "sp_demo");
});

test("new configs start from the human-chat preset", () => {
  const config = normalizeConfig({});
  assert.equal(config.speech.presetId, "human-chat");
});

test("edited preset instruction survives a reload", () => {
  const config = normalizeConfig({
    speech: {
      presetId: "human-chat",
      presetInstruction: "  像老朋友聊天，句子之间留一点呼吸。  ",
    },
  });
  assert.equal(config.speech.presetInstruction, "像老朋友聊天，句子之间留一点呼吸。");

  const reloaded = normalizeConfig(config);
  assert.equal(reloaded.speech.presetInstruction, config.speech.presetInstruction);
});

test("stale saves do not drop saved custom presets", async () => {
  const sdk = memorySdk({
    [CONFIG_KEY]: normalizeConfig({
      speech: { customPresets: [{ id: "sp_keep", name: "保留方案" }] },
    }),
  });
  const current = await readConfig(sdk);
  const next = await writeConfig(sdk, {
    ...current,
    speech: { ...current.speech, customPresets: [] },
  });
  assert.deepEqual(next.speech.customPresets.map((item) => item.id), ["sp_keep"]);
});

test("removing a custom preset requires an explicit removePresetId", async () => {
  const sdk = memorySdk({
    [CONFIG_KEY]: normalizeConfig({
      speech: { customPresets: [{ id: "sp_gone", name: "待删除" }] },
    }),
  });
  const current = await readConfig(sdk);
  const next = await writeConfig(sdk, {
    ...current,
    speech: {
      ...current.speech,
      customPresets: [],
      removePresetId: "sp_gone",
    },
  });
  assert.deepEqual(next.speech.customPresets, []);
});

test("preset overrides only accept builtin ids", () => {
  const config = normalizeConfig({
    speech: {
      presetOverrides: {
        "human-chat": { speed: 1.04 },
        sp_demo: { speed: 1.2 },
        unknown: { speed: 1.3 },
      },
    },
  });
  assert.deepEqual(Object.keys(config.speech.presetOverrides), ["human-chat"]);
  assert.equal(config.speech.presetOverrides["human-chat"].speed, 1.04);
});

test("saving one preset override keeps others and reset removes one", async () => {
  const sdk = memorySdk({
    [CONFIG_KEY]: normalizeConfig({
      speech: {
        presetOverrides: {
          "human-chat": { speed: 1.02 },
          "quick-scan": { speed: 1.15 },
        },
      },
    }),
  });
  const current = await readConfig(sdk);
  const next = await writeConfig(sdk, {
    ...current,
    speech: {
      ...current.speech,
      presetOverrides: {
        ...current.speech.presetOverrides,
        "clear-explain": { speed: 1 },
      },
      resetPresetId: "human-chat",
    },
  });
  assert.deepEqual(
    Object.keys(next.speech.presetOverrides).sort(),
    ["clear-explain", "quick-scan"],
  );
});
