import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  relativeImports,
  renderEnvironment,
  verifyBuild,
} from "../.github/scripts/build-extension.mjs";

function makeBuild(files) {
  const dir = mkdtempSync(join(tmpdir(), "ext-build-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

const manifest = (overrides = {}) =>
  JSON.stringify({
    manifest_version: 3,
    version: "1.2.3",
    action: { default_popup: "popup.html" },
    icons: { 16: "assets/icon.png" },
    background: { service_worker: "background.js" },
    content_scripts: [{ js: ["scripts/loader.js"] }],
    web_accessible_resources: [{ resources: ["scripts/leetcode.js", "scripts/utils/*"] }],
    ...overrides,
  });

const validFiles = () => ({
  "manifest.json": manifest(),
  "background.js": 'import { ENV } from "./environment.js";\nimport A from "./scripts/a.js";',
  "environment.js": "export const ENV = {};",
  "popup.html": '<link href="css/popup.css"><script src="popup.js"></script><a href="https://example.com">x</a>',
  "popup.js": "",
  "css/popup.css": "",
  "assets/icon.png": "",
  "scripts/loader.js": 'import(chrome.runtime.getURL("scripts/leetcode.js"));',
  "scripts/leetcode.js": 'const m = await import("./a.js");',
  "scripts/a.js": 'export { b } from "../scripts/utils/b.js";',
  "scripts/utils/b.js": "export const b = 1;",
});

test("a complete package passes and reports its version", () => {
  const dir = makeBuild(validFiles());
  try {
    assert.deepEqual(verifyBuild(dir, { expectVersion: "1.2.3" }), {
      version: "1.2.3",
      errors: [],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing environment.js or other referenced file is reported", () => {
  const cases = [
    ["environment.js", /background\.js: import "\.\/environment\.js"/],
    ["scripts/utils/b.js", /scripts\/a\.js: import/],
    ["scripts/a.js", /import "\.\/a\.js"/],
    ["background.js", /background\.service_worker/],
    ["popup.html", /action\.default_popup/],
    ["popup.js", /popup\.html: "popup\.js"/],
    ["css/popup.css", /popup\.html: "css\/popup\.css"/],
    ["assets/icon.png", /icons\.16/],
    ["scripts/loader.js", /content_scripts/],
    ["scripts/leetcode.js", /web_accessible_resources/],
  ];
  for (const [missing, expected] of cases) {
    const files = validFiles();
    delete files[missing];
    const dir = makeBuild(files);
    try {
      const { errors } = verifyBuild(dir);
      assert.ok(
        errors.some((e) => expected.test(e)),
        `${missing}: ${JSON.stringify(errors)}`
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("version must be valid for Chrome and match the release", () => {
  for (const version of ["1.2.3-beta", "v1.2.3", "1.2.3.4.5", "1.02.3", "1.70000.0", ""]) {
    const dir = makeBuild({ ...validFiles(), "manifest.json": manifest({ version }) });
    try {
      assert.ok(
        verifyBuild(dir).errors.some((e) => /not a valid Chrome extension version/.test(e)),
        version
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const dir = makeBuild(validFiles());
  try {
    assert.match(verifyBuild(dir, { expectVersion: "1.2.4" }).errors[0], /but the release is "1\.2\.4"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unreadable manifest is a single clear error", () => {
  const dir = makeBuild({ "manifest.json": "{ not json" });
  try {
    const { errors } = verifyBuild(dir);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /manifest\.json is missing or invalid/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("relativeImports finds static, side-effect and dynamic imports only", () => {
  const source = `
    import A from "./a.js";
    import { b } from '../b.js';
    import "./side-effect.js";
    export * from "./c.js";
    const d = await import("./d.js");
    import fs from "node:fs";
    import(chrome.runtime.getURL("scripts/x.js"));
  `;
  assert.deepEqual(relativeImports(source).sort(), [
    "../b.js",
    "./a.js",
    "./c.js",
    "./d.js",
    "./side-effect.js",
  ]);
});

test("generated environment.js is importable and carries the credentials", async () => {
  const dir = makeBuild({
    "environment.mjs": renderEnvironment({ clientId: 'id"x', clientSecret: "s\\e`c${r}et" }),
  });
  try {
    const { ENV } = await import(join(dir, "environment.mjs"));
    assert.equal(ENV.CLIENT_ID, 'id"x');
    assert.equal(ENV.CLIENT_SECRET, "s\\e`c${r}et");
    assert.equal(ENV.URL, "https://github.com/login/oauth/authorize");
    assert.deepEqual(ENV.SCOPES, ["repo"]);
    assert.match(readFileSync(join(dir, "environment.mjs"), "utf8"), /^export const ENV = \{/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
