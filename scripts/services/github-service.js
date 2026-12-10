import ConfigurationService from "./configuration-service.js";
import {
  utf8ToBase64,
  base64ToUtf8,
  buildProblemFolderSlug,
  deriveDeterministicFallbackSlug,
  entriesMatch,
  normalizeSubfolder,
  normalizeProblemEntry,
  parseManagedIndex,
  mergeIndexEntries,
  mergeReadmeContent,
} from "../utils/topic-index-utils.js";

const PENDING_INDEX_STORAGE_KEY = "leetcode_tracker_pending_index_entries";
let readmeWriteQueue = Promise.resolve();
let revisionSeq = 0;

function nextRevision(minRevision = 0) {
  revisionSeq += 1;
  return Math.max(
    Date.now() * 1000 + (revisionSeq % 1000),
    minRevision + 1
  );
}

function entrySnapshotSignature(entry) {
  const normalized = normalizeProblemEntry(entry);
  if (!normalized) {
    return "";
  }
  const { _rev, ...contentOnly } = normalized;
  return JSON.stringify(contentOnly);
}

/**
 * Determine whether a pending entry in storage is genuinely newer than both
 * the synced batch and the base snapshot read at the start of the operation.
 * Never uses _pendingId as a freshness signal.
 */
function isGenuinelyNewerPendingEntry(pendingEntry, syncedEntry, basePending) {
  const pendingRev =
    typeof pendingEntry?._rev === "number" && Number.isFinite(pendingEntry._rev)
      ? pendingEntry._rev
      : 0;
  const syncedRev =
    typeof syncedEntry?._rev === "number" && Number.isFinite(syncedEntry._rev)
      ? syncedEntry._rev
      : 0;

  if (pendingRev > 0 && syncedRev > 0) {
    return pendingRev > syncedRev;
  }

  const pendingSig = entrySnapshotSignature(pendingEntry);
  if (!pendingSig) {
    return false;
  }

  // If it matches the base snapshot content (even with a new _pendingId), it is stale.
  if (
    Array.isArray(basePending) &&
    basePending.some(
      (base) =>
        entriesMatch(base, pendingEntry) &&
        entrySnapshotSignature(base) === pendingSig
    )
  ) {
    return false;
  }

  // If it matches the synced content, it is already reflected in the README.
  if (syncedEntry && entrySnapshotSignature(syncedEntry) === pendingSig) {
    return false;
  }

  return true;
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
  async submitToGitHub(problem, comment = "") {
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

      const entry = this.buildIndexEntry();
      try {
        const indexResult = await this.updateRootReadmeIndex(
          entry ? [entry] : []
        );
        return {
          solutionSynced: true,
          skipped: false,
          indexUpdated: Boolean(indexResult?.updated),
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

  buildIndexEntry(problem = this.problem) {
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
    });
  }

  buildRootReadmeUrl() {
    return `${this.dataConfig.REPOSITORY_URL}${this.userConfig.leetcode_tracker_username}/${this.userConfig.leetcode_tracker_repo}/contents/README.md`;
  }

  isBrowserContentContext() {
    return typeof window !== "undefined" && typeof document !== "undefined";
  }

  async persistPendingOnMessagingFailure(entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
      return;
    }
    const existingPending = await this.readPendingIndexEntries();
    const combined = mergeIndexEntries(existingPending, entries);
    await this.writePendingIndexEntries(combined);
  }

  async delegateIndexUpdateToBackground(entries) {
    if (!this.isBrowserContentContext()) {
      return null;
    }

    if (
      typeof chrome === "undefined" ||
      typeof chrome.runtime?.sendMessage !== "function"
    ) {
      await this.persistPendingOnMessagingFailure(entries);
      throw new Error(
        "Background service worker messaging is unavailable for README index update"
      );
    }

    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(
          { type: "updateTopicIndex", entries },
          async (response) => {
            const lastError = chrome.runtime?.lastError;
            if (lastError) {
              const errorMessage =
                lastError.message || "Background index update messaging failed";
              await this.persistPendingOnMessagingFailure(entries);
              reject(new Error(errorMessage));
              return;
            }
            if (!response?.handled) {
              await this.persistPendingOnMessagingFailure(entries);
              reject(
                new Error(
                  "Background index update handler did not acknowledge the request"
                )
              );
              return;
            }
            if (!response.success) {
              reject(
                new Error(response.error || "Background index update failed")
              );
              return;
            }
            resolve(response.result || { updated: false });
          }
        );
      } catch (error) {
        this.persistPendingOnMessagingFailure(entries).finally(() =>
          reject(error)
        );
      }
    });
  }

  async readPendingIndexEntries() {
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        const data = await chrome.storage.local.get(PENDING_INDEX_STORAGE_KEY);
        return Array.isArray(data?.[PENDING_INDEX_STORAGE_KEY])
          ? data[PENDING_INDEX_STORAGE_KEY]
          : [];
      }
    } catch (_) {
      // Ignore storage read errors
    }
    return [];
  }

  async writePendingIndexEntries(entries) {
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        if (Array.isArray(entries) && entries.length > 0) {
          const normalizedList = entries
            .map((entry) => {
              const normalized = normalizeProblemEntry(entry);
              if (!normalized) return null;
              return normalized._rev
                ? normalized
                : { ...normalized, _rev: nextRevision() };
            })
            .filter(Boolean);
          if (normalizedList.length > 0) {
            await chrome.storage.local.set({
              [PENDING_INDEX_STORAGE_KEY]: normalizedList,
            });
            return;
          }
        }
        await chrome.storage.local.remove(PENDING_INDEX_STORAGE_KEY);
      }
    } catch (_) {
      // Ignore storage write errors
    }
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
    if (!this.userConfig || !this.dataConfig) {
      await this.init();
    }

    const subfolder = this.userConfig?.leetcode_tracker_subfolder || "";
    const normalizedIncoming = incomingEntries
      .map((entry) => {
        const normalized =
          entry && entry.relativePath
            ? normalizeProblemEntry(entry)
            : normalizeProblemEntry({ ...entry, subfolder });
        return normalized;
      })
      .filter(Boolean);

    const delegated = await this.delegateIndexUpdateToBackground(
      normalizedIncoming
    );
    if (delegated !== null) {
      return delegated;
    }

    const run = async () => {
      if (!this.configurationService.isConfigValid(this.userConfig)) {
        throw new Error("Invalid GitHub configuration for README index update");
      }

      const rawBasePending = await this.readPendingIndexEntries();
      const basePending = rawBasePending
        .map((entry) => normalizeProblemEntry(entry))
        .filter(Boolean);

      const maxBaseRev = basePending.reduce(
        (max, entry) => Math.max(max, entry._rev || 0),
        0
      );
      const versionedIncoming = normalizedIncoming.map((entry) =>
        entry._rev
          ? entry
          : { ...entry, _rev: nextRevision(maxBaseRev) }
      );

      const allIncoming = mergeIndexEntries(basePending, versionedIncoming);

      if (allIncoming.length === 0) {
        return { updated: false, skipped: true };
      }

      const clearSyncedPendingEntries = async () => {
        const latestPending = await this.readPendingIndexEntries();
        const remaining = latestPending.filter((entry) => {
          const matchedSynced = allIncoming.find((synced) =>
            entriesMatch(entry, synced)
          );
          if (!matchedSynced) {
            return true;
          }
          return isGenuinelyNewerPendingEntry(
            entry,
            matchedSynced,
            basePending
          );
        });
        await this.writePendingIndexEntries(remaining);
      };

      const url = this.buildRootReadmeUrl();

      try {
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
            await clearSyncedPendingEntries();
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
            await clearSyncedPendingEntries();
            return { updated: true };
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
        const latestPending = await this.readPendingIndexEntries();
        const concurrentNewer = latestPending.filter((entry) => {
          const matchedSynced = allIncoming.find((synced) =>
            entriesMatch(entry, synced)
          );
          return isGenuinelyNewerPendingEntry(
            entry,
            matchedSynced,
            basePending
          );
        });
        const combinedPending = mergeIndexEntries(allIncoming, concurrentNewer);
        await this.writePendingIndexEntries(combinedPending);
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
