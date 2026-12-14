// Uploads a package to the Chrome Web Store (API v2) and submits it for review.
//
//   node .github/scripts/publish-chrome-web-store.mjs --check
//   node .github/scripts/publish-chrome-web-store.mjs --zip dist/extension.zip --expect-version 1.2.3
//
// Environment:
//   CWS_SERVICE_ACCOUNT_JSON  JSON key of the Google Cloud service account
//   CWS_PUBLISHER_ID          Publisher ID (Developer Dashboard > Publisher > Settings)
//   CWS_EXTENSION_ID          32-character extension ID
//
// `--check` only reads the item status: it proves the credentials work and
// changes nothing in the store.
import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const API = "https://chromewebstore.googleapis.com";
const SCOPE = "https://www.googleapis.com/auth/chromewebstore";
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";

const base64url = (input) => Buffer.from(input).toString("base64url");

/** Signed JWT a service account exchanges for an access token. */
export function buildServiceAccountJwt(key, nowSeconds = Math.floor(Date.now() / 1000)) {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: key.client_email,
      scope: SCOPE,
      aud: key.token_uri || DEFAULT_TOKEN_URI,
      iat: nowSeconds,
      exp: nowSeconds + 600,
    })
  );
  const signature = createSign("RSA-SHA256")
    .update(`${header}.${claims}`)
    .sign(key.private_key)
    .toString("base64url");
  return `${header}.${claims}.${signature}`;
}

export function parseServiceAccount(json) {
  let key;
  try {
    key = JSON.parse(json);
  } catch (_) {
    throw new Error("CWS_SERVICE_ACCOUNT_JSON is not valid JSON");
  }
  if (!key?.client_email || !key?.private_key) {
    throw new Error("CWS_SERVICE_ACCOUNT_JSON has no client_email or private_key: use the service account JSON key file");
  }
  return key;
}

/** What to do after an upload response or an upload status poll. */
export function uploadOutcome(state) {
  if (state === "SUCCEEDED") return "done";
  if (state === "IN_PROGRESS" || state === "UPLOAD_IN_PROGRESS") return "wait";
  return "failed";
}

/** States the store can return for a submission that will not go live. */
export function isRejectedState(state) {
  return state === "REJECTED" || state === "CANCELLED";
}

async function request(fetchImpl, url, options, what) {
  const response = await fetchImpl(url, options);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch (_) {
    // Keep the raw text for the error message below.
  }
  if (!response.ok) {
    const detail = body?.error?.message || text || "(empty response)";
    throw new Error(`${what} failed with HTTP ${response.status}: ${detail}`);
  }
  return body ?? {};
}

export async function getAccessToken(key, fetchImpl = fetch) {
  const body = await request(
    fetchImpl,
    key.token_uri || DEFAULT_TOKEN_URI,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: buildServiceAccountJwt(key),
      }),
    },
    "Getting a Google access token"
  );
  if (!body.access_token) {
    throw new Error("Google returned no access token for the service account");
  }
  return body.access_token;
}

/**
 * @param {object} options
 * @param {string} options.token - Google access token
 * @param {string} options.publisherId
 * @param {string} options.extensionId
 * @param {Uint8Array} [options.zip] - Package bytes; omit with `checkOnly`
 * @param {string} [options.expectVersion]
 * @param {boolean} [options.checkOnly]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @param {(line: string) => void} [options.log]
 */
export async function publish({
  token,
  publisherId,
  extensionId,
  zip,
  expectVersion,
  checkOnly = false,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = console.log,
  pollAttempts = 24,
  pollDelayMs = 5000,
}) {
  const item = `publishers/${encodeURIComponent(publisherId)}/items/${encodeURIComponent(extensionId)}`;
  const auth = { Authorization: `Bearer ${token}` };
  const fetchStatus = () =>
    request(fetchImpl, `${API}/v2/${item}:fetchStatus`, { method: "GET", headers: auth }, "Reading the item status");

  const before = await fetchStatus();
  const published = before.publishedItemRevisionStatus?.distributionChannels?.[0]?.crxVersion;
  const submitted = before.submittedItemRevisionStatus;
  log(`Published version: ${published || "none"}`);
  if (submitted?.state) {
    const version = submitted.distributionChannels?.[0]?.crxVersion;
    log(`Submission in progress: ${submitted.state}${version ? ` (version ${version})` : ""}`);
  }
  if (before.takenDown) log("Warning: the store reports this item as taken down.");
  if (before.warned) log("Warning: the store reports a policy warning on this item.");
  if (checkOnly) {
    return { checked: true, published: published || null };
  }

  const upload = await request(
    fetchImpl,
    `${API}/upload/v2/${item}:upload`,
    { method: "POST", headers: auth, body: zip },
    "Uploading the package"
  );
  let state = upload.uploadState;
  let uploadedVersion = upload.crxVersion;
  for (let attempt = 0; uploadOutcome(state) === "wait"; attempt++) {
    if (attempt >= pollAttempts) {
      throw new Error("The upload is still being processed by the store; check the Developer Dashboard, then run the workflow again for this tag");
    }
    await sleep(pollDelayMs);
    state = (await fetchStatus()).lastAsyncUploadState;
  }
  if (uploadOutcome(state) !== "done") {
    throw new Error(`The store did not accept the package (upload state: ${state ?? "missing"})`);
  }
  if (expectVersion && uploadedVersion && uploadedVersion !== expectVersion) {
    throw new Error(`The store read version ${uploadedVersion} from the package, expected ${expectVersion}`);
  }
  log(`Uploaded version ${uploadedVersion || expectVersion || "(unknown)"}`);

  const result = await request(
    fetchImpl,
    `${API}/v2/${item}:publish`,
    { method: "POST", headers: auth },
    "Submitting the package"
  );
  for (const warning of result.warningInfo?.warnings ?? []) {
    log(`Store warning: ${warning.reason || ""} ${warning.description || ""}`.trim());
  }
  if (isRejectedState(result.state)) {
    throw new Error(`The store answered with state ${result.state}`);
  }
  log(`Submitted. Store state: ${result.state || "(not reported)"}`);
  return { checked: false, state: result.state || null, version: uploadedVersion || null };
}

function parseArgs(argv) {
  const args = { checkOnly: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--check") args.checkOnly = true;
    else if (argv[i] === "--zip") args.zip = argv[++i];
    else if (argv[i] === "--expect-version") args.expectVersion = argv[++i];
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (!args.checkOnly && !args.zip) throw new Error("--zip <file.zip> or --check is required");
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const missing = ["CWS_SERVICE_ACCOUNT_JSON", "CWS_PUBLISHER_ID", "CWS_EXTENSION_ID"].filter(
    (name) => !process.env[name]
  );
  if (missing.length > 0) {
    throw new Error(`Missing secret(s): ${missing.join(", ")}. See CONTRIBUTING.md, "Release setup".`);
  }
  const key = parseServiceAccount(process.env.CWS_SERVICE_ACCOUNT_JSON);
  const token = await getAccessToken(key);
  await publish({
    token,
    publisherId: process.env.CWS_PUBLISHER_ID.trim(),
    extensionId: process.env.CWS_EXTENSION_ID.trim(),
    zip: args.checkOnly ? undefined : readFileSync(args.zip),
    expectVersion: args.expectVersion,
    checkOnly: args.checkOnly,
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(`::error title=Chrome Web Store::${String(error.message).replace(/%/g, "%25").replace(/\r?\n/g, "%0A")}`);
    process.exit(1);
  });
}
