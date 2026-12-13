export const MANAGED_START = "<!-- LEETCODE-TRACKER:START -->";
export const MANAGED_END = "<!-- LEETCODE-TRACKER:END -->";
const REVISIONS_PREFIX = "<!-- LEETCODE-TRACKER:REVISIONS ";
const REVISIONS_SUFFIX = " -->";

let sourceEventSeq = 0;

/**
 * Create an immutable source-event identity and monotonic revision at the
 * moment an accepted submission or sync event is originated.
 *
 * @returns {{ _eventId: string, _rev: number }}
 */
export function createSourceEventMeta(explicitRev = null) {
  sourceEventSeq += 1;
  const rev =
    typeof explicitRev === "number" && Number.isFinite(explicitRev) && explicitRev > 0
      ? explicitRev
      : Date.now() * 1000 + (sourceEventSeq % 1000);
  const rand = Math.random().toString(36).slice(2, 10);
  return {
    _eventId: `${rev}-${sourceEventSeq}-${rand}`,
    _rev: rev,
  };
}

/**
 * Encode a UTF-8 string to Base64 (MV3 service-worker and Node.js safe).
 *
 * @param {string} str - UTF-8 input string
 * @returns {string} Base64-encoded string
 */
export function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(String(str ?? ""));
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Decode a GitHub Base64 string (which may contain newlines) into UTF-8 text.
 *
 * @param {string} base64 - Base64-encoded string
 * @returns {string} Decoded UTF-8 string
 */
export function base64ToUtf8(base64) {
  const cleaned = String(base64 ?? "").replace(/\s+/g, "");
  if (!cleaned) {
    return "";
  }
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Normalize and deduplicate official LeetCode topic tags.
 *
 * @param {Array} tags - Raw topicTags array from LeetCode GraphQL or parsed README
 * @returns {Array<{name: string, slug: string}>} Deduplicated topic tags
 */
export function normalizeTopicTags(tags) {
  if (!Array.isArray(tags)) {
    return [];
  }

  const seen = new Set();
  const normalized = [];

  for (const tag of tags) {
    if (!tag) continue;

    let name = "";
    let slug = "";

    if (typeof tag === "string") {
      name = tag.trim();
      slug = name.toLowerCase().replace(/\s+/g, "-");
    } else if (typeof tag === "object") {
      name = typeof tag.name === "string" ? tag.name.trim() : "";
      slug = typeof tag.slug === "string" ? tag.slug.trim().toLowerCase() : "";
      if (!name && slug) {
        name = slug
          .split("-")
          .filter(Boolean)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(" ");
      }
      if (!slug && name) {
        slug = name.toLowerCase().replace(/\s+/g, "-");
      }
    }

    if (!name) continue;
    if (name.toLowerCase() === "uncategorized") continue;

    const dedupeKey = slug || name.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    normalized.push({ name, slug });
  }

  return normalized;
}

/**
 * Normalize a configured GitHub subfolder path.
 *
 * @param {string} subfolder - Configured subfolder
 * @returns {string} Trimmed subfolder without leading/trailing slashes
 */
export function normalizeSubfolder(subfolder) {
  if (typeof subfolder !== "string") {
    return "";
  }
  return subfolder
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/+/g, "/");
}

function encodePathSegment(segment) {
  return encodeURIComponent(segment)
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
}

/**
 * Build a GitHub-safe relative folder path from the repository root README.
 *
 * @param {string} folderName - Problem folder name (e.g., "1-TwoSum")
 * @param {string} [subfolder=""] - Optional configured repository subfolder
 * @returns {string} Relative path like "./1-TwoSum/" or "./dsa/1-TwoSum/"
 */
export function buildRelativeFolderPath(folderName, subfolder = "") {
  const cleanSub = normalizeSubfolder(subfolder);
  const cleanFolder = normalizeSubfolder(folderName);

  const segments = [
    ...(cleanSub ? cleanSub.split("/") : []),
    ...(cleanFolder ? cleanFolder.split("/") : []),
  ]
    .filter(Boolean)
    .map(encodePathSegment);

  if (segments.length === 0) {
    return "./";
  }

  return `./${segments.join("/")}/`;
}

