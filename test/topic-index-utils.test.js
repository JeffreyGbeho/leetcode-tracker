import { test } from "node:test";
import assert from "node:assert/strict";
import {
  utf8ToBase64,
  base64ToUtf8,
} from "../scripts/utils/topic-index-utils.js";

test("UTF-8 base64 roundtrip handles Unicode and GitHub line breaks", () => {
  const original = "# My Solutions 🚀\n\nRésumé — Café — 日本語\n";
  const encoded = utf8ToBase64(original);
  const withNewlines = encoded.match(/.{1,16}/g).join("\n") + "\n";
  assert.equal(base64ToUtf8(withNewlines), original);
});
