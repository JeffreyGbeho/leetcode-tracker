import { test } from "node:test";
import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import {
  buildServiceAccountJwt,
  getAccessToken,
  parseServiceAccount,
  publish,
} from "../.github/scripts/publish-chrome-web-store.mjs";

const json = (status, data) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof data === "string" ? data : JSON.stringify(data)),
});

// Answers each call from a queue keyed by "<METHOD> <last URL segment>".
function fakeStore(responses) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const key = `${options.method} ${String(url).split(":").pop()}`;
    calls.push({ key, url: String(url), options });
    const queue = responses[key];
    assert.ok(queue && queue.length > 0, `unexpected call: ${key}`);
    return queue.length > 1 ? queue.shift() : queue[0];
  };
  return { fetchImpl, calls };
}

const baseOptions = (fetchImpl, extra = {}) => ({
  token: "tok",
  publisherId: "pub",
  extensionId: "ext",
  zip: new Uint8Array([1, 2, 3]),
  expectVersion: "1.2.3",
  fetchImpl,
  sleep: async () => {},
  log: () => {},
  ...extra,
});

test("service account JWT is RS256-signed with the store scope", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = {
    client_email: "bot@project.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
  const jwt = buildServiceAccountJwt(key, 1000);
  const [header, claims, signature] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url")), { alg: "RS256", typ: "JWT" });
  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url")), {
    iss: "bot@project.iam.gserviceaccount.com",
    scope: "https://www.googleapis.com/auth/chromewebstore",
    aud: "https://oauth2.googleapis.com/token",
    iat: 1000,
    exp: 1600,
  });
  const valid = createVerify("RSA-SHA256")
    .update(`${header}.${claims}`)
    .verify(publicKey, Buffer.from(signature, "base64url"));
  assert.equal(valid, true);
});

test("parseServiceAccount rejects anything that is not a key file", () => {
  assert.throws(() => parseServiceAccount("not json"), /not valid JSON/);
  assert.throws(() => parseServiceAccount('{"client_email":"a"}'), /no client_email or private_key/);
  assert.equal(parseServiceAccount('{"client_email":"a","private_key":"k"}').client_email, "a");
});

test("getAccessToken surfaces Google's error message", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = { client_email: "a", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) };
  await assert.rejects(
    getAccessToken(key, async () => json(400, { error: { message: "invalid_grant" } })),
    /HTTP 400: invalid_grant/
  );
  await assert.rejects(getAccessToken(key, async () => json(200, {})), /no access token/);
  assert.equal(await getAccessToken(key, async () => json(200, { access_token: "t" })), "t");
});

test("check mode only reads the status", async () => {
  const { fetchImpl, calls } = fakeStore({
    "GET fetchStatus": [
      json(200, {
        publishedItemRevisionStatus: { state: "PUBLISHED", distributionChannels: [{ crxVersion: "1.2.2" }] },
      }),
    ],
  });
  const result = await publish(baseOptions(fetchImpl, { checkOnly: true }));
  assert.deepEqual(result, { checked: true, published: "1.2.2" });
  assert.deepEqual(calls.map((c) => c.key), ["GET fetchStatus"]);
});

test("uploads the zip bytes, then submits for review", async () => {
  const { fetchImpl, calls } = fakeStore({
    "GET fetchStatus": [json(200, {})],
    "POST upload": [json(200, { uploadState: "SUCCEEDED", crxVersion: "1.2.3" })],
    "POST publish": [json(200, { state: "PENDING_REVIEW" })],
  });
  const result = await publish(baseOptions(fetchImpl));
  assert.deepEqual(result, { checked: false, state: "PENDING_REVIEW", version: "1.2.3" });
  assert.deepEqual(calls.map((c) => c.key), ["GET fetchStatus", "POST upload", "POST publish"]);
  const upload = calls[1];
  assert.equal(upload.url, "https://chromewebstore.googleapis.com/upload/v2/publishers/pub/items/ext:upload");
  assert.deepEqual(Array.from(upload.options.body), [1, 2, 3]);
  assert.equal(upload.options.headers.Authorization, "Bearer tok");
  assert.equal(calls[2].url, "https://chromewebstore.googleapis.com/v2/publishers/pub/items/ext:publish");
});

test("waits for an asynchronous upload before submitting", async () => {
  const { fetchImpl, calls } = fakeStore({
    "GET fetchStatus": [
      json(200, {}),
      json(200, { lastAsyncUploadState: "IN_PROGRESS" }),
      json(200, { lastAsyncUploadState: "SUCCEEDED" }),
    ],
    "POST upload": [json(200, { uploadState: "IN_PROGRESS" })],
    "POST publish": [json(200, { state: "PENDING_REVIEW" })],
  });
  const result = await publish(baseOptions(fetchImpl));
  assert.equal(result.state, "PENDING_REVIEW");
  assert.equal(calls.filter((c) => c.key === "GET fetchStatus").length, 3);
});

test("never submits when the upload fails, stalls or carries another version", async () => {
  const scenarios = [
    [{ "POST upload": [json(200, { uploadState: "FAILED" })] }, /did not accept the package \(upload state: FAILED\)/],
    [{ "POST upload": [json(200, {})] }, /upload state: missing/],
    [{ "POST upload": [json(400, { error: { message: "version not increased" } })] }, /HTTP 400: version not increased/],
    [{ "POST upload": [json(500, "<html>oops</html>")] }, /HTTP 500: <html>oops/],
    [{ "POST upload": [json(200, { uploadState: "SUCCEEDED", crxVersion: "1.2.2" })] }, /read version 1\.2\.2 from the package, expected 1\.2\.3/],
    [
      {
        "GET fetchStatus": [json(200, {}), json(200, { lastAsyncUploadState: "IN_PROGRESS" })],
        "POST upload": [json(200, { uploadState: "IN_PROGRESS" })],
      },
      /still being processed/,
    ],
    [
      {
        "GET fetchStatus": [json(200, {}), json(200, { lastAsyncUploadState: "NOT_FOUND" })],
        "POST upload": [json(200, { uploadState: "IN_PROGRESS" })],
      },
      /upload state: NOT_FOUND/,
    ],
  ];
  for (const [responses, expected] of scenarios) {
    const { fetchImpl, calls } = fakeStore({ "GET fetchStatus": [json(200, {})], ...responses });
    await assert.rejects(publish(baseOptions(fetchImpl, { pollAttempts: 3 })), expected);
    assert.equal(calls.some((c) => c.key === "POST publish"), false);
  }
});

test("fails when credentials are refused or the store rejects the submission", async () => {
  const denied = fakeStore({ "GET fetchStatus": [json(403, { error: { message: "permission denied" } })] });
  await assert.rejects(publish(baseOptions(denied.fetchImpl)), /Reading the item status failed with HTTP 403: permission denied/);
  assert.equal(denied.calls.length, 1);

  const rejected = fakeStore({
    "GET fetchStatus": [json(200, {})],
    "POST upload": [json(200, { uploadState: "SUCCEEDED", crxVersion: "1.2.3" })],
    "POST publish": [json(200, { state: "REJECTED" })],
  });
  await assert.rejects(publish(baseOptions(rejected.fetchImpl)), /state REJECTED/);
});