/**
 * Escape Markdown-sensitive characters in link label text.
 *
 * @param {string} text - Raw text
 * @returns {string} Escaped Markdown text
 */
export function escapeMarkdownText(text) {
  return String(text ?? "").replace(/([\\\[\]*_`<>])/g, "\\$1");
}

/**
 * Unescape Markdown-escaped characters from a parsed link label.
 *
 * @param {string} text - Escaped Markdown text
 * @returns {string} Unescaped text
 */
export function unescapeMarkdownText(text) {
  return String(text ?? "").replace(/\\([\\\[\]*_`<>])/g, "$1");
}

/**
 * Normalize difficulty string to Title Case ("Easy", "Medium", "Hard", "Unknown").
 *
 * @param {string} difficulty - Raw difficulty string
 * @returns {string} Normalized difficulty or empty string
 */
export function normalizeDifficulty(difficulty) {
  if (typeof difficulty !== "string") return "";
  const trimmed = difficulty.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (lower === "easy" || lower === "medium" || lower === "hard" || lower === "unknown") {
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }
  return trimmed;
}

export function kebabToPascalCase(slug) {
  return String(slug ?? "")
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
}

/**
 * Build the canonical problem folder name used across live and bulk syncs.
 *
 * @param {string|number} questionFrontendId - LeetCode frontend ID
 * @param {string} titleSlug - LeetCode problem titleSlug
 * @param {string} [fallbackSlug=""] - Fallback slug when metadata is incomplete
 * @returns {string} Canonical folder name (e.g., "167-TwoSumIiInputArrayIsSorted")
 */
export function buildProblemFolderSlug(
  questionFrontendId,
  titleSlug,
  fallbackSlug = ""
) {
  const id =
    questionFrontendId !== undefined && questionFrontendId !== null
      ? String(questionFrontendId).trim()
      : "";
  const slug = typeof titleSlug === "string" ? titleSlug.trim().toLowerCase() : "";

  if (id && slug) {
    const pascal = kebabToPascalCase(slug);
    if (pascal) {
      return `${id}-${pascal}`;
    }
  }

  return typeof fallbackSlug === "string" ? fallbackSlug.trim() : "";
}

/**
 * Format a LeetCode problem name using the legacy DOM naming rules
 * (e.g. "167. Two Sum II - Input Array Is Sorted" -> "167-TwoSumII-InputArrayIsSorted").
 *
 * @param {string} problemName - Raw problem name or "ID. Title"
 * @returns {string} Legacy formatted folder slug
 */
