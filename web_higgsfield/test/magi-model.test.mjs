import test from "node:test";
import assert from "node:assert/strict";
import { MAGI_MODEL, buildMagiPayload } from "../magi-model.mjs";
import { mediaLimits } from "../../OpenAI-API/frame.mjs";
import { freeQuota } from "../queue-policy.mjs";

test("Magi 2.5 supports 1080P and free quota routing", () => {
  assert.deepEqual(MAGI_MODEL.resolutions, ["1080P"]);
  assert.deepEqual(mediaLimits.magi_2_5, [50, 10, 10]);
  assert.equal(freeQuota({ freeGensMap: { magi_2_5: 2 } }, "magi_2_5"), 2);
  assert.equal(freeQuota({ freeGensMap: { cameo: 1 } }, "magi_2_5"), 0);
});

test("Magi 2.5 default payload matches the website fields", () => {
  const image = { role: "image", data: { id: "image1", type: "media_input" } };
  const result = buildMagiPayload({ resolution: "1080P", ratio: "16:9", duration: 5 },
    "Test prompt", [image]);
  assert.deepEqual(result, { params: {
    prompt: "Test prompt", medias: [image], resolution: "1080p",
    generate_audio: true, batch_size: 1, model: "default",
    duration: 5, aspect_ratio: "16:9",
  } });
  assert.throws(() => buildMagiPayload({ resolution: "720P" }, "Test", []), /仅支持 1080P/);
  assert.throws(() => buildMagiPayload({ duration: 31 }, "Test", []), /4–30 秒/);
  assert.throws(() => buildMagiPayload({}, "Test",
    Array.from({ length: 51 }, (_, i) => ({ role: "image", data: { id: String(i) } }))),
    /超出数量限制/);
});
