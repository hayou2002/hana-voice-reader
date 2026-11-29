import test from "node:test";
import assert from "node:assert/strict";

import {
  PERSONA_PRESETS,
  buildStyleInstruction,
  personaInstruction,
  quirkFor,
} from "../voice/emotion.js";

test("ships a small set of distinct persona presets", () => {
  assert.ok(PERSONA_PRESETS.length >= 4);
  const ids = PERSONA_PRESETS.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, "preset id 不能重复");
  for (const preset of PERSONA_PRESETS) {
    assert.ok(preset.label.length > 0);
    assert.ok(preset.instruction.length > 10);
  }
});

test("returns an empty instruction when no persona is set", () => {
  assert.equal(personaInstruction(null), "");
  assert.equal(personaInstruction({}), "");
  assert.equal(personaInstruction({ mode: "" }), "");
  assert.equal(personaInstruction({ mode: "unknown" }), "");
});

test("every preset carries the anti-sycophancy guardrails", () => {
  for (const preset of PERSONA_PRESETS) {
    const text = personaInstruction({ mode: preset.id });
    assert.match(text, /不要过度讨好/);
    assert.match(text, /不调情|不使用调情/);
  }
});

test("custom persona is trimmed, capped and still guarded", () => {
  const text = personaInstruction({ mode: "custom", custom: "  像一位耐心的老师  " });
  assert.match(text, /像一位耐心的老师/);
  assert.match(text, /不要过度讨好/);
  assert.equal(personaInstruction({ mode: "custom", custom: "   " }), "");
  const long = personaInstruction({ mode: "custom", custom: "啊".repeat(500) });
  assert.ok(long.length <= 160 + 40, "自定义描述应被截断");
});

test("quirk is off by default and in work scenes", () => {
  assert.equal(quirkFor({ mode: "off" }).mode, "off");
  assert.equal(quirkFor({ mode: "tease", scene: "work", index: 1 }).mode, "off");
  assert.equal(quirkFor({ mode: "cute", scene: "project", index: 1 }).mode, "off");
});

test("quirk never fires on serious or concerned content", () => {
  assert.equal(
    quirkFor({ mode: "tease", scene: "chat", emotion: "serious", index: 1 }).mode,
    "off",
  );
  assert.equal(
    quirkFor({ mode: "cute", scene: "chat", emotion: "concerned", index: 1 }).mode,
    "off",
  );
});

test("quirk respects its per-turn quota instead of firing every chunk", () => {
  const fired = [];
  for (let index = 0; index < 12; index += 1) {
    if (quirkFor({ mode: "tease", scene: "chat", emotion: "warm", index }).mode !== "off") {
      fired.push(index);
    }
  }
  assert.ok(fired.length > 0, "闲聊里应该偶尔出现");
  assert.ok(fired.length <= 3, `12 段里最多 3 次，实际 ${fired.length}`);
  assert.ok(!fired.includes(0), "第一段不搞怪");
});

test("style instruction puts persona first and keeps emotion after it", () => {
  const text = buildStyleInstruction({
    scene: "chat",
    emotion: "warm",
    intensity: 1,
    persona: { mode: "warm-friend" },
    pauseAfterMs: 120,
  });
  const personaAt = text.indexOf("温和");
  const sceneAt = text.indexOf("场景：闲聊");
  assert.ok(personaAt >= 0 && sceneAt > personaAt, "人设应在情绪描述之前");
  assert.match(text, /本段情绪：温暖/);
});

test("persona alone still produces an instruction when emotion is off", () => {
  const text = buildStyleInstruction({
    scene: "chat",
    emotion: "neutral",
    intensity: 0,
    persona: { mode: "calm-pro" },
  });
  assert.match(text, /沉稳/);
  assert.match(text, /不添加情绪表演/);
});