export function formatLegacyProblemFolderName(problemName) {
  if (!problemName) {
    return "";
  }

  let formatted = problemName.toString().trim();
  formatted = formatted.replace(/\./g, "-").replace(/\s+/g, "");
  formatted = formatted.replace(/^[\/\-_]+|[\/\-_]+$/g, "");
  formatted = formatted.replace(/\//g, "-");
  return formatted;
}

function stableShortHash(input) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Derive a deterministic folder name fallback when problem.slug is unavailable.
 * Avoids timestamp-based drift across instances while preventing collisions.
 *
 * @param {object} problem - Problem metadata object
 * @returns {string} Deterministic folder name
 * @throws {Error} When no reliable problem identity or content exists
 */
export function deriveDeterministicFallbackSlug(problem) {
  if (!problem || typeof problem !== "object") {
    throw new Error("Problem metadata is missing a valid identifier");
  }

  const id =
    problem.questionFrontendId !== undefined && problem.questionFrontendId !== null
      ? String(problem.questionFrontendId).trim()
      : problem.questionId !== undefined && problem.questionId !== null
        ? String(problem.questionId).trim()
        : "";
  const titleSlug =
    typeof problem.titleSlug === "string" ? problem.titleSlug.trim().toLowerCase() : "";
  const title =
    (typeof problem.problemTitle === "string" && problem.problemTitle.trim()) ||
    (typeof problem.title === "string" && problem.title.trim()) ||
    "";

  if (id && titleSlug) {
    return buildProblemFolderSlug(id, titleSlug);
  }
  if (titleSlug) {
    return kebabToPascalCase(titleSlug);
  }
  if (id && title) {
    const formattedTitle = formatLegacyProblemFolderName(title);
    return formattedTitle ? `${id}-${formattedTitle}` : `problem-${id}`;
  }
  if (title) {
    const formattedTitle = formatLegacyProblemFolderName(title);
    if (formattedTitle) {
      return formattedTitle;
    }
  }
  if (id) {
    return `problem-${id}`;
  }

  const fingerprintSource = [
    typeof problem.problemUrl === "string" ? problem.problemUrl.trim() : "",
    typeof problem.description === "string" ? problem.description.trim() : "",
    typeof problem.code === "string" ? problem.code.trim() : "",
  ]
    .filter(Boolean)
    .join("|");

  if (!fingerprintSource) {
    throw new Error("Problem metadata is missing a valid identifier");
  }

  return `problem-${stableShortHash(fingerprintSource)}`;
}

function normalizeRelativePath(path) {
  if (typeof path !== "string" || !path.trim()) {
    return "";
  }
  let normalized = path.trim().replace(/\\/g, "/");
  if (!normalized.startsWith("./")) {
    normalized = `./${normalized.replace(/^\/+/, "")}`;
  }
  if (!normalized.endsWith("/")) {
    normalized = `${normalized}/`;
  }
  return normalized;
}

/**
 * Normalize raw problem/submission metadata into a canonical index entry.
 *
 * @param {object} raw - Raw problem metadata from live submission, bulk sync, or README parser
 * @returns {object|null} Normalized index entry, or null if insufficient identity
 */
export function normalizeProblemEntry(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const titleSlug =
    typeof raw.titleSlug === "string" ? raw.titleSlug.trim().toLowerCase() : "";
  const questionFrontendId =
    raw.questionFrontendId !== undefined && raw.questionFrontendId !== null
      ? String(raw.questionFrontendId).trim()
      : raw.questionId !== undefined && raw.questionId !== null
        ? String(raw.questionId).trim()
        : "";

  const folderName =
    (typeof raw.folderName === "string" && raw.folderName.trim()) ||
    (typeof raw.slug === "string" && raw.slug.trim()) ||
    (questionFrontendId && titleSlug
      ? `${questionFrontendId}-${kebabToPascalCase(titleSlug)}`
      : "");

  const relativePath =
    normalizeRelativePath(raw.relativePath) ||
    (folderName ? buildRelativeFolderPath(folderName, raw.subfolder || "") : "");

  const title =
    (typeof raw.problemTitle === "string" && raw.problemTitle.trim()) ||
    (typeof raw.title === "string" && raw.title.trim()) ||
    (titleSlug
      ? titleSlug
          .split("-")
          .filter(Boolean)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(" ")
      : folderName);

  const key =
    titleSlug ||
    (questionFrontendId ? `id:${questionFrontendId}` : relativePath);

  if (!key) {
    return null;
  }

  return {
    key,
    titleSlug,
    questionFrontendId,
    title,
    difficulty: normalizeDifficulty(raw.difficulty),
    topicTags: normalizeTopicTags(raw.topicTags),
    relativePath,
    ...(typeof raw._rev === "number" && Number.isFinite(raw._rev) && raw._rev > 0
      ? { _rev: raw._rev }
      : {}),
    ...(typeof raw._eventId === "string" && raw._eventId.trim()
      ? { _eventId: raw._eventId.trim() }
      : {}),
  };
}

function parseTrailingDifficulty(rest) {
  if (!rest) {
    return { valid: true, difficulty: "" };
  }
  const diffMatch = rest.match(/^(?:—|--|-)\s*(.+)$/);
  if (!diffMatch) {
    return { valid: false, difficulty: "" };
  }
  const difficulty = diffMatch[1].trim();
  if (!difficulty || difficulty.includes("](") || difficulty.includes("/")) {
    return { valid: false, difficulty: "" };
  }
  return { valid: true, difficulty };
}

function isEscapedAt(str, index) {
  let backslashes = 0;
  for (let j = index - 1; j >= 0 && str[j] === "\\"; j--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function parseMarkdownListItem(trimmed) {
  if (!trimmed.startsWith("- [")) {
    return null;
  }

  // Find the unescaped `](` separating link text from destination.
  let labelEnd = -1;
  for (let i = 3; i < trimmed.length - 1; i++) {
    if (trimmed[i] === "\\") {
      i++;
      continue;
    }
    if (trimmed[i] === "]" && trimmed[i + 1] === "(") {
      labelEnd = i;
      break;
    }
  }

  if (labelEnd === -1) {
    return null;
  }

  const label = trimmed.slice(3, labelEnd).trim();
  if (!label) {
    return null;
  }

  const destStart = labelEnd + 2;

  // 1. Try balanced parentheses first.
  let depth = 1;
  let balancedEnd = -1;
  for (let i = destStart; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        balancedEnd = i;
        break;
      }
    }
  }

  if (balancedEnd !== -1) {
    const destination = trimmed.slice(destStart, balancedEnd).trim();
    const rest = trimmed.slice(balancedEnd + 1).trim();
    const parsedDiff = parseTrailingDifficulty(rest);
    if (destination && parsedDiff.valid) {
      return { label, destination, difficulty: parsedDiff.difficulty };
    }
  }

  // 2. Fallback for older unbalanced-parenthesis destinations (e.g. "./repo)/1-TwoSum/").
  for (let i = trimmed.length - 1; i >= destStart; i--) {
    if (trimmed[i] !== ")" || isEscapedAt(trimmed, i)) {
      continue;
    }
    const destination = trimmed.slice(destStart, i).trim();
    const rest = trimmed.slice(i + 1).trim();
    const parsedDiff = parseTrailingDifficulty(rest);
    if (destination && parsedDiff.valid) {
      return { label, destination, difficulty: parsedDiff.difficulty };
    }
  }

  return null;
}

/**
 * Parse existing index entries from the managed section of a root README.md.
 *
 * @param {string} readmeContent - Full README.md content
 * @returns {Array<object>} Parsed normalized entries
 */
export function parseManagedIndex(readmeContent) {
  if (typeof readmeContent !== "string" || !readmeContent) {
    return [];
  }

  const startIdx = readmeContent.indexOf(MANAGED_START);
  const endIdx = readmeContent.indexOf(MANAGED_END);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return [];
  }

  const section = readmeContent.slice(
    startIdx + MANAGED_START.length,
    endIdx
  );
  const lines = section.split(/\r?\n/);

  let revisionMap = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith(REVISIONS_PREFIX) && trimmed.endsWith(REVISIONS_SUFFIX)) {
      const jsonText = trimmed
        .slice(REVISIONS_PREFIX.length, trimmed.length - REVISIONS_SUFFIX.length)
        .trim();
      try {
        const parsed = JSON.parse(jsonText);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          revisionMap = parsed;
        }
      } catch (_) {
        // Ignore malformed revision metadata and continue parsing entries
      }
      break;
    }
  }

  const entriesByPath = new Map();
  let currentTopic = "";

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("<!--")) continue;
    const headingMatch = trimmed.match(/^###\s+(.+)$/);
    if (headingMatch) {
      currentTopic = headingMatch[1].trim();
      continue;
    }

    if (!currentTopic) continue;

    // Match: - [1. Two Sum](./1-TwoSum/) — Easy (including destinations with parentheses)
    const parsedItem = parseMarkdownListItem(trimmed);
    if (!parsedItem) continue;

    const rawLabel = unescapeMarkdownText(parsedItem.label);
    const relativePath = normalizeRelativePath(parsedItem.destination);
    const difficulty = normalizeDifficulty(parsedItem.difficulty);

    const idTitleMatch = rawLabel.match(/^(\d+)\.\s*(.+)$/);
    const questionFrontendId = idTitleMatch ? idTitleMatch[1] : "";
    const title = idTitleMatch ? idTitleMatch[2].trim() : rawLabel;

    const existing = entriesByPath.get(relativePath) || {
      titleSlug: "",
      questionFrontendId,
      title,
      difficulty,
      topicTags: [],
      relativePath,
    };

    if (questionFrontendId && !existing.questionFrontendId) {
      existing.questionFrontendId = questionFrontendId;
    }
    if (title && !existing.title) {
      existing.title = title;
    }
    if (difficulty && !existing.difficulty) {
      existing.difficulty = difficulty;
    }

    if (currentTopic.toLowerCase() !== "uncategorized") {
      existing.topicTags.push({ name: currentTopic });
    }

    entriesByPath.set(relativePath, existing);
  }

  return Array.from(entriesByPath.values())
    .map((entry) => {
      const normalized = normalizeProblemEntry(entry);
      if (!normalized) return null;
      const revRecord =
        (normalized.questionFrontendId
          ? revisionMap[`id:${normalized.questionFrontendId}`]
          : undefined) ??
        revisionMap[normalized.relativePath] ??
        revisionMap[normalized.key];
      if (typeof revRecord === "number" && Number.isFinite(revRecord) && revRecord > 0) {
        return { ...normalized, _rev: revRecord };
      }
      if (revRecord && typeof revRecord === "object") {
        const r = Number(revRecord.r);
        const e = typeof revRecord.e === "string" ? revRecord.e.trim() : "";
        if (Number.isFinite(r) && r > 0) {
          return {
            ...normalized,
            _rev: r,
            ...(e ? { _eventId: e } : {}),
          };
        }
      }
      return normalized;
    })
    .filter(Boolean);
}

