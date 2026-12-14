// Builds the extension package that is uploaded to the Chrome Web Store.
//
//   node .github/scripts/build-extension.mjs --out dist/extension.zip [--expect-version 1.2.3]
//
// 1. Exports the committed files (`git archive`), without the paths marked
//    `export-ignore` in .gitattributes.
// 2. Writes environment.js, which is git-ignored, from OAUTH_CLIENT_ID and
//    OAUTH_CLIENT_SECRET.
// 3. Verifies that every file the extension refers to is in the package.
// 4. Zips the result.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

/** Content of environment.js for a published build. */
export function renderEnvironment({ clientId, clientSecret }) {
  const env = {
    URL: "https://github.com/login/oauth/authorize",
    ACCESS_TOKEN_URL: "https://github.com/login/oauth/access_token",
    REDIRECT_URL: "https://github.com/",
    REPOSITORY_URL: "https://api.github.com/repos/",
    USER_INFO_URL: "https://api.github.com/user",
    CLIENT_SECRET: clientSecret,
    CLIENT_ID: clientId,
    SCOPES: ["repo"],
    HEADER: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
  };
  return `export const ENV = ${JSON.stringify(env, null, 2)};\n`;
}

function listFiles(dir, base = dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      files.push(...listFiles(full, base));
    } else {
      files.push(relative(base, full).split(sep).join("/"));
    }
  }
  return files;
}

const isLocalReference = (ref) =>
  Boolean(ref) && !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref);

/** Relative module specifiers of static and dynamic imports in a JS source. */
export function relativeImports(source) {
  const found = new Set();
  const patterns = [
    /\bfrom\s*["'](\.{1,2}\/[^"']+)["']/g,
    /\bimport\s*["'](\.{1,2}\/[^"']+)["']/g,
    /\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      found.add(match[1]);
    }
  }
  return [...found];
}

/**
 * Check that a build directory is a loadable extension.
 * @param {string} dir - Directory holding the unpacked extension
 * @param {{expectVersion?: string}} [options]
 * @returns {{version: string, errors: string[]}}
 */
export function verifyBuild(dir, { expectVersion } = {}) {
  const errors = [];
  const has = (path) => existsSync(join(dir, path)) && statSync(join(dir, path)).isFile();

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  } catch (error) {
    return { version: "", errors: [`manifest.json is missing or invalid: ${error.message}`] };
  }

  const version = String(manifest.version ?? "");
  // Chrome accepts one to four dot-separated integers, each from 0 to 65535.
  const parts = version.split(".");
  const validVersion =
    parts.length >= 1 &&
    parts.length <= 4 &&
    parts.every((part) => /^(0|[1-9]\d*)$/.test(part) && Number(part) <= 65535);
  if (!validVersion) {
    errors.push(`manifest.json: version "${version}" is not a valid Chrome extension version`);
  }
  if (expectVersion !== undefined && version !== expectVersion) {
    errors.push(`manifest.json: version is "${version}" but the release is "${expectVersion}"`);
  }

  const referenced = [];
  const add = (path, origin) => {
    if (typeof path === "string" && path) referenced.push([path.replace(/^\//, ""), origin]);
  };
  add(manifest.background?.service_worker, "manifest background.service_worker");
  add(manifest.action?.default_popup, "manifest action.default_popup");
  for (const [size, icon] of Object.entries(manifest.icons ?? {})) {
    add(icon, `manifest icons.${size}`);
  }
  for (const [size, icon] of Object.entries(manifest.action?.default_icon ?? {})) {
    add(icon, `manifest action.default_icon.${size}`);
  }
  for (const script of manifest.content_scripts ?? []) {
    for (const file of [...(script.js ?? []), ...(script.css ?? [])]) {
      add(file, "manifest content_scripts");
    }
  }
  for (const entry of manifest.web_accessible_resources ?? []) {
    for (const resource of entry.resources ?? []) {
      if (!resource.includes("*")) add(resource, "manifest web_accessible_resources");
    }
  }
  for (const [path, origin] of referenced) {
    if (!has(path)) errors.push(`${origin}: "${path}" is not in the package`);
  }

  const files = listFiles(dir);
  for (const file of files.filter((f) => f.endsWith(".js") || f.endsWith(".mjs"))) {
    const source = readFileSync(join(dir, file), "utf8");
    for (const specifier of relativeImports(source)) {
      const target = posix.normalize(posix.join(posix.dirname(file), specifier));
      if (target.startsWith("../") || !has(target)) {
        errors.push(`${file}: import "${specifier}" is not in the package`);
      }
    }
  }
  for (const file of files.filter((f) => f.endsWith(".html"))) {
    const source = readFileSync(join(dir, file), "utf8");
    for (const match of source.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) {
      const ref = match[1].split(/[?#]/)[0];
      if (!isLocalReference(ref)) continue;
      const target = ref.startsWith("/")
        ? ref.slice(1)
        : posix.normalize(posix.join(posix.dirname(file), ref));
      if (target.startsWith("../") || !has(target)) {
        errors.push(`${file}: "${match[1]}" is not in the package`);
      }
    }
  }

  return { version, errors };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") args.out = argv[++i];
    else if (argv[i] === "--expect-version") args.expectVersion = argv[++i];
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (!args.out) throw new Error("--out <file.zip> is required");
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = resolve(args.out);
  const buildDir = resolve(dirname(out), "unpacked");

  const clientId = process.env.OAUTH_CLIENT_ID;
  const clientSecret = process.env.OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      "OAUTH_CLIENT_ID and OAUTH_CLIENT_SECRET must be set: environment.js is generated from them"
    );
  }

  rmSync(buildDir, { recursive: true, force: true });
  rmSync(out, { force: true });
  mkdirSync(buildDir, { recursive: true });

  const tar = execFileSync("git", ["archive", "--format=tar", "HEAD"], {
    maxBuffer: 512 * 1024 * 1024,
  });
  execFileSync("tar", ["-x", "-C", buildDir], { input: tar });
  writeFileSync(join(buildDir, "environment.js"), renderEnvironment({ clientId, clientSecret }));

  const { version, errors } = verifyBuild(buildDir, { expectVersion: args.expectVersion });
  if (errors.length > 0) {
    throw new Error(`The package is not valid:\n- ${errors.join("\n- ")}`);
  }

  execFileSync("zip", ["-q", "-r", "-X", out, "."], { cwd: buildDir });
  const count = listFiles(buildDir).length;
  const sizeKb = Math.round(statSync(out).size / 1024);
  console.log(`Built ${relative(process.cwd(), out)}: version ${version}, ${count} files, ${sizeKb} kB`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (error) {
    console.error(`::error title=Extension build::${String(error.message).replace(/%/g, "%25").replace(/\n/g, "%0A")}`);
    process.exit(1);
  }
}
