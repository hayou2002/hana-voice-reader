import test from "node:test";
import assert from "node:assert/strict";
import { synthesize } from "../voice/tts-adapters.js";

const AUDIO = Buffer.from("ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000", "binary");

function streamJson(objects) {
  return objects.map((item) => JSON.stringify(item)).join("\n");
}

test("豆包语音合成：按流式 JSON 拼接音频并发送正确请求", async () => {
  let captured;
  const result = await synthesize(
    "vr-volcengine-speech",
    { apiKey: "test-key", baseUrl: "https://openspeech.example" },
    "你好。",
    {
      model: "seed-tts-2.0-standard",
      voice: "zh_female_vv_uranus_bigtts",
      speed: 1.2,
      format: "mp3",
      fetch: async (url, init) => {
        captured = { url, init };
        return new Response(
          streamJson([
            { code: 0, data: AUDIO.subarray(0, 4).toString("base64") },
            { code: 0, data: AUDIO.subarray(4).toString("base64") },
            { code: 20000000, data: "" },
          ]),
          { status: 200, headers: { "content-type": "text/plain" } },
        );
      },
    },
  );
  assert.equal(captured.url, "https://openspeech.example/api/v3/tts/unidirectional");
  assert.equal(captured.init.headers["X-Api-Key"], "test-key");
  assert.equal(captured.init.headers["X-Api-Resource-Id"], "seed-tts-2.0");
  const body = JSON.parse(captured.init.body);
  assert.equal(body.req_params.text, "你好。");
  assert.equal(body.req_params.speaker, "zh_female_vv_uranus_bigtts");
  assert.equal(body.req_params.audio_params.speech_rate, 20);
  assert.deepEqual(Buffer.from(result.bytes), AUDIO);
  assert.equal(result.format, "mp3");
});

test("豆包语音合成：业务错误码不会伪装成成功", async () => {
  await assert.rejects(
    () =>
      synthesize(
        "vr-volcengine-speech",
        { apiKey: "secret", baseUrl: "https://openspeech.example" },
        "你好。",
        {
          fetch: async () =>
            new Response(streamJson([{ code: 45000001, message: "invalid speaker" }]), {
              status: 200,
            }),
        },
      ),
    /45000001/,
  );
});