function normalizeTitleForMatch(title) {
  if (typeof title !== "string") {
    return "";
  }
  return title.trim().toLowerCase().replace(/\s+/g, " ");
}

export function entriesMatch(a, b) {
  if (!a || !b) {
    return false;
  }

  const idA = a.questionFrontendId ? String(a.questionFrontendId).trim() : "";
  const idB = b.questionFrontendId ? String(b.questionFrontendId).trim() : "";

  // 1. Authoritative frontend ID match when both entries have IDs.
  if (idA && idB) {
    return idA === idB;
  }

  const slugA = a.titleSlug ? String(a.titleSlug).trim().toLowerCase() : "";
  const slugB = b.titleSlug ? String(b.titleSlug).trim().toLowerCase() : "";

  // 2. Compare non-empty titleSlug when at least one ID is unavailable.
  if (slugA && slugB) {
    return slugA === slugB;
  }

  // 3. Migration fallback when stable identifiers are missing on at least one side.
  const titleA = normalizeTitleForMatch(a.title || a.problemTitle);
  const titleB = normalizeTitleForMatch(b.title || b.problemTitle);
  if (titleA && titleB && titleA === titleB) {
    return true;
  }

  // 4. Final fallback to normalized relativePath.
  const pathA = a.relativePath ? normalizeRelativePath(a.relativePath) : "";
  const pathB = b.relativePath ? normalizeRelativePath(b.relativePath) : "";
  if (pathA && pathB) {
    return pathA === pathB;
  }

  return Boolean(a.key && b.key && a.key === b.key);
}

