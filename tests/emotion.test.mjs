import test from "node:test";
import assert from "node:assert/strict";

import {
  EMOTIONS,
  applyEmotionToInstruction,
  buildStyleInstruction,
  capabilityForService,
  classifyEmotion,
  detectScene,
  emotionParamFor,
} from "../voice/emotion.js";

test("exports the supported emotions", () => {
  assert.deepEqual(EMOTIONS, [
    "neutral",
    "warm",
    "cheerful",
    "serious",
    "concerned",
    "curious",
    "calm",
  ]);
});

test("detects scenes from chinese and english titles and paths", () => {
  assert.equal(detectScene({ sessionTitle: "备考数学" }), "study");
  assert.equal(detectScene({ sessionTitle: "study plan" }), "study");
  assert.equal(detectScene({ sessionTitle: "闲聊" }), "chat");
  assert.equal(detectScene({ sessionTitle: "工作台" }), "work");
  assert.equal(detectScene({ sessionTitle: "debug the app" }), "work");
  assert.equal(detectScene({ sessionTitle: "workspace" }), "project");
  assert.equal(detectScene({ sessionTitle: "example" }), "neutral");
  assert.equal(detectScene({ mode: "project" }), "project");
  assert.equal(
    detectScene({ sessionPath: "D:\\AI\\OH-Workspace\\projects\\openhanako" }),
    "project",
  );
  assert.equal(detectScene({ mode: "chat" }), "chat");
  assert.equal(detectScene({}), "neutral");
});

test("gives study and explicit chat titles precedence over project paths", () => {
  assert.equal(
    detectScene({
      sessionTitle: "备考复习",
      sessionPath: "D:\\AI\\OH-Workspace\\projects\\study",
    }),
    "study",
  );
  assert.equal(
    detectScene({
      sessionTitle: "闲聊",
      sessionPath: "D:\\AI\\OH-Workspace\\projects\\openhanako",
    }),
    "chat",
  );
});

test("explicit meaning outranks punctuation and scene defaults", () => {
  const worried = classifyEmotion("抱歉，这次失败了！", {
    scene: "chat",
  });
  assert.equal(worried.emotion, "concerned");

  const warm = classifyEmotion("别担心，有我在。", { scene: "work" });
  assert.equal(warm.emotion, "warm");
});

test("uses punctuation, emoji and scene defaults when no explicit word exists", () => {
  assert.equal(classifyEmotion("这是为什么呢？", { scene: "neutral" }).emotion, "curious");
  assert.equal(classifyEmotion("今天天气不错 😊", { scene: "neutral" }).emotion, "cheerful");
  assert.equal(classifyEmotion("先这样吧。", { scene: "chat" }).emotion, "warm");
  assert.equal(classifyEmotion("先这样吧。", { scene: "project" }).emotion, "calm");
});

test("reads trailing chinese particles as tone, not just punctuation", () => {
  // 句末「吗/呢」是疑问，即使没有问号
  assert.equal(classifyEmotion("你今天要过来吗", { scene: "chat" }).emotion, "curious");
  assert.equal(classifyEmotion("那明天呢", { scene: "chat" }).emotion, "curious");
  assert.match(classifyEmotion("你今天要过来吗", { scene: "chat" }).reason, /语气词/);
  // 「吧」是商量/缓和，闲聊里算温暖；工作场景保持平稳
  assert.equal(classifyEmotion("那我们就这样吧", { scene: "chat" }).emotion, "warm");
  assert.equal(classifyEmotion("那我们就这样吧", { scene: "work" }).emotion, "calm");
  // 名词里的「吧」不算语气词：结果只能来自场景默认，不能是「句末语气词」
  assert.doesNotMatch(
    classifyEmotion("这家酒吧不错", { scene: "chat" }).reason,
    /语气词/,
  );
  // 「啊/呀/哇」带轻快，但不是无脑 cheerful
  assert.equal(classifyEmotion("真好啊", { scene: "chat" }).emotion, "cheerful");
  assert.equal(classifyEmotion("好呀", { scene: "chat" }).emotion, "cheerful");
});

test("explicit meaning still wins over trailing particles", () => {
  assert.equal(classifyEmotion("抱歉，还是失败了吧", { scene: "chat" }).emotion, "concerned");
  assert.equal(classifyEmotion("不要删除啊", { scene: "chat" }).emotion, "serious");
});

test("consecutive exclamation marks raise intensity by at most one level", () => {
  const single = classifyEmotion("太好了！", { intensity: 1 });
  const many = classifyEmotion("太好了！！！！", { intensity: 1 });
  assert.equal(single.intensity, 1);
  assert.equal(many.intensity, 2);
  assert.ok(many.intensity <= 2);
});

