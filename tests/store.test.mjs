import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CONFIG,
  normalizeConfig,
  normalizeScheme,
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