function findMatchingIndex(list, candidate) {
  return list.findIndex((existing) => entriesMatch(existing, candidate));
}

/**
 * Merge incoming problem entries into existing entries without duplication.
 *
 * @param {Array<object>} existingEntries - Entries parsed from existing README
 * @param {Array<object>} incomingEntries - Newly synchronized problem entries
 * @returns {Array<object>} Merged and deduplicated entries
 */
export function mergeIndexEntries(existingEntries = [], incomingEntries = []) {
  const merged = [];

  for (const raw of existingEntries) {
    const entry = normalizeProblemEntry(raw);
    if (!entry) continue;
    const idx = findMatchingIndex(merged, entry);
    if (idx === -1) {
      merged.push(entry);
    } else {
      merged[idx] = combineEntries(merged[idx], entry);
    }
  }

  for (const raw of incomingEntries) {
    const entry = normalizeProblemEntry(raw);
    if (!entry) continue;
    const idx = findMatchingIndex(merged, entry);
    if (idx === -1) {
      merged.push(entry);
    } else {
      merged[idx] = combineEntries(merged[idx], entry);
    }
  }

  return merged;
}

function combineEntries(existing, incoming) {
  const revExisting =
    typeof existing._rev === "number" && Number.isFinite(existing._rev)
      ? existing._rev
      : 0;
  const revIncoming =
    typeof incoming._rev === "number" && Number.isFinite(incoming._rev)
      ? incoming._rev
      : 0;

  let existingIsNewer = false;
  if (revExisting > 0 && revIncoming === 0) {
    // Versioned entries always outrank unversioned/legacy entries.
    existingIsNewer = true;
  } else if (revExisting > 0 && revIncoming > 0) {
    if (revIncoming < revExisting) {
      existingIsNewer = true;
    } else if (revIncoming === revExisting) {
      const idExisting = existing._eventId || "";
      const idIncoming = incoming._eventId || "";
      if (idExisting && idIncoming && idExisting !== idIncoming) {
        // Explicit deterministic tie-breaker when two distinct events share equal revision.
        existingIsNewer = idExisting > idIncoming;
      }
    }
  }

  const primary = existingIsNewer ? existing : incoming;
  const secondary = primary === incoming ? existing : incoming;

  const titleSlug = primary.titleSlug || secondary.titleSlug;
  const questionFrontendId =
    primary.questionFrontendId || secondary.questionFrontendId;
  const relativePath = primary.relativePath || secondary.relativePath;
  const title = primary.title || secondary.title;
  const difficulty = primary.difficulty || secondary.difficulty;
  const topicTags =
    primary.topicTags.length > 0 ? primary.topicTags : secondary.topicTags;
  const key =
    titleSlug ||
    (questionFrontendId ? `id:${questionFrontendId}` : relativePath);

  const effectiveRev = Math.max(revExisting, revIncoming);
  const eventId = primary._eventId || secondary._eventId;

  return {
    key,
    titleSlug,
    questionFrontendId,
    title,
    difficulty,
    topicTags,
    relativePath,
    ...(effectiveRev > 0 ? { _rev: effectiveRev } : {}),
    ...(eventId ? { _eventId: eventId } : {}),
  };
}

