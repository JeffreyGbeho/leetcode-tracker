import ConfigurationService from "./configuration-service.js";
import PatternUtils from "../utils/pattern-utils.js";

const DSA_HUB_START = "<!-- DSA_HUB_START -->";
const DSA_HUB_END = "<!-- DSA_HUB_END -->";
const DSA_HUB_MARKER_PATTERN =
  /<!-- DSA_HUB_START -->[\s\S]*?<!-- DSA_HUB_END -->/;
const DIFFICULTY_ORDER = ["Easy", "Medium", "Hard", "Unknown"];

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

    // "flat" preserves the original layout; "pattern" and "topic" add a
    // grouping folder above each problem folder.
    this.folderSegregationMode = "flat";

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
        ConfigurationService.FOLDER_SEGREGATION_KEY,
      ]);
      this.dataConfig = await this.configurationService.getDataConfig();
      this.folderSegregationMode =
        ConfigurationService.normalizeFolderSegregationMode(
          this.userConfig[ConfigurationService.FOLDER_SEGREGATION_KEY]
        );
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

    if (
      this.submissionInProgress ||
      !this.configurationService.isConfigValid(this.userConfig)
    ) {
      return;
    }

    this.submissionInProgress = true;

    try {
      const fileExists = await this.checkFileExistence();

      if (fileExists && !this.syncMultipleSubmissionsSettingEnabled) {
        const currentContent = atob(fileExists.content);
        const newContent = this.getFormattedCode();
        const result = await this.configurationService.getChromeStorageConfig([
          "leetcode_tracker_code_submit",
        ]);
        const skipDuplicates = result.leetcode_tracker_code_submit;
        const contentIsSame = !(await this.contentsDiffer(
          currentContent,
          newContent
        ));

        // Skip update if setting is enabled and content hasn't changed
        if (skipDuplicates && contentIsSame) {
          return;
        }

        await this.updateFile(fileExists);
      } else {
        await this.createFile();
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

        // The DSA Hub index is a convenience: a failure there must never make
        // the solution upload itself look unsuccessful.
        try {
          await this.updateDsaHubIndex();
        } catch (indexError) {
          // Ignore index errors; the solution file is already in the repo.
        }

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
    return btoa(
      encodeURIComponent(str).replace(/%([0-9A-F]{2})/g, (match, p1) =>
        String.fromCharCode("0x" + p1)
      )
    );
  }

  /**
   * Convert a Base64 string returned by the GitHub API back to UTF-8.
   *
   * @param {string} str - Base64 encoded string
   * @returns {string} Decoded UTF-8 string
   */
  base64ToUtf8(str) {
    const binary = atob(str || "");

    return decodeURIComponent(
      Array.from(binary)
        .map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`)
        .join("")
    );
  }

  /**
   * Sanitize a value so it can safely be used as a repository path segment.
   *
   * @param {string} value - User-visible folder name
   * @param {string} fallback - Value to use when nothing usable remains
   * @returns {string} Safe folder name
   */
  static sanitizeFolderSegment(value, fallback = "Misc") {
    const cleaned = String(value ?? "")
      .trim()
      .replace(/[\\/]+/g, "-")
      .replace(/[<>:"|?*#%]+/g, "")
      .replace(/\s+/g, " ")
      .replace(/^\.+$/, "")
      .trim();

    return cleaned || fallback;
  }

  /**
   * Return the first topic tag, used by the "topic" segregation mode.
   *
   * Accepts either plain strings or LeetCode tag objects with `name`/`slug`.
   *
   * @param {Array<string|object>|string|object} topicTags - Problem topic tags
   * @param {string} fallback - Folder name when no tag is available
   * @returns {string} First usable topic tag
   */
  static getFirstTopicTag(topicTags, fallback = "Misc") {
    const topics = Array.isArray(topicTags)
      ? topicTags
      : topicTags == null
        ? []
        : [topicTags];

    for (const topic of topics) {
      const raw =
        typeof topic === "string"
          ? topic
          : topic?.name || topic?.slug || "";

      if (typeof raw === "string" && raw.trim()) {
        return raw.trim();
      }
    }

    return fallback;
  }

  /**
   * Return the topic tags stored on a problem, accepting the historical aliases.
   *
   * @param {Object} problem - Problem object
   * @returns {Array<string|object>} Topic tags
   */
  getTopicTags(problem = this.problem) {
    return problem?.topicTags ?? problem?.topics ?? problem?.tags ?? [];
  }

  /**
   * Sanitize a problem slug before it becomes part of a repository path.
   *
   * @param {Object} problem - Problem object
   * @returns {string} Sanitized slug
   */
  getSanitizedSlug(problem = this.problem) {
    let sanitizedSlug = problem?.slug || "";

    sanitizedSlug = sanitizedSlug.trim().replace(/^\/+|\/+$/g, "");
    sanitizedSlug = sanitizedSlug.replace(/\/+/g, "/");

    if (!sanitizedSlug || sanitizedSlug === "/" || sanitizedSlug === "-") {
      sanitizedSlug = `problem-${Date.now()}`;
    }

    return sanitizedSlug;
  }

  /**
   * Return the configured subfolder, without leading/trailing slashes.
   *
   * @returns {string} Subfolder path, or an empty string
   */
  getSubfolderPath() {
    const subfolder = (this.userConfig?.leetcode_tracker_subfolder || "")
      .trim()
      .replace(/^\/+|\/+$/g, "")
      .replace(/\/+/g, "/");

    return subfolder;
  }

  /**
   * Return the grouping folder for the active segregation mode.
   *
   * @param {Object} problem - Problem object
   * @returns {string} Pattern folder, first-topic folder, or an empty string
   */
  getSegregationFolder(problem = this.problem) {
    const topicTags = this.getTopicTags(problem);

    switch (this.folderSegregationMode) {
      case "pattern":
        return PatternUtils.getPrimaryPattern(topicTags);
      case "topic":
        return GithubService.getFirstTopicTag(topicTags);
      default:
        return "";
    }
  }

  /**
   * Build the repository-relative folder that holds a problem's solutions.
   *
   * Examples (no subfolder):
   * - flat:    1-TwoSum
   * - pattern: Arrays/1-TwoSum
   * - topic:   Array/1-TwoSum
   *
   * @param {Object} problem - Problem object
   * @returns {string} Repository-relative problem folder
   */
  getProblemFolderPath(problem = this.problem) {
    const segments = [];
    const subfolder = this.getSubfolderPath();

    if (subfolder) {
      segments.push(subfolder);
    }

    const segregationFolder = this.getSegregationFolder(problem);

    if (segregationFolder) {
      segments.push(
        GithubService.sanitizeFolderSegment(segregationFolder, "Misc")
      );
    }

    segments.push(this.getSanitizedSlug(problem));

    return segments.join("/");
  }

  /**
   * Build the GitHub API URL for file operations.
   * Constructs repository path with optional versioning support.
   *
   * Algorithm:
   * 1. Validate problem object exists
   * 2. Add the optional segregation folder and subfolder
   * 3. Add timestamp suffix if multiple submissions are enabled
   * 4. Create version path for language-specific organization
   * 5. Combine all components into complete GitHub API URL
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

    const problemFolder = this.getProblemFolderPath();

    return `${this.dataConfig.REPOSITORY_URL}${this.userConfig.leetcode_tracker_username}/${this.userConfig.leetcode_tracker_repo}/contents/${problemFolder}${versionPath}/${fileName}`;
  }

  /**
   * Normalize a problem (or an already parsed index row) into an index entry.
   *
   * @param {Object} problem - Problem or parsed index entry
   * @param {string} [path] - Repository-relative problem folder
   * @returns {Object|null} Normalized entry, or null when there is no slug
   */
  static normalizeIndexEntry(problem, path) {
    if (!problem) {
      return null;
    }

    const slug = String(problem.slug || "").trim();

    if (!slug) {
      return null;
    }

    const numberMatch = slug.match(/^(\d+)/);
    const rawTitle =
      problem.problemTitle ||
      problem.title ||
      slug.replace(/^\d+[-_. ]*/, "");
    const rawTitleText = String(rawTitle);
    // Titles such as "3Sum" are already human-readable. Only filename-style
    // values such as "TwoSum" or "KthLargestElementInAnArray" need camelCase
    // splitting, which is what the lowercase-to-uppercase boundary detects.
    const looksLikeSlug = /[a-z][A-Z]/.test(rawTitleText);
    const title = (looksLikeSlug
      ? rawTitleText.replace(/([a-z])([A-Z])/g, "$1 $2")
      : rawTitleText
    )
      .replace(/[-_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const rawDifficulty = String(problem.difficulty || "").trim();
    const difficulty =
      DIFFICULTY_ORDER.find(
        (value) => value.toLowerCase() === rawDifficulty.toLowerCase()
      ) || "Unknown";
    const pattern =
      problem.pattern ||
      PatternUtils.getPrimaryPattern(
        problem.topicTags ?? problem.topics ?? problem.tags
      );
    const normalizedPath = String(path || problem.path || slug)
      .replace(/^\.?\//, "")
      .replace(/\/+$/, "");

    return {
      slug,
      number: String(problem.number || (numberMatch ? numberMatch[1] : "")),
      title: title || slug,
      difficulty,
      pattern,
      path: normalizedPath,
    };
  }

  /**
   * Encode a repository path for use as a Markdown link target.
   *
   * @param {string} path - Repository-relative path
   * @returns {string} URL-safe path
   */
  static encodeLinkPath(path) {
    return String(path || "")
      .split("/")
      .map((segment) =>
        encodeURIComponent(segment)
          .replace(/\(/g, "%28")
          .replace(/\)/g, "%29")
      )
      .join("/");
  }

  /**
   * Decode a Markdown link target back into a repository path.
   *
   * @param {string} path - Encoded link target
   * @returns {string} Repository-relative path
   */
  static decodeLinkPath(path) {
    return String(path || "")
      .split("/")
      .map((segment) => {
        try {
          return decodeURIComponent(segment);
        } catch (error) {
          return segment;
        }
      })
      .join("/");
  }

  /**
   * Sort index entries by difficulty, then by problem number.
   *
   * @param {Object} a - First entry
   * @param {Object} b - Second entry
   * @returns {number} Sort order
   */
  static compareIndexEntries(a, b) {
    const difficultyDelta =
      DIFFICULTY_ORDER.indexOf(a.difficulty) -
      DIFFICULTY_ORDER.indexOf(b.difficulty);

    if (difficultyDelta !== 0) {
      return difficultyDelta;
    }

    const aNumber = Number.parseInt(a.number, 10);
    const bNumber = Number.parseInt(b.number, 10);

    if (!Number.isNaN(aNumber) && !Number.isNaN(bNumber) && aNumber !== bNumber) {
      return aNumber - bNumber;
    }

    return a.title.localeCompare(b.title);
  }

  /**
   * Generate the DSA Hub index section.
   *
   * Problems are grouped under their primary DSA pattern and each group is
   * ordered by difficulty (Easy, Medium, Hard, Unknown) and problem number.
   *
   * @param {Array<Object>|Object} problems - Problems to include
   * @returns {string} Markdown section between the DSA Hub markers
   */
  static buildDsaHubIndex(problems = []) {
    const list = Array.isArray(problems) ? problems : [problems];
    const entries = list
      .map((problem) =>
        GithubService.normalizeIndexEntry(problem, problem?.path)
      )
      .filter(Boolean);

    const groups = new Map();

    for (const entry of entries) {
      const pattern = entry.pattern || "Misc";

      if (!groups.has(pattern)) {
        groups.set(pattern, []);
      }

      groups.get(pattern).push(entry);
    }

    const canonicalPatterns = PatternUtils.PATTERNS;
    const patterns = [...groups.keys()].sort((a, b) => {
      const aIndex = canonicalPatterns.indexOf(a);
      const bIndex = canonicalPatterns.indexOf(b);

      if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex;
      if (aIndex !== -1) return -1;
      if (bIndex !== -1) return 1;

      return a.localeCompare(b);
    });

    const lines = [
      DSA_HUB_START,
      "## DSA Hub",
      "",
      "Solved problems grouped by pattern and difficulty.",
      "",
    ];

    for (const pattern of patterns) {
      const rows = groups
        .get(pattern)
        .slice()
        .sort(GithubService.compareIndexEntries);

      lines.push(`### ${pattern}`, "", "| Problem | Difficulty |", "| --- | --- |");

      for (const entry of rows) {
        const label = entry.number
          ? `${entry.number}. ${entry.title}`
          : entry.title;
        const safeLabel = label.replace(/\|/g, "\\|");
        const safePath = GithubService.encodeLinkPath(entry.path);

        lines.push(`| [${safeLabel}](./${safePath}/) | ${entry.difficulty} |`);
      }

      lines.push("");
    }

    lines.push(DSA_HUB_END);

    return lines.join("\n");
  }

  /**
   * Parse entries out of an existing DSA Hub section.
   *
   * @param {string} content - Existing README content
   * @returns {Array<Object>} Parsed index entries
   */
  static parseDsaHubEntries(content = "") {
    const match = String(content).match(DSA_HUB_MARKER_PATTERN);

    if (!match) {
      return [];
    }

    const body = match[0]
      .replace(DSA_HUB_START, "")
      .replace(DSA_HUB_END, "");
    const entries = [];
    let currentPattern = "Misc";

    for (const line of body.split(/\r?\n/)) {
      const heading = line.match(/^###\s+(.+?)\s*$/);

      if (heading) {
        currentPattern = heading[1];
        continue;
      }

      const row = line.match(
        /^\|\s*\[(.+?)\]\((.+?)\)\s*\|\s*(Easy|Medium|Hard|Unknown)\s*\|$/
      );

      if (!row) {
        continue;
      }

      const label = row[1].replace(/\\\|/g, "|").trim();
      const path = GithubService.decodeLinkPath(
        row[2].trim().replace(/^\.?\//, "").replace(/\/+$/, "")
      );
      const numberMatch = label.match(/^(\d+)\.\s*/);
      const title = label.replace(/^(\d+)\.\s*/, "").trim();
      const slug = path.split("/").filter(Boolean).pop() || title;

      entries.push({
        slug,
        number: numberMatch ? numberMatch[1] : "",
        title,
        difficulty: row[3],
        pattern: currentPattern,
        path,
      });
    }

    return entries;
  }

  /**
   * Merge newly solved problems into previously indexed entries.
   * A problem already present is replaced, not duplicated.
   *
   * @param {Array<Object>} existingEntries - Entries parsed from the README
   * @param {Array<Object>} newEntries - Entries for the current problems
   * @returns {Array<Object>} Merged entries
   */
  static mergeDsaHubEntries(existingEntries = [], newEntries = []) {
    const bySlug = new Map();

    for (const entry of existingEntries) {
      const normalized = GithubService.normalizeIndexEntry(entry, entry.path);

      if (normalized) {
        bySlug.set(normalized.slug, normalized);
      }
    }

    for (const entry of newEntries) {
      const normalized = GithubService.normalizeIndexEntry(entry, entry.path);

      if (normalized) {
        bySlug.set(normalized.slug, normalized);
      }
    }

    return [...bySlug.values()];
  }

  /**
   * Insert or replace the DSA Hub section without touching the rest of a README.
   *
   * @param {string} existingContent - Current README content
   * @param {Array<Object>|Object} problems - Problems to index
   * @returns {string} Updated README content
   */
  static upsertDsaHubSection(existingContent = "", problems = []) {
    const content = String(existingContent || "");
    const section = GithubService.buildDsaHubIndex(problems);

    if (DSA_HUB_MARKER_PATTERN.test(content)) {
      return content.replace(DSA_HUB_MARKER_PATTERN, section);
    }

    const trimmed = content.replace(/\s+$/, "");

    if (!trimmed) {
      return `${section}\n`;
    }

    return `${trimmed}\n\n${section}\n`;
  }

  /**
   * Alias for buildDsaHubIndex, kept descriptive for callers generating a README.
   *
   * @param {Array<Object>|Object} problems - Problems to include
   * @returns {string} Markdown index section
   */
  static generateDsaHubIndex(problems = []) {
    return GithubService.buildDsaHubIndex(problems);
  }

  /**
   * Build the GitHub API URL for the repository-root README.
   *
   * @returns {string} GitHub API URL for README.md
   */
  buildRootReadmeUrl() {
    return `${this.dataConfig.REPOSITORY_URL}${this.userConfig.leetcode_tracker_username}/${this.userConfig.leetcode_tracker_repo}/contents/README.md`;
  }

  /**
   * Create or update the root README's DSA Hub index.
   *
   * Existing content outside the DSA Hub markers is preserved, and problems
   * already listed remain in the index when a single new solution is added.
   *
   * @param {Array<Object>|Object} problems - Problem(s) to add to the index
   * @returns {Promise<Response|null>} The PUT response, or null for a no-op
   * @throws {Error} If the README cannot be read or written
   */
  async updateDsaHubIndex(problems = this.problem) {
    const list = (Array.isArray(problems) ? problems : [problems]).filter(
      Boolean
    );

    if (list.length === 0) {
      return null;
    }

    const newEntries = list
      .map((problem) =>
        GithubService.normalizeIndexEntry(
          problem,
          problem.path || this.getProblemFolderPath(problem)
        )
      )
      .filter(Boolean);
    const url = this.buildRootReadmeUrl();
    const response = await this.fetchWithAuth(url, "GET");

    let existingContent = "";
    let sha = null;

    if (response.status === 404) {
      // The README does not exist yet and will be created below.
    } else if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(
        `Failed to read DSA Hub README: ${response.status} - ${
          errorData.message || "Unknown error"
        }`
      );
    } else {
      const data = await response.json();
      existingContent = this.base64ToUtf8(data.content);
      sha = data.sha;
    }

    const existingEntries = GithubService.parseDsaHubEntries(existingContent);
    const mergedEntries = GithubService.mergeDsaHubEntries(
      existingEntries,
      newEntries
    );
    const nextContent = GithubService.upsertDsaHubSection(
      existingContent,
      mergedEntries
    );

    if (sha && nextContent === existingContent) {
      return null;
    }

    const body = {
      message: "Update DSA Hub index",
      content: this.utf8ToBase64(nextContent),
    };

    if (sha) {
      body.sha = sha;
    }

    const result = await this.fetchWithAuth(url, "PUT", body);

    if (!result.ok) {
      const errorData = await result.json().catch(() => ({}));
      throw new Error(
        `Failed to update DSA Hub README: ${result.status} - ${
          errorData.message || "Unknown error"
        }`
      );
    }

    return result;
  }

  /**
   * Alias for updateDsaHubIndex, matching the "root README" terminology.
   *
   * @param {Array<Object>|Object} problems - Problem(s) to add to the index
   * @returns {Promise<Response|null>} The PUT response, or null for a no-op
   */
  async updateRootReadme(problems = this.problem) {
    return this.updateDsaHubIndex(problems);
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
