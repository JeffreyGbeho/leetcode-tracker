// Checks that a pull request title (and, as a warning, its commits) follows
// Conventional Commits, because release-please reads those messages on `main`
// to decide the next version. No dependencies: runs on the runner's Node.
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const TYPES = [
  "feat",
  "fix",
  "perf",
  "refactor",
  "docs",
  "test",
  "ci",
  "build",
  "chore",
  "style",
  "revert",
];

const HEADER = /^([A-Za-z]+)(\(([^()]*)\))?(!)?:( ?)(.*)$/;

/**
 * Parse a Conventional Commits header.
 * @param {string} header - PR title or first line of a commit message
 * @returns {{ok: true, type: string, scope: string, breaking: boolean, subject: string} | {ok: false, reason: string}}
 */
export function parseHeader(header) {
  const text = String(header ?? "");
  if (text !== text.trim()) {
    return { ok: false, reason: "it starts or ends with whitespace" };
  }
  const match = HEADER.exec(text);
  if (!match) {
    return {
      ok: false,
      reason: 'it does not start with "<type>: " (for example "fix: ...")',
    };
  }
  const [, type, scopeGroup, scope, bang, space, subject] = match;
  if (!TYPES.includes(type)) {
    const hint = TYPES.includes(type.toLowerCase())
      ? `the type must be lowercase ("${type.toLowerCase()}")`
      : `"${type}" is not an accepted type`;
    return { ok: false, reason: hint };
  }
  if (scopeGroup !== undefined && !scope.trim()) {
    return { ok: false, reason: "the scope between parentheses is empty" };
  }
  if (space !== " ") {
    return { ok: false, reason: "a space is missing after the colon" };
  }
  if (!subject.trim()) {
    return { ok: false, reason: "the description after the colon is empty" };
  }
  return {
    ok: true,
    type,
    scope: scope ?? "",
    breaking: bang === "!",
    subject,
  };
}

/**
 * Version bump a header causes once it is on `main`.
 * @returns {"major"|"minor"|"patch"|"none"}
 */
export function bumpFor(parsed) {
  if (!parsed.ok) return "none";
  if (parsed.breaking) return "major";
  if (parsed.type === "feat") return "minor";
  if (parsed.type === "fix") return "patch";
  return "none";
}

/** Merge commits are skipped: release-please ignores them too. */
export function isMergeSubject(subject) {
  return /^Merge (pull request|branch|remote-tracking branch|tag) /.test(subject);
}

/**
 * @param {string} title - Pull request title
 * @param {string[]} commitSubjects - First line of each commit of the PR
 */
export function check(title, commitSubjects = []) {
  const parsed = parseHeader(title);
  const badCommits = commitSubjects
    .filter((subject) => subject && !isMergeSubject(subject))
    .filter((subject) => !parseHeader(subject).ok);
  return { title, parsed, bump: bumpFor(parsed), badCommits };
}

const BUMP_TEXT = {
  major: "a **major** release (breaking change)",
  minor: "a **minor** release",
  patch: "a **patch** release",
  none: "**no release on its own** (it ships with the next `feat` or `fix`)",
};

export function renderSummary(result) {
  const lines = ["## Pull request title", ""];
  if (result.parsed.ok) {
    lines.push(`\`${result.title}\` is valid.`, "");
    lines.push(`Squash-merged under this title, the change leads to ${BUMP_TEXT[result.bump]}.`);
  } else {
    lines.push(`\`${result.title}\` is not valid: ${result.parsed.reason}.`, "");
    lines.push(
      "Expected `<type>(<optional scope>): <description>`, for example `fix: handle empty slug`.",
      "",
      `Accepted types: ${TYPES.map((t) => `\`${t}\``).join(", ")}. Add \`!\` before the colon for a breaking change.`
    );
  }
  if (result.badCommits.length > 0) {
    lines.push(
      "",
      "### Commits that do not follow the convention",
      "",
      ...result.badCommits.map((subject) => `- \`${subject}\``),
      "",
      "This is only a warning. **Squash and merge** this pull request so the title above is what lands on `main`. With a merge commit or a rebase, these commits are ignored when the next version is computed."
    );
  }
  return lines.join("\n") + "\n";
}

// Workflow commands end at a newline and treat "%" as an escape character.
function escapeCommand(text) {
  return String(text).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function main() {
  const title = process.env.PR_TITLE;
  if (title === undefined) {
    console.error("PR_TITLE is not set");
    return 2;
  }
  let commits = [];
  if (process.env.COMMITS_FILE) {
    commits = readFileSync(process.env.COMMITS_FILE, "utf8").split("\n").filter(Boolean);
  }
  const result = check(title, commits);
  const summary = renderSummary(result);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  console.log(summary);
  for (const subject of result.badCommits) {
    console.log(
      `::warning title=Commit message::${escapeCommand(
        `"${subject}" does not follow Conventional Commits; squash-merge this pull request.`
      )}`
    );
  }
  if (!result.parsed.ok) {
    console.log(
      `::error title=Pull request title::${escapeCommand(
        `"${title}" is not a valid title: ${result.parsed.reason}. Expected "<type>: <description>", e.g. "fix: handle empty slug".`
      )}`
    );
    return 1;
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(main());
}