function compareEntries(a, b) {
  const numA = /^\d+$/.test(a.questionFrontendId)
    ? Number(a.questionFrontendId)
    : Number.POSITIVE_INFINITY;
  const numB = /^\d+$/.test(b.questionFrontendId)
    ? Number(b.questionFrontendId)
    : Number.POSITIVE_INFINITY;

  if (numA !== numB) {
    return numA - numB;
  }

  if (a.questionFrontendId !== b.questionFrontendId) {
    return a.questionFrontendId.localeCompare(b.questionFrontendId, "en", {
      numeric: true,
    });
  }

  return a.title.localeCompare(b.title, "en", { sensitivity: "base" });
}

/**
 * Render the deterministic managed Markdown section for the root README.
 *
 * @param {Array<object>} entries - Normalized or raw index entries
 * @returns {string} Managed Markdown section bounded by START/END markers
 */
export function renderManagedSection(entries) {
  const deduplicated = mergeIndexEntries([], entries);
  const topicMap = new Map();

  for (const entry of deduplicated) {
    const tags =
      entry.topicTags.length > 0
        ? entry.topicTags
        : [{ name: "Uncategorized", slug: "uncategorized" }];

    for (const tag of tags) {
      if (!topicMap.has(tag.name)) {
        topicMap.set(tag.name, new Map());
      }
      topicMap.get(tag.name).set(entry.key, entry);
    }
  }

  const sortedTopics = Array.from(topicMap.keys()).sort((a, b) =>
    a.localeCompare(b, "en", { sensitivity: "base" })
  );

  const lines = [
    MANAGED_START,
    "## LeetCode Solutions Index",
    "",
    "_This section is automatically generated by LeetCode Tracker. Do not edit between these markers._",
  ];

  for (const topic of sortedTopics) {
    lines.push("", `### ${topic}`);
    const topicEntries = Array.from(topicMap.get(topic).values()).sort(
      compareEntries
    );

    for (const entry of topicEntries) {
      const display = entry.questionFrontendId
        ? `${entry.questionFrontendId}. ${entry.title}`
        : entry.title;
      const escapedLabel = escapeMarkdownText(display);
      const difficultySuffix = entry.difficulty ? ` — ${entry.difficulty}` : "";
      lines.push(`- [${escapedLabel}](${entry.relativePath})${difficultySuffix}`);
    }
  }

  const revisions = {};
  for (const entry of deduplicated) {
    if (typeof entry._rev === "number" && Number.isFinite(entry._rev) && entry._rev > 0) {
      const revKey = entry.questionFrontendId
        ? `id:${entry.questionFrontendId}`
        : entry.relativePath || entry.key;
      revisions[revKey] = entry._eventId
        ? { r: entry._rev, e: entry._eventId }
        : entry._rev;
    }
  }
  const revisionKeys = Object.keys(revisions).sort((a, b) => a.localeCompare(b));
  if (revisionKeys.length > 0) {
    const sortedRevisions = {};
    for (const k of revisionKeys) {
      sortedRevisions[k] = revisions[k];
    }
    lines.push("", `${REVISIONS_PREFIX}${JSON.stringify(sortedRevisions)}${REVISIONS_SUFFIX}`);
  }

  lines.push("", MANAGED_END);
  return lines.join("\n");
}