test("code fences, tables and numbered steps are forced calm", () => {
  assert.equal(
    classifyEmotion("```js\nconst value = 1;\n```", { scene: "chat" }).emotion,
    "calm",
  );
  assert.equal(
    classifyEmotion("| 名称 | 状态 |\n| --- | --- |\n| A | B |", {
      scene: "chat",
    }).emotion,
    "calm",
  );
  assert.equal(
    classifyEmotion("1. 打开设置\n2. 关闭开关", { scene: "chat" }).emotion,
    "calm",
  );
  assert.notEqual(
    classifyEmotion("先执行 `npm test`。", { scene: "chat" }).emotion,
    "calm",
    "行内代码不应把整段强制判成平稳",
  );
  assert.equal(
    classifyEmotion("第一步先打开；第二步再关闭。", { scene: "chat" }).emotion,
    "calm",
  );
});

test("single exclamation is not cheerful and danger wins over positive words", () => {
  assert.notEqual(classifyEmotion("请稍等！", { scene: "neutral" }).emotion, "cheerful");
  assert.equal(classifyEmotion("不要删除！", { scene: "chat" }).emotion, "serious");
  assert.equal(classifyEmotion("太好了，但不要删除！", { scene: "chat" }).emotion, "serious");
});

test("limits consecutive strong emotion bursts instead of hard-cutting chunk three", () => {
  const history = [
    { emotion: "cheerful", intensity: 2 },
    { emotion: "cheerful", intensity: 2 },
  ];
  const sameBurst = classifyEmotion("太好了！！", { scene: "chat", intensity: 2, history });
  assert.equal(sameBurst.intensity, 1);
  assert.match(sameBurst.reason, /连续/);

  const alternating = classifyEmotion("太好了！！", {
    scene: "chat",
    intensity: 2,
    history: [
      { emotion: "cheerful", intensity: 2 },
      { emotion: "serious", intensity: 2 },
    ],
  });
  assert.equal(alternating.intensity, 2, "不同情绪交替时不应单纯按第 3 段降级");
});

test("long work and project passages lower intensity after punctuation", () => {
  const text = `太好了！！${"这一段内容继续写下去。".repeat(40)}`;
  const result = classifyEmotion(text, {
    scene: "project",
    intensity: 1,
    index: 0,
  });
  assert.equal(result.intensity, 1);
  assert.match(result.reason, /降一档/);
});

test("clamps intensity and neutralizes a disabled emotion layer", () => {
  assert.equal(classifyEmotion("太好了！！", { intensity: 9 }).intensity, 2);
  const off = classifyEmotion("太好了！！", { intensity: 0 });
  assert.equal(off.emotion, "neutral");
  assert.equal(off.intensity, 0);
});

test("builds a short chinese performance instruction", () => {
  const withEmphasis = buildStyleInstruction({
    scene: "chat",
    emotion: "warm",
    intensity: 1,
    emphasis: true,
    pauseAfterMs: 220,
  });
  assert.match(withEmphasis, /闲聊/);
  assert.match(withEmphasis, /温暖/);
  assert.match(withEmphasis, /重读加粗部分/);
  assert.match(withEmphasis, /220/);

  const withoutEmphasis = buildStyleInstruction({
    scene: "work",
    emotion: "calm",
    intensity: 1,
    emphasis: false,
    pauseAfterMs: 80,
  });
  assert.doesNotMatch(withoutEmphasis, /重读/);
  assert.match(withoutEmphasis, /工作/);
  assert.match(withoutEmphasis, /80/);
});

test("maps minimax emotions to its english whitelist only", () => {
  assert.equal(emotionParamFor("vr-minimax", "cheerful"), "happy");
  assert.equal(emotionParamFor("vr-minimax", "concerned"), "sad");
  assert.equal(emotionParamFor("vr-minimax", "curious"), "surprised");
  assert.equal(emotionParamFor("vr-minimax", "happy"), "happy");
  assert.equal(emotionParamFor("vr-openai-realtime", "cheerful"), null);
  assert.equal(emotionParamFor("vr-minimax", "unknown"), null);
});

test("maps service capabilities", () => {
  assert.equal(capabilityForService("vr-openai-realtime"), "instruction");
  assert.equal(capabilityForService("vr-mimo"), "instruction");
  assert.equal(capabilityForService("vr-step"), "instruction");
  assert.equal(capabilityForService("vr-minimax"), "emotion");
  assert.equal(capabilityForService("vr-azure"), "none");
  assert.equal(capabilityForService("vr-other"), "none");
});

test("appends emotion instructions without duplicating them", () => {
  assert.equal(applyEmotionToInstruction("自然朗读。", "自然朗读。"), "自然朗读。");
  const combined = applyEmotionToInstruction("自然朗读。", "场景：闲聊；语气温暖。");
  assert.match(combined, /自然朗读/);
  assert.match(combined, /场景：闲聊/);
  assert.match(combined, /语气温暖/);
  assert.equal(
    applyEmotionToInstruction("自然朗读。", { instruction: "场景：闲聊；语气温暖。" }),
    combined,
  );
  assert.equal(
    applyEmotionToInstruction("自然朗读。", "自然朗读。语气温暖。"),
    "自然朗读。语气温暖。",
  );
});
