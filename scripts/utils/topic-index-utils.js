export const MANAGED_START = "<!-- LEETCODE-TRACKER:START -->";
export const MANAGED_END = "<!-- LEETCODE-TRACKER:END -->";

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
    .map((segment) => encodeURIComponent(segment));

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
  };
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

  // Scan balanced parentheses for the link destination.
  let depth = 1;
  let destEnd = -1;
  for (let i = labelEnd + 2; i < trimmed.length; i++) {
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
        destEnd = i;
        break;
      }
    }
  }

  if (destEnd === -1) {
    return null;
  }

  const label = trimmed.slice(3, labelEnd).trim();
  const destination = trimmed.slice(labelEnd + 2, destEnd).trim();
  if (!label || !destination) {
    return null;
  }

  const rest = trimmed.slice(destEnd + 1).trim();
  let difficulty = "";
  if (rest) {
    const diffMatch = rest.match(/^(?:—|--|-)\s*(.+)$/);
    if (!diffMatch) {
      return null;
    }
    difficulty = diffMatch[1].trim();
  }

  return { label, destination, difficulty };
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

  const entriesByPath = new Map();
  let currentTopic = "";

  for (const line of lines) {
    const trimmed = line.trim();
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
    .map((entry) => normalizeProblemEntry(entry))
    .filter(Boolean);
}

function findMatchingIndex(list, candidate) {
  return list.findIndex((existing) => {
    if (candidate.titleSlug && existing.titleSlug) {
      return candidate.titleSlug === existing.titleSlug;
    }
    if (candidate.questionFrontendId && existing.questionFrontendId) {
      return candidate.questionFrontendId === existing.questionFrontendId;
    }
    if (candidate.relativePath && existing.relativePath) {
      return candidate.relativePath === existing.relativePath;
    }
    return candidate.key === existing.key;
  });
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
  const titleSlug = incoming.titleSlug || existing.titleSlug;
  const questionFrontendId =
    incoming.questionFrontendId || existing.questionFrontendId;
  const relativePath = incoming.relativePath || existing.relativePath;
  const title = incoming.title || existing.title;
  const difficulty = incoming.difficulty || existing.difficulty;
  const topicTags =
    incoming.topicTags.length > 0 ? incoming.topicTags : existing.topicTags;
  const key =
    titleSlug ||
    (questionFrontendId ? `id:${questionFrontendId}` : relativePath);

  return {
    key,
    titleSlug,
    questionFrontendId,
    title,
    difficulty,
    topicTags,
    relativePath,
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
