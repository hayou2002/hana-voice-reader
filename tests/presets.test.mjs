import test from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_SPEECH_PRESETS,
  PACE_TOKEN,
  findSpeechPreset,
  paceWord,
  renderPresetInstruction,
} from "../voice/presets.js";

test("ships a small, usable set of speech presets", () => {
  assert.ok(BUILTIN_SPEECH_PRESETS.length >= 4);
  const ids = BUILTIN_SPEECH_PRESETS.map((preset) => preset.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids[0], "human-chat");
  for (const preset of BUILTIN_SPEECH_PRESETS) {
    assert.ok(preset.name.length > 0);
    assert.ok(preset.description.length > 0);
    assert.ok(preset.speed >= 0.9 && preset.speed <= 1.12, `${preset.id} speed should stay natural`);
    assert.ok(preset.strategy.sentencePauseMs >= 60);
    assert.ok(preset.strategy.paragraphPauseMs >= preset.strategy.sentencePauseMs);
  }
});

test("pace words follow the actual speed instead of a fixed script", () => {
  assert.equal(paceWord(0.9), "语速稍慢");
  assert.equal(paceWord(1), "语速自然");
  assert.equal(paceWord(1.25), "语速稍快");
});

test("preset instructions replace the pace token", () => {
  const human = BUILTIN_SPEECH_PRESETS.find((preset) => preset.id === "human-chat");
  assert.ok(human.instruction.includes(PACE_TOKEN));
  assert.doesNotMatch(renderPresetInstruction(human, 1), /\{pace\}/);
  assert.match(renderPresetInstruction(human, 1), /语速自然/);
  assert.match(renderPresetInstruction(human, 1.25), /语速稍快/);
});

test("findSpeechPreset reads builtin and custom presets", () => {
  const config = {
    speech: {
      customPresets: [{ id: "sp_demo", name: "我的方案" }],
    },
  };
  assert.equal(findSpeechPreset(config, "human-chat")?.id, "human-chat");
  assert.equal(findSpeechPreset(config, "sp_demo")?.name, "我的方案");
  assert.equal(findSpeechPreset(config, "missing"), null);
});

test("builtin preset overrides replace saved fields", () => {
  const config = {
    speech: {
      presetOverrides: {
        "human-chat": {
          speed: 1.05,
          strategy: { ...BUILTIN_SPEECH_PRESETS[0].strategy, sentencePauseMs: 260 },
        },
      },
    },
  };
  const preset = findSpeechPreset(config, "human-chat");
  assert.equal(preset.speed, 1.05);
  assert.equal(preset.strategy.sentencePauseMs, 260);
  assert.equal(preset.strategy.paragraphPauseMs, BUILTIN_SPEECH_PRESETS[0].strategy.paragraphPauseMs);
});
