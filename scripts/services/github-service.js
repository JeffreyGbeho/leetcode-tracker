import ConfigurationService from "./configuration-service.js";
import {
  utf8ToBase64,
  base64ToUtf8,
  buildProblemFolderSlug,
  createSourceEventMeta,
  deriveDeterministicFallbackSlug,
  entriesMatch,
  normalizeSubfolder,
  normalizeProblemEntry,
  parseManagedIndex,
  mergeIndexEntries,
  mergeReadmeContent,
} from "../utils/topic-index-utils.js";

const PENDING_INDEX_STORAGE_KEY = "leetcode_tracker_pending_index_entries";
const PENDING_EVENT_KEY_PREFIX = "leetcode_tracker_pending_evt_";
let readmeWriteQueue = Promise.resolve();
let lastAllocatedRevision = 0;
let lastFallbackRevision = 0;
let fallbackEventSeq = 0;

/**
 * Return current time in integer microseconds using high-resolution performance
 * timing when available, falling back to millisecond-granular Date.now().
 *
 * @param {number} [nowMs] - Optional timestamp in milliseconds (for testing)
 * @returns {number} Integer microsecond timestamp within Number.MAX_SAFE_INTEGER
 */
export function currentRevisionMicros(nowMs = undefined) {
  if (typeof nowMs === "number" && Number.isFinite(nowMs)) {
    return Math.floor(nowMs * 1000);
  }
  if (
    typeof performance !== "undefined" &&
    typeof performance.timeOrigin === "number" &&
    Number.isFinite(performance.timeOrigin) &&
    typeof performance.now === "function"
  ) {
    return Math.floor((performance.timeOrigin + performance.now()) * 1000);
  }
  return Date.now() * 1000;
}

/**
 * Allocate a strictly monotonic revision within the current runtime context.
 * In the background service worker, this acts as the single authoritative
 * revision allocator across extension tabs.
 *
 * @param {number} [nowMs] - Optional timestamp in milliseconds
 * @returns {number} Monotonic revision number
 */
export function allocateMonotonicRevision(nowMs = undefined) {
  lastAllocatedRevision = Math.max(
    currentRevisionMicros(nowMs),
    lastAllocatedRevision + 1
  );
  return lastAllocatedRevision;
}

/**
 * Allocate a strictly monotonic high-resolution fallback revision when the
 * background revision allocator is unreachable.
 *
 * @param {number} [nowMs] - Optional timestamp in milliseconds
 * @returns {number} Monotonic fallback revision number
 */
export function allocateFallbackRevision(nowMs = undefined) {
  lastFallbackRevision = Math.max(
    currentRevisionMicros(nowMs),
    lastFallbackRevision + 1
  );
  return lastFallbackRevision;
}

function createPendingRecordId() {
  fallbackEventSeq += 1;
  return `${Date.now()}-${fallbackEventSeq}-${Math.random().toString(36).slice(2, 10)}`;
}

function legacyItemSignature(item) {
  if (!item || typeof item !== "object") {
    return "";
  }
  return JSON.stringify(item);
}

/**
 * Service for managing GitHub repository operations for LeetCode problem synchronization.
 * Handles file creation, updates, and repository management with proper authentication.
 */
export default class GithubService {
  /**
   * Initialize GitHub service with independent instance isolation.
   * Each instance gets a unique ID to prevent concurrent operation conflicts.
   */
  constructor() {
    this.configurationService = new ConfigurationService();

    this.submissionInProgress = false;
    this.problem = null;
    this.comment = "";

    // Make each instance independent to prevent race conditions
    this.instanceId = Math.random().toString(36).substr(2, 9);
  }

  /**
   * Initialize the service by loading configuration settings from Chrome storage.
   * Must be called before performing any GitHub operations.
   *
   * @throws {Error} If configuration loading fails
   */
  async init() {
    try {
      this.userConfig = await this.configurationService.getChromeStorageConfig([
        "leetcode_tracker_repo",
        "leetcode_tracker_username",
        "leetcode_tracker_token",
        "leetcode_tracker_subfolder",
      ]);
      this.dataConfig = await this.configurationService.getDataConfig();
      const result = await this.configurationService.getChromeStorageConfig([
        "leetcode_tracker_sync_multiple_submission"
      ]);
      this.syncMultipleSubmissionsSettingEnabled =
        result.leetcode_tracker_sync_multiple_submission || false;
    } catch (error) {
      throw error;
    }
  }

