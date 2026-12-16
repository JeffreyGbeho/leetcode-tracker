// Checks that a pull request title follows Conventional Commits.
// release-please computes the next version from these messages.
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const TYPE_HELP = [
  ["feat", "new behavior for users", "minor release (1.2.3 -> 1.3.0)"],
  ["fix", "bug fix for users", "patch release (1.2.3 -> 1.2.4)"],
  ["perf", "faster, same behavior", "no release on its own"],
  ["refactor", "code change, same behavior", "no release on its own"],
  ["docs", "documentation only", "no release on its own"],
  ["test", "tests only", "no release on its own"],
  ["ci", "workflows and CI scripts", "no release on its own"],
  ["build", "packaging and dependencies", "no release on its own"],
  ["chore", "maintenance", "no release on its own"],
  ["style", "formatting only", "no release on its own"],
  ["revert", "revert of an earlier change", "no release on its own"],
];

export const TYPES = TYPE_HELP.map(([type]) => type);

const HEADER = /^([A-Za-z]+)(\(([^()]*)\))?(!)?:( ?)(.*)$/;

/**
 * Parses a pull request title or the first line of a commit message.
 * @param {string} header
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

/** @returns {"major"|"minor"|"patch"|"none"} The version bump a parsed header causes. */
export function bumpFor(parsed) {
  if (!parsed.ok) return "none";
  if (parsed.breaking) return "major";
  if (parsed.type === "feat") return "minor";
  if (parsed.type === "fix") return "patch";
  return "none";
}

/** Merge commits are not written by the author, so they are not checked. */
export function isMergeSubject(subject) {
  return /^Merge (pull request|branch|remote-tracking branch|tag) /.test(subject);
}

/**
 * @param {string} title
 * @param {string[]} commitSubjects - First line of each commit of the pull request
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

/** Plain-text explanation printed in the job log when the title is rejected. */
export function renderHelp(result) {
  const width = Math.max(...TYPE_HELP.map(([type]) => type.length));
  const what = Math.max(...TYPE_HELP.map(([, description]) => description.length));
  return [
    `Pull request title rejected: "${result.title}"`,
    `Reason: ${result.parsed.reason}.`,
    "",
    "Why this check exists:",
    "  The title becomes the commit message on main when the pull request is",
    "  squash-merged. The next version of the extension is computed from that",
    "  message, so it has to follow a fixed format.",
    "",
    "Expected format:",
    "  <type>(<optional scope>): <description>",
    "",
    "Examples:",
    "  fix: handle problems without a slug",
    "  feat(popup): show sync progress",
    "  feat!: change the folder layout        (\"!\" = breaking change, major release)",
    "",
    "Accepted types:",
    ...TYPE_HELP.map(
      ([type, description, effect]) =>
        `  ${type.padEnd(width)}  ${description.padEnd(what)}  ${effect}`
    ),
    "",
    "How to fix:",
    "  Edit the pull request title on GitHub. This check runs again by itself;",
    "  no new commit is needed. More details in CONTRIBUTING.md.",
  ].join("\n");
}

export function renderSummary(result) {
  const lines = ["## Pull request title", ""];
  if (result.parsed.ok) {
    lines.push(`\`${result.title}\` is valid.`, "");
    lines.push(`Squash-merged under this title, the change leads to ${BUMP_TEXT[result.bump]}.`);
  } else {
    lines.push(
      `\`${result.title}\` is not valid: ${result.parsed.reason}.`,
      "",
      "The title becomes the commit message on `main` when the pull request is squash-merged, and the next version is computed from it.",
      "",
      "Expected `<type>(<optional scope>): <description>`, for example `fix: handle problems without a slug`. Add `!` before the colon for a breaking change (major release).",
      "",
      "| Type | Use it for | Effect |",
      "|---|---|---|",
      ...TYPE_HELP.map(([type, description, effect]) => `| \`${type}\` | ${description} | ${effect} |`),
      "",
      "Edit the title on GitHub; the check runs again by itself."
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
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, renderSummary(result));
  }
  for (const subject of result.badCommits) {
    console.log(
      `::warning title=Commit message::${escapeCommand(
        `"${subject}" does not follow Conventional Commits; squash-merge this pull request.`
      )}`
    );
  }
  if (!result.parsed.ok) {
    console.log(renderHelp(result));
    console.log(
      `::error title=Pull request title::${escapeCommand(
        `"${title}" is not a valid title: ${result.parsed.reason}. Expected "<type>: <description>", e.g. "fix: handle problems without a slug". The job log lists the accepted types.`
      )}`
    );
    return 1;
  }
  console.log(`"${title}" is valid: ${BUMP_TEXT[result.bump].replace(/[*`]/g, "")}.`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(main());
}
