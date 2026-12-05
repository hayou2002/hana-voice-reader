/**
 * 朗读方案（prosody preset）。
 *
 * 方案只描述「怎么读」：语速、停顿、语气和风格说明；不绑定具体供应商。
 * 内置方案给出经过实测的起点，用户可以把当前细节另存成自己的方案。
 *
 * 语速不建议靠全局倍速硬拉：MiMo 这类模型在 1.00× 时已经是偏快的
 * 播报语速，1.25× 会明显失真。真人感来自「自然的语速 + 句间停顿 +
 * 一句简短风格说明」，所以方案的默认值全部落在 0.95–1.10 之间。
 */

import { DEFAULT_EMOTION, DEFAULT_STRATEGY } from "./speech-text.js";

/** 方案里的 {pace} 会按实际语速替换，避免「选了稍快却还让模型慢一点」。 */
export const PACE_TOKEN = "{pace}";

export function paceWord(speed) {
  const value = Number(speed);
  if (!Number.isFinite(value)) return "语速自然";
  if (value <= 0.94) return "语速稍慢";
  if (value >= 1.12) return "语速稍快";
  return "语速自然";
}

export function renderPresetInstruction(preset, speed) {
  const text = String(preset?.instruction || "").trim();
  if (!text) return "";
  return text.replaceAll(PACE_TOKEN, paceWord(speed));
}

const baseStrategy = {
  ...DEFAULT_STRATEGY,
  enabled: true,
  breathMode: "natural",
  sentencePauseMs: 180,
  paragraphPauseMs: 420,
};

/**
 * 内置方案。排序即 UI 顺序，第一个是默认推荐。
 *
 * 「真人闲聊」的指令是实测定下来的：MiMo 冰糖在 1.00× 且带这句说明时
 * 约 5 字/秒，接近中文日常对话；不带说明时约 5.9 字/秒，像播报。
 */
export const BUILTIN_SPEECH_PRESETS = [
  {
    id: "human-chat",
    name: "真人闲聊",
    description: "像朋友聊天，句间留短停顿，不赶也不播音。",
    speed: 1,
    instruction: `像朋友聊天一样自然，${PACE_TOKEN}，句间有短停顿，不要播音腔。`,
    strategy: {
      ...baseStrategy,
      sentencePauseMs: 180,
      paragraphPauseMs: 420,
      emphasis: "moderate",
    },
    emotion: { ...DEFAULT_EMOTION, enabled: true, intensity: 1, sceneMode: "auto" },
    persona: { mode: "", custom: "", quirk: "off" },
  },
  {
    id: "clear-explain",
    name: "清晰讲解",
    description: "吐字清楚，重点处稍停，适合教程和长文。",
    speed: 1,
    instruction: `像耐心的讲解者，${PACE_TOKEN}，吐字清楚，重点词稍作停顿，不要夸张。`,
    strategy: {
      ...baseStrategy,
      sentencePauseMs: 240,
      paragraphPauseMs: 520,
      emphasis: "moderate",
    },
    emotion: { ...DEFAULT_EMOTION, enabled: false, intensity: 0, sceneMode: "neutral" },
    persona: { mode: "gentle-teacher", custom: "", quirk: "off" },
  },
  {
    id: "warm-company",
    name: "温柔陪伴",
    description: "语气轻、停顿多一点，适合睡前或放松时听。",
    speed: 0.95,
    instruction: "语气温柔、耐心，像在身边轻声说话，句子之间留一点呼吸。",
    strategy: {
      ...baseStrategy,
      sentencePauseMs: 300,
      paragraphPauseMs: 620,
      emphasis: "off",
    },
    emotion: { ...DEFAULT_EMOTION, enabled: true, intensity: 1, sceneMode: "chat" },
    persona: { mode: "warm-friend", custom: "", quirk: "off" },
  },
  {
    id: "quick-scan",
    name: "快速浏览",
    description: "少停顿、跳过链接，适合快速过一遍长回复。",
    speed: 1.1,
    instruction: `保持自然，${PACE_TOKEN}，句子之间只留很短的停顿。`,
    strategy: {
      ...baseStrategy,
      sentencePauseMs: 80,
      paragraphPauseMs: 180,
      emphasis: "off",
      skipUrls: true,
      skipEmoji: true,
    },
    emotion: { ...DEFAULT_EMOTION, enabled: false, intensity: 0, sceneMode: "auto" },
    persona: { mode: "", custom: "", quirk: "off" },
  },
];

export const BUILTIN_PRESET_IDS = new Set(BUILTIN_SPEECH_PRESETS.map((preset) => preset.id));

export function builtinPreset(id) {
  return BUILTIN_SPEECH_PRESETS.find((preset) => preset.id === id) || null;
}

/** 用用户保存的调整版覆盖内置预设的对应字段。 */
export function mergePreset(base, override) {
  if (!base) return null;
  if (!override) return base;
  return {
    ...base,
    ...override,
    strategy: { ...(base.strategy || {}), ...(override.strategy || {}) },
    emotion: { ...(base.emotion || {}), ...(override.emotion || {}) },
    persona: { ...(base.persona || {}), ...(override.persona || {}) },
  };
}

/** 同时查内置和用户方案；config 是完整配置（含 speech.customPresets）。 */
export function findSpeechPreset(config, id) {
  if (!id) return null;
  const base = builtinPreset(id);
  if (base) return mergePreset(base, config?.speech?.presetOverrides?.[id]);
  return (config?.speech?.customPresets || []).find((preset) => preset.id === id) || null;
}

export function isBuiltinPreset(id) {
  return BUILTIN_PRESET_IDS.has(id);
}