  /**
   * Submit a LeetCode problem solution to GitHub repository.
   * Orchestrates the complete submission workflow with duplicate detection.
   *
   * Algorithm:
   * 1. Initialize configuration and validate settings
   * 2. Check if submission is already in progress (prevent duplicates)
   * 3. Verify file existence in repository
   * 4. Compare content if file exists and handle based on user settings
   * 5. Create new file or update existing one accordingly
   *
   * @param {Object} problem - Problem object containing code, metadata, and language info
   * @param {string} comment - Optional comment to include in the submission
   */
  static async allocateSourceEventMeta({ timeoutMs = 500 } = {}) {
    const isContentContext =
      typeof window !== "undefined" && typeof document !== "undefined";
    if (
      isContentContext &&
      typeof chrome !== "undefined" &&
      typeof chrome.runtime?.sendMessage === "function"
    ) {
      const allocatedRev = await new Promise((resolve) => {
        let settled = false;
        const finish = (rev) => {
          if (settled) return;
          settled = true;
          clearTimeout(timerId);
          resolve(rev);
        };
        const timerId = setTimeout(() => finish(null), timeoutMs);
        try {
          chrome.runtime.sendMessage(
            { type: "allocateSourceRevision" },
            (response) => {
              if (chrome.runtime?.lastError) {
                finish(null);
                return;
              }
              const rev = Number(response?.revision);
              finish(Number.isFinite(rev) && rev > 0 ? rev : null);
            }
          );
        } catch (_) {
          finish(null);
        }
      });
      if (allocatedRev) {
        return createSourceEventMeta(allocatedRev);
      }
      // Offline fallback when background allocator is unreachable: use high-resolution
      // timing without per-context sequence offsets; ties break by _eventId.
      return createSourceEventMeta(allocateFallbackRevision());
    }

    return createSourceEventMeta(allocateMonotonicRevision());
  }

  async submitToGitHub(problem, comment = "", sourceEvent = null) {
    const eventMeta =
      sourceEvent && sourceEvent._rev
        ? sourceEvent
        : await GithubService.allocateSourceEventMeta();
    await this.init();
    this.problem = problem;
    this.comment = comment;

    if (this.submissionInProgress) {
      return {
        solutionSynced: false,
        skipped: true,
        reason: "already_in_progress",
        indexUpdated: false,
      };
    }

    if (!this.configurationService.isConfigValid(this.userConfig)) {
      return {
        solutionSynced: false,
        skipped: true,
        reason: "invalid_config",
        indexUpdated: false,
      };
    }

    this.submissionInProgress = true;

    try {
      this.getSanitizedSlug();
      let fileExists = await this.checkFileExistence();

      if (
        !fileExists &&
        this.problem?.legacySlug &&
        this.problem.legacySlug !== this.problem.slug
      ) {
        const resolvedSlug = await this.resolveExistingFolderSlug();
        if (resolvedSlug === this.problem.legacySlug) {
          fileExists = await this.checkFileExistence();
        }
      }

      let solutionSynced = false;

      if (fileExists && !this.syncMultipleSubmissionsSettingEnabled) {
        const currentContent = this.base64ToUtf8(fileExists.content);
        const newContent = this.getFormattedCode();
        const result = await this.configurationService.getChromeStorageConfig([
          "leetcode_tracker_code_submit",
        ]);
        const skipDuplicates = result.leetcode_tracker_code_submit;
        const contentIsSame = !(await this.contentsDiffer(
          currentContent,
          newContent
        ));

        // Skip update if setting is enabled and content hasn't changed,
        // while still recovering any previously failed pending index entries.
        if (skipDuplicates && contentIsSame) {
          const pending = await this.readPendingIndexEntries();
          if (pending.length > 0) {
            try {
              const indexResult = await this.updateRootReadmeIndex([]);
              return {
                solutionSynced: false,
                skipped: true,
                reason: "duplicate_content",
                indexUpdated: Boolean(indexResult?.updated),
                ...(indexResult?.pendingConflicts
                  ? { pendingConflicts: indexResult.pendingConflicts }
                  : {}),
              };
            } catch (indexError) {
              return {
                solutionSynced: false,
                skipped: true,
                reason: "duplicate_content",
                indexUpdated: false,
                indexError: indexError.message,
              };
            }
          }
          return {
            solutionSynced: false,
            skipped: true,
            reason: "duplicate_content",
            indexUpdated: false,
          };
        }

        await this.updateFile(fileExists);
        solutionSynced = true;
      } else {
        const createResult = await this.createFile();
        solutionSynced = Boolean(createResult && createResult.ok);
      }

      if (!solutionSynced) {
        return { solutionSynced: false, skipped: false, indexUpdated: false };
      }

      const entry = this.buildIndexEntry(this.problem, eventMeta);
      try {
        const indexResult = await this.updateRootReadmeIndex(
          entry ? [entry] : []
        );
        return {
          solutionSynced: true,
          skipped: false,
          indexUpdated: Boolean(indexResult?.updated),
          ...(indexResult?.pendingConflicts
            ? { pendingConflicts: indexResult.pendingConflicts }
            : {}),
        };
      } catch (indexError) {
        return {
          solutionSynced: true,
          skipped: false,
          indexUpdated: false,
          indexError: indexError.message,
        };
      }
    } finally {
      this.submissionInProgress = false;
    }
  }

  /**
   * Update an existing file in the GitHub repository.
   *
   * @param {Object} existingFile - File object from GitHub API containing SHA and metadata
   * @returns {Promise<Response>} GitHub API response object
   * @throws {Error} If the update operation fails
   */
  async updateFile(existingFile) {
    const url = this.buildGitHubUrl(false);
    const currentDate = new Date().toLocaleString();

    const body = {
      message: `File updated at ${currentDate}`,
      content: this.utf8ToBase64(this.getFormattedCode()),
      sha: existingFile.sha, // Required for updates to prevent conflicts
    };

    const response = await this.fetchWithAuth(url, "PUT", body);

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(
        `Failed to update file: ${response.status} - ${
          errorData.message || "Unknown error"
        }`
      );
    }

