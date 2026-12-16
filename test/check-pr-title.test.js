import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseHeader,
  bumpFor,
  check,
  isMergeSubject,
  renderHelp,
  renderSummary,
  TYPES,
} from "../.github/scripts/check-pr-title.mjs";

test("accepts conventional titles and reports the version bump", () => {
  const cases = [
    ["fix: repair GitHub OAuth authorization flow", "patch"],
    ["feat: maintain a topic-wise index in the root README", "minor"],
    ["feat(popup): show sync progress", "minor"],
    ["feat!: drop Manifest V2 support", "major"],
    ["refactor(sync)!: change folder layout", "major"],
    ["docs: remove Chrome Web Store users badge", "none"],
    ["chore(main): release 1.10.3", "none"],
    ["ci: add release workflow", "none"],
  ];
  for (const [title, bump] of cases) {
    const parsed = parseHeader(title);
    assert.equal(parsed.ok, true, title);
    assert.equal(bumpFor(parsed), bump, title);
  }
});

test("rejects titles release-please would ignore or misread", () => {
  const invalid = [
    "",
    "Update README",
    "fixed README parser drops parenthesized links",
    "Fix: uppercase type",
    "FEAT: shouting",
    "feature: unknown type",
    "fix:missing space",
    "fix: ",
    "fix:",
    "fix(): empty scope",
    "fix (scope): space before scope",
    " fix: leading space",
    "fix: trailing space ",
    "Merge pull request #33 from someone/branch",
  ];
  for (const title of invalid) {
    const parsed = parseHeader(title);
    assert.equal(parsed.ok, false, JSON.stringify(title));
    assert.ok(parsed.reason.length > 0);
    assert.equal(bumpFor(parsed), "none");
  }
});

test("explains an uppercase type differently from an unknown one", () => {
  assert.match(parseHeader("Fix: something").reason, /lowercase/);
  assert.match(parseHeader("feature: something").reason, /not an accepted type/);
});

test("check flags non-conventional commits but skips merge commits", () => {
  const result = check("fix: handle empty slug", [
    "fix: handle empty slug",
    "address review comments",
    "Merge branch 'main' into fix/empty-slug",
    "Merge pull request #12 from someone/patch",
    "",
  ]);
  assert.equal(result.parsed.ok, true);
  assert.equal(result.bump, "patch");
  assert.deepEqual(result.badCommits, ["address review comments"]);
  assert.equal(isMergeSubject("Merge tag 'v1.0.0' into main"), true);
  assert.equal(isMergeSubject("Merge the two parsers"), false);
});

test("summary names the bump, the error and the squash advice", () => {
  assert.match(renderSummary(check("feat: add index")), /minor/);
  const invalid = renderSummary(check("Add index"));
  assert.match(invalid, /is not valid/);
  assert.match(invalid, /\| `feat` \| .* \| minor release/);
  const withCommits = renderSummary(check("fix: a", ["wip"]));
  assert.match(withCommits, /Squash and merge/);
  assert.match(withCommits, /`wip`/);
});

test("log help gives the reason, the format, every type and how to fix", () => {
  const help = renderHelp(check("Fix: uppercase type"));
  assert.match(help, /rejected: "Fix: uppercase type"/);
  assert.match(help, /Reason: the type must be lowercase \("fix"\)\./);
  assert.match(help, /<type>\(<optional scope>\): <description>/);
  assert.match(help, /Why this check exists/);
  assert.match(help, /Edit the pull request title/);
  for (const type of TYPES) {
    assert.match(help, new RegExp(`^  ${type} +\\S`, "m"), type);
  }
  assert.match(help, /^  fix +bug fix for users +patch release/m);
});