function countOccurrences(str, substr) {
  if (!substr) return 0;
  return str.split(substr).length - 1;
}

/**
 * Merge the generated index section into an existing root README.md safely.
 *
 * @param {string|null|undefined} existingReadme - Existing README.md content, or null/empty if missing
 * @param {Array<object>} entries - Entries to render in the managed section
 * @returns {string} Updated README.md content
 * @throws {Error} If managed markers are malformed, incomplete, or duplicated
 */
export function mergeReadmeContent(existingReadme, entries) {
  const managedSection = renderManagedSection(entries);

  if (existingReadme === null || existingReadme === undefined || existingReadme === "") {
    return `${managedSection}\n`;
  }

  const startCount = countOccurrences(existingReadme, MANAGED_START);
  const endCount = countOccurrences(existingReadme, MANAGED_END);

  if (startCount === 0 && endCount === 0) {
    const separator = existingReadme.endsWith("\n\n")
      ? ""
      : existingReadme.endsWith("\n")
        ? "\n"
        : "\n\n";
    return `${existingReadme}${separator}${managedSection}\n`;
  }

  if (startCount !== 1 || endCount !== 1) {
    throw new Error(
      "Malformed LeetCode Tracker README markers: mismatched or duplicate markers"
    );
  }

  const startIdx = existingReadme.indexOf(MANAGED_START);
  const endIdx = existingReadme.indexOf(MANAGED_END);

  if (endIdx < startIdx) {
    throw new Error(
      "Malformed LeetCode Tracker README markers: END marker appears before START marker"
    );
  }

  const before = existingReadme.slice(0, startIdx);
  const after = existingReadme.slice(endIdx + MANAGED_END.length);

  return `${before}${managedSection}${after}`;
}