    return response;
  }

  /**
   * Create a new file in the GitHub repository with optional README generation.
   *
   * Algorithm:
   * 1. Validate problem object exists
   * 2. Build appropriate GitHub URL for the target file
   * 3. Create the main solution file with formatted code
   * 4. Handle file conflicts gracefully (422 status for existing files)
   * 5. Outside of bulk sync, create the README and update difficulty statistics
   *
   * @param {boolean} isSyncing - Whether this is part of a bulk sync operation
   * @returns {Promise<Response>} GitHub API response object
   * @throws {Error} If file creation fails or problem object is invalid
   */
  async createFile(isSyncing = false) {
    if (!this.problem) {
      throw new Error("No problem set for file creation");
    }

    const codeUrl = this.buildGitHubUrl(isSyncing);

    const codeBody = {
      message: `Create ${this.problem.slug}`,
      content: this.utf8ToBase64(this.getFormattedCode()),
    };

    try {
      const result = await this.fetchWithAuth(codeUrl, "PUT", codeBody);

      if (!result.ok) {
        const errorData = await result.json().catch(() => ({}));

        // Handle file already exists scenario gracefully
        if (
          result.status === 422 &&
          errorData.message?.includes("already exists")
        ) {
          return result;
        }

        throw new Error(
          `Failed to create file: ${result.status} - ${
            errorData.message || "Unknown error"
          }`
        );
      }

      // Update statistics and README only in normal mode. During bulk sync the
      // README is handled once per problem folder by SyncService, which shares
      // it across every language of the problem.
      if (result.status === 201 && !isSyncing) {
        await this.ensureReadme(isSyncing);

        try {
          chrome.runtime.sendMessage({
            type: "updateDifficultyStats",
            difficulty: this.problem.difficulty,
          });
        } catch (messageError) {
          // Statistics update failed but don't fail the main operation
        }
      }

      return result;
    } catch (error) {
      throw error;
    }
  }

  /**
   * Create the problem README when it is missing from the repository.
   *
   * Existence is checked independently from the solution file so that folders
   * pushed by earlier versions of the extension - which only uploaded code -
   * get their description backfilled on the next synchronization.
   *
   * A README is never overwritten: the user may have edited it, and a failure
   * here must never break the solution upload.
   *
   * @param {boolean} isSyncing - Whether this is part of a bulk sync operation
   * @returns {Promise<boolean>} True if a README was created
   */
  async ensureReadme(isSyncing = false) {
    if (!this.problem || !this.problem.description?.trim()) {
      return false;
    }

    const readmeUrl = this.buildGitHubUrl(isSyncing, "README.md");

    try {
      const existing = await this.fetchWithAuth(readmeUrl, "GET");

      // Anything other than a confirmed 404 is left untouched.
      if (existing.status !== 404) {
        return false;
      }

      const response = await this.fetchWithAuth(readmeUrl, "PUT", {
        message: `Add README for ${this.problem.slug}`,
        content: this.utf8ToBase64(this.problem.description),
      });

      return response.ok;
    } catch (error) {
      return false;
    }
  }

  /**
   * Compare two content strings to determine if they differ significantly.
   * Normalizes whitespace and line endings for accurate comparison.
   *
   * @param {string} currentContent - Existing file content
   * @param {string} newContent - New content to compare
   * @returns {Promise<boolean>} True if contents differ, false if they're the same
   */
  async contentsDiffer(currentContent, newContent) {
    const normalize = (content) =>
      content.trim().replace(/\r\n/g, "\n").replace(/\s+/g, " ");
    return normalize(currentContent) !== normalize(newContent);
  }

  /**
   * Check if a file already exists in the GitHub repository.
   *
   * @param {boolean} isSyncing - Whether this is part of a bulk sync operation
   * @returns {Promise<Object|null>} File object if exists, null if not found
   * @throws {Error} If problem object is missing or API request fails
   */
  async checkFileExistence(isSyncing = false) {
    if (!this.problem) {
      throw new Error("No problem set for file existence check");
    }

    const url = this.buildGitHubUrl(isSyncing);

    try {
      const response = await this.fetchWithAuth(url, "GET");

      if (response.ok) {
        return await response.json();
      } else if (response.status === 404) {
        // File doesn't exist, which is expected for new files
        return null;
      } else {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(
          `Failed to check file existence: ${response.status} - ${
            errorData.message || "Unknown error"
          }`
        );
      }
    } catch (error) {
      throw error;
    }
  }

  /**
   * Format the problem code with appropriate headers and comments.
   * Generates language-specific comment formats and includes metadata.
   *
   * Algorithm:
   * 1. Validate problem and code availability
   * 2. Get appropriate comment format for the programming language
   * 3. Create header with last updated timestamp
   * 4. Add user comment if provided (handles both single and multi-line)
   * 5. Append the actual solution code
   *
   * @returns {string} Formatted code string with headers and comments
   * @throws {Error} If problem or code is not available
   */
  getFormattedCode() {
    if (!this.problem || !this.problem.code) {
      throw new Error("No problem or code available for formatting");
    }

    const currentDate = new Date().toLocaleString();

    // Get appropriate comment format for the programming language
    const commentFormat = this.getCommentFormat(
      this.problem.language.extension
    );

    // Create header with timestamp
    let header = `${commentFormat.line} Last updated: ${currentDate}\n`;

    // Add user comment if provided
    if (this.comment && this.comment.trim()) {
      // Handle multi-line comments with proper formatting
      if (this.comment.includes("\n")) {
        header += `${commentFormat.start}\n`;

        // Format each line of the comment
        this.comment.split("\n").forEach((line) => {
          header += `${commentFormat.linePrefix}${line}\n`;
        });

        header += `${commentFormat.end}\n\n`;
      } else {
        // Single line comment
        header += `${commentFormat.line} ${this.comment}\n`;
      }
    }

    // Combine header with actual code
    return header + this.problem.code;
  }

  /**
   * Get the appropriate comment format for different programming languages.
   * Supports both single-line and multi-line comment styles.
   *
   * @param {string} extension - File extension (e.g., ".js", ".py", ".java")
   * @returns {Object} Object containing comment format strings for the language
   */
  getCommentFormat(extension) {
    switch (extension) {
      case ".py":
        return {
          line: "#",
          start: "'''",
          end: "'''",
          linePrefix: "",
        };
      case ".rb":
        return {
          line: "#",
          start: "=begin",
          end: "=end",
          linePrefix: "",
        };
      case ".php":
        return {
          line: "//",
          start: "/*",
          end: "*/",
          linePrefix: " * ",
        };
      case ".js":
      case ".ts":
      case ".kt":
      case ".java":
      case ".c":
      case ".cpp":
      case ".cs":
      case ".swift":
      case ".scala":
      case ".dart":
      case ".go":
        return {
          line: "//",
          start: "/*",
          end: "*/",
          linePrefix: " * ",
        };
      case ".rs":
        return {
          line: "//",
          start: "/*",
          end: "*/",
          linePrefix: " * ",
        };
      case ".ex":
        return {
          line: "#",
          start: '@doc """',
          end: '"""',
          linePrefix: "",
        };
      case ".erl":
        return {
          line: "%",
          start: "%% ---",
          end: "%% ---",
          linePrefix: "%% ",
        };
      case ".rkt":
        return {
          line: ";",
          start: "#|",
          end: "|#",
          linePrefix: " ",
        };
      case ".sql":
        return {
          line: "--",
          start: "/*",
          end: "*/",
          linePrefix: " * ",
        };
      default:
        // Default to C-style comments for unknown languages
        return {
          line: "//",
          start: "/*",
          end: "*/",
          linePrefix: " * ",
        };
    }
  }

  /**
   * Convert UTF-8 string to Base64 encoding for GitHub API.
   * Handles Unicode characters properly for international content.
   *
   * @param {string} str - UTF-8 string to encode
   * @returns {string} Base64 encoded string
   */
  utf8ToBase64(str) {
    return utf8ToBase64(str);
  }

  base64ToUtf8(base64) {
    return base64ToUtf8(base64);
  }

  getSanitizedSlug() {
    let sanitizedSlug = this.problem?.slug || "";
    sanitizedSlug = sanitizedSlug.trim().replace(/^\/+|\/+$/g, "");
    sanitizedSlug = sanitizedSlug.replace(/\/+/g, "/");
    if (!sanitizedSlug || sanitizedSlug === "/" || sanitizedSlug === "-") {
      sanitizedSlug = deriveDeterministicFallbackSlug(this.problem);
      if (this.problem) {
        this.problem.slug = sanitizedSlug;
      }
    }
    return sanitizedSlug;
  }

  /**
   * Resolve whether an existing legacy DOM-named folder already exists on GitHub
   * before creating a new canonical folder for the same problem.
   *
   * @returns {Promise<string>} Resolved folder slug to use for uploads and indexing
   */
  async resolveExistingFolderSlug() {
    const canonicalSlug = this.getSanitizedSlug();
    const legacySlug = this.problem?.legacySlug
      ? String(this.problem.legacySlug).trim().replace(/^\/+|\/+$/g, "")
      : "";

    if (!legacySlug || legacySlug === canonicalSlug) {
      return canonicalSlug;
    }

    const canonicalResponse = await this.fetchWithAuth(
      this.buildFolderUrl(canonicalSlug),
      "GET"
    );
    if (canonicalResponse.ok || canonicalResponse.status !== 404) {
      return canonicalSlug;
    }

    const legacyResponse = await this.fetchWithAuth(
      this.buildFolderUrl(legacySlug),
      "GET"
    );
    if (legacyResponse.ok) {
      this.problem.slug = legacySlug;
      return legacySlug;
    }

    return canonicalSlug;
  }

  buildFolderUrl(folderSlug) {
    const cleanSub = normalizeSubfolder(
      this.userConfig?.leetcode_tracker_subfolder || ""
    );
    const subfolder = cleanSub ? `${cleanSub}/` : "";
    const cleanFolder = String(folderSlug || "")
      .trim()
      .replace(/^\/+|\/+$/g, "");
    return `${this.dataConfig.REPOSITORY_URL}${this.userConfig.leetcode_tracker_username}/${this.userConfig.leetcode_tracker_repo}/contents/${subfolder}${cleanFolder}`;
  }

  buildIndexEntry(problem = this.problem, sourceEvent = null) {
    if (!problem) {
      return null;
    }
    return normalizeProblemEntry({
      titleSlug: problem.titleSlug,
      questionFrontendId: problem.questionFrontendId || problem.questionId,
      problemTitle: problem.problemTitle || problem.title,
      difficulty: problem.difficulty,
      topicTags: problem.topicTags,
      folderName: problem.slug || this.getSanitizedSlug(),
      subfolder: this.userConfig?.leetcode_tracker_subfolder || "",
      ...(sourceEvent?._rev ? { _rev: sourceEvent._rev } : {}),
      ...(sourceEvent?._eventId ? { _eventId: sourceEvent._eventId } : {}),
    });
  }

  buildRootReadmeUrl() {
    return `${this.dataConfig.REPOSITORY_URL}${this.userConfig.leetcode_tracker_username}/${this.userConfig.leetcode_tracker_repo}/contents/README.md`;
  }

  isBrowserContentContext() {
    return typeof window !== "undefined" && typeof document !== "undefined";
  }

  async persistPendingEvents(entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
      return { ok: true, count: 0 };
    }
    if (typeof chrome === "undefined" || !chrome.storage?.local) {
      return {
        ok: false,
        count: 0,
        error: "Chrome storage is unavailable for pending index persistence",
      };
    }
    try {
      const records = {};
      for (const raw of entries) {
        const normalized = normalizeProblemEntry(raw);
        if (!normalized) continue;
        // Preserve original source _rev (if any); never invent a newer _rev here.
        const eventId = normalized._eventId || createPendingRecordId();
        records[`${PENDING_EVENT_KEY_PREFIX}${eventId}`] = {
          ...normalized,
          _eventId: eventId,
        };
      }
      const keys = Object.keys(records);
      if (keys.length === 0) {
        return { ok: true, count: 0 };
      }
      await chrome.storage.local.set(records);
      return { ok: true, count: keys.length };
    } catch (error) {
      return {
        ok: false,
        count: 0,
        error: error?.message || "Failed to persist pending index events",
      };
    }
  }

  async delegateIndexUpdateToBackground(entries, { timeoutMs = 15000 } = {}) {
    if (!this.isBrowserContentContext()) {
      return null;
    }

    if (
      typeof chrome === "undefined" ||
      typeof chrome.runtime?.sendMessage !== "function"
    ) {
      const persistRes = await this.persistPendingEvents(entries);
      const err = new Error(
        persistRes.ok
          ? "Background service worker messaging is unavailable for README index update"
          : `Background service worker messaging is unavailable for README index update (pending persistence failed: ${persistRes.error})`
      );
      err.persisted = persistRes.ok;
      throw err;
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const failWithPending = async (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timerId);
        const persistRes = await this.persistPendingEvents(entries);
        const err = new Error(
          persistRes.ok
            ? message
            : `${message} (pending persistence failed: ${persistRes.error})`
        );
        err.persisted = persistRes.ok;
        reject(err);
      };

      const timerId =
        timeoutMs > 0
          ? setTimeout(
              () => failWithPending("Background index update timed out"),
              timeoutMs
            )
          : null;

      try {
        chrome.runtime.sendMessage(
          { type: "updateTopicIndex", entries },
          async (response) => {
            if (settled) return;
            const lastError = chrome.runtime?.lastError;
            if (lastError) {
              await failWithPending(
                lastError.message || "Background index update messaging failed"
              );
              return;
            }
            if (!response?.handled) {
              await failWithPending(
                "Background index update handler did not acknowledge the request"
              );
              return;
            }
            settled = true;
            clearTimeout(timerId);
            if (!response.success) {
              let persisted = response.persisted === true;
              let persistError = response.persistError || "";
              if (!persisted) {
                const fallbackPersist = await this.persistPendingEvents(entries);
                persisted = fallbackPersist.ok;
                if (!fallbackPersist.ok) {
                  persistError = fallbackPersist.error || persistError;
                }
              }
              const baseMsg =
                response.error || "Background index update failed";
              const err = new Error(
                persisted
                  ? baseMsg
                  : `${baseMsg} (pending persistence failed: ${
                      persistError || "storage unavailable"
                    })`
              );
              err.persisted = persisted;
              reject(err);
              return;
            }
            resolve(response.result || { updated: false });
          }
        );
      } catch (error) {
        failWithPending(error?.message || "Background index update failed");
      }
    });
  }

  async readPendingStorageSnapshot() {
    const eventRecords = [];
    const legacyEntries = [];
    const consumedLegacyCounts = new Map();

    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        let allData = null;
        try {
          allData = await chrome.storage.local.get(null);
        } catch (_) {
          allData = await chrome.storage.local.get(PENDING_INDEX_STORAGE_KEY);
        }

        if (allData && typeof allData === "object") {
          for (const key of Object.keys(allData)) {
            if (key.startsWith(PENDING_EVENT_KEY_PREFIX)) {
              const normalized = normalizeProblemEntry(allData[key]);
              if (normalized) {
                eventRecords.push({ key, entry: normalized });
              }
            }
          }

          if (Array.isArray(allData[PENDING_INDEX_STORAGE_KEY])) {
            for (const item of allData[PENDING_INDEX_STORAGE_KEY]) {
              if (!item || typeof item !== "object") continue;
              // Do not trust historical write-time _rev/_eventId from legacy array
              // unless positive provenance is explicitly marked.
              const trusted = item._revProvenance === "source";
              const sanitizedItem = trusted
                ? item
                : (({ _rev, _eventId, ...rest }) => rest)(item);
              const normalized = normalizeProblemEntry(sanitizedItem);
              if (normalized) {
                legacyEntries.push(normalized);
                const sig = legacyItemSignature(item);
                consumedLegacyCounts.set(
                  sig,
                  (consumedLegacyCounts.get(sig) || 0) + 1
                );
              }
            }
          }
        }
      }
    } catch (_) {
      // Ignore storage read errors
    }

    eventRecords.sort((a, b) => {
      const revDiff = (a.entry._rev || 0) - (b.entry._rev || 0);
      if (revDiff !== 0) return revDiff;
      return String(a.entry._eventId || "").localeCompare(
        String(b.entry._eventId || "")
      );
    });

    // Legacy/unversioned entries first (_rev 0), then ascending by source _rev.
    const entries = [
      ...legacyEntries,
      ...eventRecords.map((record) => record.entry),
    ];

    return {
      entries,
      legacyEntries,
      consumedEventRecords: eventRecords,
      consumedLegacyCounts,
    };
  }

  async readPendingIndexEntries() {
    const { entries } = await this.readPendingStorageSnapshot();
    return mergeIndexEntries([], entries);
  }

  async cleanupLegacyArray(consumedLegacyCounts) {
    if (!consumedLegacyCounts || consumedLegacyCounts.size === 0) {
      return;
    }
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        const data = await chrome.storage.local.get(PENDING_INDEX_STORAGE_KEY);
        const latestArray = data?.[PENDING_INDEX_STORAGE_KEY];
        if (!Array.isArray(latestArray)) {
          return;
        }
        const remainingCounts = new Map(consumedLegacyCounts);
        const remaining = [];
        for (const item of latestArray) {
          const sig = legacyItemSignature(item);
          const count = remainingCounts.get(sig) || 0;
          if (count > 0) {
            remainingCounts.set(sig, count - 1);
          } else {
            remaining.push(item);
          }
        }
        if (remaining.length === 0) {
          await chrome.storage.local.remove(PENDING_INDEX_STORAGE_KEY);
        } else {
          await chrome.storage.local.set({
            [PENDING_INDEX_STORAGE_KEY]: remaining,
          });
        }
      }
    } catch (_) {
      // Tolerate storage cleanup failure; legacy entries lack _rev and cannot
      // overwrite published revisions.
    }
  }

  async cleanupAfterPublish({
    consumedEventRecords,
    consumedLegacyCounts,
    mergedEntries,
    versionedIncoming,
  }) {
    const appliedEventIds = new Set();
    for (const entry of mergedEntries || []) {
      if (entry?._eventId) {
        appliedEventIds.add(entry._eventId);
      }
    }

    const classifyEntry = (entry) => {
      const match = (mergedEntries || []).find((e) => entriesMatch(e, entry));
      if (!match) {
        return "unmatched";
      }
      if (entry._eventId && appliedEventIds.has(entry._eventId)) {
        return "applied";
      }
      const matchRev = match._rev || 0;
      const entryRev = entry._rev || 0;
      if (matchRev > entryRev) {
        return "superseded";
      }
      if (
        matchRev > 0 &&
        matchRev === entryRev &&
        match._eventId !== entry._eventId
      ) {
        return "conflict";
      }
      if (entryRev === 0 && matchRev === 0 && !entry._eventId) {
        return "applied";
      }
      return "unmatched";
    };

    const keysToRemove = new Set();
    const countedConflictIds = new Set();
    let pendingConflicts = 0;

    const recordsByKey = new Map();
    for (const r of consumedEventRecords || []) {
      if (r?.key && r?.entry) {
        recordsByKey.set(r.key, r.entry);
      }
    }

    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        let allData = null;
        try {
          allData = await chrome.storage.local.get(null);
        } catch (_) {
          allData = null;
        }

        if (allData && typeof allData === "object") {
          for (const key of Object.keys(allData)) {
            if (!key.startsWith(PENDING_EVENT_KEY_PREFIX)) {
              continue;
            }
            const pending = normalizeProblemEntry(allData[key]);
            if (pending) {
              recordsByKey.set(key, pending);
            }
          }
        }
      }
    } catch (_) {
      // Fall back to consumedEventRecords classification if storage read fails.
    }

    for (const [key, pending] of recordsByKey.entries()) {
      const status = classifyEntry(pending);
      if (status === "applied" || status === "superseded") {
        keysToRemove.add(key);
      } else if (status === "conflict") {
        pendingConflicts += 1;
        if (pending._eventId) {
          countedConflictIds.add(pending._eventId);
        }
      }
    }

    try {
      if (
        typeof chrome !== "undefined" &&
        chrome.storage?.local &&
        keysToRemove.size > 0
      ) {
        await chrome.storage.local.remove(Array.from(keysToRemove));
      }
    } catch (_) {
      // Storage cleanup failure is tolerated: published README revision
      // metadata prevents stale entries from rolling back future updates.
    }

    const unappliedIncoming = [];
    for (const inc of versionedIncoming || []) {
      const status = classifyEntry(inc);
      if (status !== "applied" && status !== "superseded") {
        unappliedIncoming.push(inc);
        if (
          status === "conflict" &&
          (!inc._eventId || !countedConflictIds.has(inc._eventId))
        ) {
          pendingConflicts += 1;
          if (inc._eventId) {
            countedConflictIds.add(inc._eventId);
          }
        }
      }
    }

    await this.cleanupLegacyArray(consumedLegacyCounts);

    return { pendingConflicts, unappliedIncoming };
  }

  isNonRetryableReadmeStatus(status) {
    return status === 401 || status === 403 || status === 429;
  }

  isShaConflictResponse(status, errorData) {
    if (status === 409) {
      return true;
    }
    if (status === 422) {
      const msg = String(errorData?.message || "").toLowerCase();
      return (
        msg.includes("sha") ||
        msg.includes("does not match") ||
        msg.includes("is at ")
      );
    }
    return false;
  }

  /**
   * Update the root README.md topic-wise index in the configured GitHub repository.
   * Serialized to prevent concurrent writes, with bounded SHA-conflict retries
   * and pending-entry persistence on failure.
   *
   * @param {Array<Object>} incomingEntries - Newly synced problem entries
   * @param {Object} [options] - Optional settings
   * @param {number} [options.maxRetries=3] - Max retries on SHA conflict
   * @returns {Promise<Object>} Result metadata
   */
  async updateRootReadmeIndex(incomingEntries = [], { maxRetries = 3 } = {}) {
    let subfolder = this.userConfig?.leetcode_tracker_subfolder || "";
    const prepareVersioned = (list, sub) =>
      list
        .map((entry) => {
          const normalized =
            entry && entry.relativePath
              ? normalizeProblemEntry(entry)
              : normalizeProblemEntry({ ...entry, subfolder: sub });
          if (!normalized) return null;
          if (normalized._rev && normalized._eventId) return normalized;
          const meta = createSourceEventMeta(
            normalized._rev || allocateMonotonicRevision()
          );
          return {
            ...normalized,
            _rev: normalized._rev || meta._rev,
            _eventId: normalized._eventId || meta._eventId,
          };
        })
        .filter(Boolean);

    try {
      if (!this.userConfig || !this.dataConfig) {
        await this.init();
        subfolder = this.userConfig?.leetcode_tracker_subfolder || "";
      }
    } catch (initError) {
      const rawNormalized = prepareVersioned(incomingEntries, subfolder);
      const persistRes = await this.persistPendingEvents(rawNormalized);
      initError.persisted = persistRes.ok;
      if (!persistRes.ok) {
        initError.persistError = persistRes.error;
        initError.message = `${initError.message} (pending persistence failed: ${persistRes.error})`;
      }
      throw initError;
    }

    const versionedIncoming = prepareVersioned(incomingEntries, subfolder);

    const delegated = await this.delegateIndexUpdateToBackground(
      versionedIncoming
    );
    if (delegated !== null) {
      return delegated;
    }

    const run = async () => {
      let legacyEntries = [];
      let consumedEventRecords = [];
      let consumedLegacyCounts = new Map();

      try {
        if (!this.configurationService.isConfigValid(this.userConfig)) {
          throw new Error("Invalid GitHub configuration for README index update");
        }

        const snapshot = await this.readPendingStorageSnapshot();
        legacyEntries = snapshot.legacyEntries;
        consumedEventRecords = snapshot.consumedEventRecords;
        consumedLegacyCounts = snapshot.consumedLegacyCounts;

        const allIncoming = mergeIndexEntries(snapshot.entries, versionedIncoming);

        if (allIncoming.length === 0) {
          return { updated: false, skipped: true };
        }

        const url = this.buildRootReadmeUrl();

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          const getResponse = await this.fetchWithAuth(url, "GET");

          let existingContent = null;
          let sha = null;

          if (getResponse.status === 404) {
            existingContent = null;
          } else if (getResponse.ok) {
            const data = await getResponse.json();
            existingContent = this.base64ToUtf8(data.content || "");
            sha = data.sha || null;
          } else {
            const errData = await getResponse.json().catch(() => ({}));
            throw new Error(
              `Failed to fetch root README: ${getResponse.status} - ${
                errData.message || "Unknown error"
              }`
            );
          }

          const existingEntries = parseManagedIndex(existingContent || "");
          const mergedEntries = mergeIndexEntries(existingEntries, allIncoming);
          const nextReadme = mergeReadmeContent(existingContent, mergedEntries);

          if (existingContent !== null && nextReadme === existingContent) {
            const cleanup = await this.cleanupAfterPublish({
              consumedEventRecords,
              consumedLegacyCounts,
              mergedEntries,
              versionedIncoming,
            });
            if (cleanup.unappliedIncoming.length > 0) {
              const persistRes = await this.persistPendingEvents(
                cleanup.unappliedIncoming
              );
              if (!persistRes.ok) {
                const err = new Error(
                  `Failed to persist unapplied conflict event (pending persistence failed: ${persistRes.error})`
                );
                err.persisted = false;
                err.persistError = persistRes.error;
                throw err;
              }
            }
            if (cleanup.pendingConflicts > 0) {
              return {
                updated: false,
                upToDate: false,
                pendingConflicts: cleanup.pendingConflicts,
              };
            }
            return { updated: false, upToDate: true };
          }

          const putBody = {
            message:
              existingContent === null
                ? "Create LeetCode topic index README"
                : "Update LeetCode topic index",
            content: this.utf8ToBase64(nextReadme),
            ...(sha ? { sha } : {}),
          };

          const putResponse = await this.fetchWithAuth(url, "PUT", putBody);

          if (putResponse.ok) {
            const cleanup = await this.cleanupAfterPublish({
              consumedEventRecords,
              consumedLegacyCounts,
              mergedEntries,
              versionedIncoming,
            });
            if (cleanup.unappliedIncoming.length > 0) {
              const persistRes = await this.persistPendingEvents(
                cleanup.unappliedIncoming
              );
              if (!persistRes.ok) {
                const err = new Error(
                  `Failed to persist unapplied conflict event (pending persistence failed: ${persistRes.error})`
                );
                err.persisted = false;
                err.persistError = persistRes.error;
                throw err;
              }
            }
            return {
              updated: true,
              ...(cleanup.pendingConflicts > 0
                ? { pendingConflicts: cleanup.pendingConflicts }
                : {}),
            };
          }

          const errorData = await putResponse.json().catch(() => ({}));

          if (
            !this.isNonRetryableReadmeStatus(putResponse.status) &&
            this.isShaConflictResponse(putResponse.status, errorData) &&
            attempt < maxRetries
          ) {
            continue;
          }

          throw new Error(
            `Failed to update root README: ${putResponse.status} - ${
              errorData.message || "Unknown error"
            }`
          );
        }
      } catch (error) {
        if (error?.persisted === false) {
          throw error;
        }
        const incomingRes = await this.persistPendingEvents(versionedIncoming);
        let legacyOk = true;
        let legacyErr = "";
        if (legacyEntries.length > 0) {
          const migRes = await this.persistPendingEvents(legacyEntries);
          legacyOk = migRes.ok;
          legacyErr = migRes.error || "";
          if (migRes.ok) {
            await this.cleanupLegacyArray(consumedLegacyCounts);
          }
        }
        const persisted = incomingRes.ok && legacyOk;
        error.persisted = persisted;
        if (!persisted && !String(error.message || "").includes("pending persistence failed")) {
          const persistError = incomingRes.error || legacyErr;
          error.persistError = persistError;
          error.message = `${error.message} (pending persistence failed: ${persistError})`;
        }
        throw error;
      }
    };

    const nextTask = readmeWriteQueue.then(run, run);
    readmeWriteQueue = nextTask.catch(() => {});
    return nextTask;
  }

  /**
   * Build the GitHub API URL for file operations.
   * Constructs repository path with optional versioning support.
   *
   * Algorithm:
   * 1. Validate problem object exists
   * 2. Add timestamp suffix if multiple submissions are enabled
   * 3. Create version path for language-specific organization
   * 4. Combine all components into complete GitHub API URL
   *
   * @param {boolean} isSyncing - Whether this is part of bulk sync (affects versioning)
   * @param {string} file - Optional specific filename override
   * @returns {string} Complete GitHub API URL for file operations
   * @throws {Error} If problem object is not set
   */
  buildGitHubUrl(isSyncing, file = "") {
    if (!this.problem) {
      throw new Error("No problem set for URL building");
    }

    const sanitizedSlug = this.getSanitizedSlug();

    const dateTime =
      this.syncMultipleSubmissionsSettingEnabled && !isSyncing
        ? `_${this.getLocalTimeString()}`
        : "";

    const fileName =
      file ||
      `${sanitizedSlug}${dateTime}${this.problem.language.extension}`;
    const versionPath =
      this.syncMultipleSubmissionsSettingEnabled && !isSyncing
        ? `/version/${this.problem.language.langName}`
        : "";

    const subfolder = this.userConfig.leetcode_tracker_subfolder
      ? `${this.userConfig.leetcode_tracker_subfolder}/`
      : "";

    return `${this.dataConfig.REPOSITORY_URL}${this.userConfig.leetcode_tracker_username}/${this.userConfig.leetcode_tracker_repo}/contents/${subfolder}${sanitizedSlug}${versionPath}/${fileName}`;
  }

  /**
   * Execute authenticated HTTP requests to GitHub API.
   * Handles authentication headers and request configuration.
   *
   * @param {string} url - GitHub API endpoint URL
   * @param {string} method - HTTP method (GET, PUT, POST, etc.)
   * @param {Object} body - Optional request body for PUT/POST requests
   * @returns {Promise<Response>} Fetch API response object
   * @throws {Error} If network request fails
   */
  async fetchWithAuth(url, method, body = null) {
    const options = {
      method,
      headers: {
        ...this.dataConfig.HEADERS,
        Authorization: `token ${this.userConfig.leetcode_tracker_token}`,
      },
    };
    if (body) options.body = JSON.stringify(body);

    try {
      const response = await fetch(url, options);
      return response;
    } catch (error) {
      throw error;
    }
  }

  /**
   * Generate a timestamp string for versioning multiple submissions.
   * Creates a sortable datetime string in YYYYMMDD_HHMMSS format.
   *
   * @returns {string} Formatted timestamp string for file versioning
   */
  getLocalTimeString() {
    const now = new Date();

    // Format: YYYYMMDD_HHMMSS
    return (
      now.getFullYear() +
      ("0" + (now.getMonth() + 1)).slice(-2) +
      ("0" + now.getDate()).slice(-2) +
      "_" +
      ("0" + now.getHours()).slice(-2) +
      ("0" + now.getMinutes()).slice(-2) +
      ("0" + now.getSeconds()).slice(-2)
    );
  }
}
