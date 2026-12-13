import PatternUtils from "./scripts/utils/pattern-utils.js";
import ConfigurationService from "./scripts/services/configuration-service.js";

/**
 * Storage keys and scheduling constants for the DSA Hub.
 * Folder mode is shared with the background services through
 * ConfigurationService, which decides where new solution folders are written.
 */
const HUB_STORAGE_KEYS = Object.freeze({
  folderMode: ConfigurationService.FOLDER_SEGREGATION_KEY,
  reviewQueue: "leetcode_tracker_review_queue",
  catalog: "leetcode_tracker_pattern_mastery",
  questionCache: "leetcode_tracker_question_patterns",
});

const DEFAULT_FOLDER_MODE =
  ConfigurationService.normalizeFolderSegregationMode();
const DAY_IN_MS = 24 * 60 * 60 * 1000;

// After each successful review a problem moves to the next interval.
const REVIEW_INTERVALS_DAYS = Object.freeze([1, 3, 7, 14, 30]);

// The popup reuses saved data for a while so opening it stays fast, but it
// refreshes automatically when the repository or sync state changes.
const CATALOG_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const QUESTION_CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000;

const LEETCODE_GRAPHQL_URL = "https://leetcode.com/graphql";
const GITHUB_API_URL = "https://api.github.com";

/**
 * DOM element references for the extension popup interface.
 * Centralizes all DOM queries for better maintainability and performance.
 */
const DOM = {
  authenticate: document.getElementById("authenticate"),
  authenticateButton: document.getElementById("github-authenticate-button"),
  hookRepo: document.getElementById("hook-repo"),
  authenticated: document.getElementById("authenticated"),
  repoName: document.getElementById("repo-name"),
  subfolderPath: document.getElementById("subfolder-path"),
  repoNameError: document.getElementById("repo-name-error"),
  hookButton: document.getElementById("hook-button"),
  unlinkButton: document.getElementById("unlink-button"),
  repositoryName: document.getElementById("repository-name"),
  repositoryLink: document.getElementById("repository-link"),
  githubUsername: document.getElementById("github-username"),
  logoutButton: document.getElementById("logout-button"),
  changeAccountButton: document.getElementById("change-account-button"),
  checkboxCodeSubmitSetting: document.getElementById("submit-code-checkbox"),
  checkboxSyncMultipleSubmissions: document.getElementById(
    "multiple-submission-checkbox"
  ),
  checkboxCommentSubmission: document.getElementById(
    "comment-submission-checkbox"
  ),
  syncButton: document.getElementById("sync-button"),
  syncStatus: document.getElementById("sync-status"),
  syncTime: document.getElementById("sync-time"),
  stats: {
    easy: document.getElementById("easy"),
    medium: document.getElementById("medium"),
    hard: document.getElementById("hard"),
  },
  folderModeSelect: document.getElementById("folder-mode-select"),
  patternMasteryCount: document.getElementById("pattern-mastery-count"),
  patternMasteryList: document.getElementById("pattern-mastery-list"),
  patternMasteryEmpty: document.getElementById("pattern-mastery-empty"),
  patternMasteryMeta: document.getElementById("pattern-mastery-meta"),
  reviewBadge: document.getElementById("review-badge"),
  reviewProblemSelect: document.getElementById("review-problem-select"),
  reviewAddButton: document.getElementById("review-add-button"),
  reviewList: document.getElementById("review-list"),
  reviewEmpty: document.getElementById("review-empty"),
};

/**
 * Main controller class for the browser extension popup interface.
 * Manages authentication flow, repository linking, settings, and synchronization status.
 */
class PopupManager {
  /**
   * Initialize the popup manager with all required components.
   * Sets up statistics display, event listeners, settings synchronization,
   * and starts background sync status monitoring.
   */
  constructor() {
    this.solvedCatalog = null;
    this.reviewQueue = [];
    this.catalogRefreshInFlight = null;
    this.catalogRefreshKey = null;
    this.catalogError = "";
    this.lastStatsSignature = null;

    this.initializeStats();
    this.initializeEventListeners();
    this.initializeSetting();
    this.initializeDsaHub();

    this.updateSyncStatus();
    this.syncStatusInterval = setInterval(() => this.updateSyncStatus(), 2000);

    // Keep relative due labels ("Due tomorrow") accurate while the popup stays
    // open for a long session.
    this.reviewRefreshInterval = setInterval(
      () => this.renderReviewQueue(),
      60 * 1000
    );
  }

  /**
   * Load and synchronize all user settings from Chrome storage to UI controls.
   * Ensures the popup displays current setting states correctly.
   */
  initializeSetting() {
    chrome.storage.local.get("leetcode_tracker_code_submit", (result) => {
      const codeSubmit = result.leetcode_tracker_code_submit;
      DOM.checkboxCodeSubmitSetting.checked = codeSubmit;
    });

    chrome.storage.local.get(
      "leetcode_tracker_sync_multiple_submission",
      (result) => {
        const isSync = result.leetcode_tracker_sync_multiple_submission;
        DOM.checkboxSyncMultipleSubmissions.checked = isSync;
      }
    );

    chrome.storage.local.get(
      "leetcode_tracker_comment_submission",
      (result) => {
        const isCommentEnabled = result.leetcode_tracker_comment_submission;
        DOM.checkboxCommentSubmission.checked = isCommentEnabled;
      }
    );
  }

  /**
   * Initialize the DSA Hub: folder mode, pattern mastery, and review queue.
   * Cached data is rendered immediately, then refreshed from GitHub and
   * LeetCode when it is stale or the repository configuration changes.
   */
  async initializeDsaHub() {
    this.setupHubEventListeners();

    await this.loadFolderMode();
    await this.loadReviewQueue();
    this.renderReviewQueue();
    this.populateReviewPicker();

    const cachedCatalog = await this.readCatalogCache();
    if (cachedCatalog) {
      this.solvedCatalog = cachedCatalog;
      this.renderPatternMastery(cachedCatalog);
      this.populateReviewPicker();
    }

    await this.refreshCatalogIfNeeded(cachedCatalog);
  }

  /**
   * Load the persisted folder mode into the selector.
   * Writes the default once so background code can always read a valid value.
   */
  async loadFolderMode() {
    try {
      const result = await chrome.storage.local.get(
        HUB_STORAGE_KEYS.folderMode
      );
      const storedMode = result[HUB_STORAGE_KEYS.folderMode];
      const mode = ConfigurationService.normalizeFolderSegregationMode(
        storedMode
      );

      DOM.folderModeSelect.value = mode;

      if (storedMode === undefined) {
        await chrome.storage.local.set({
          [HUB_STORAGE_KEYS.folderMode]: mode,
        });
      }
    } catch (error) {
      DOM.folderModeSelect.value = DEFAULT_FOLDER_MODE;
    }
  }

  /**
   * Persist the selected folder mode.
   * Background services read this key when they decide where to write a
   * solution folder, so saving it here is the only UI responsibility.
   */
  async saveFolderMode() {
    const mode = ConfigurationService.normalizeFolderSegregationMode(
      DOM.folderModeSelect.value
    );

    DOM.folderModeSelect.value = mode;

    try {
      await chrome.storage.local.set({
        [HUB_STORAGE_KEYS.folderMode]: mode,
      });
    } catch (error) {
      // Keep the selector usable even if storage is temporarily unavailable.
    }
  }

  /**
   * Register all DSA Hub interactions and cross-context storage listeners.
   */
  setupHubEventListeners() {
    DOM.folderModeSelect.addEventListener(
      "change",
      this.saveFolderMode.bind(this)
    );

    DOM.reviewProblemSelect.addEventListener(
      "change",
      this.updateReviewAddButton.bind(this)
    );
    DOM.reviewAddButton.addEventListener(
      "click",
      this.addSelectedProblem.bind(this)
    );

    DOM.reviewList.addEventListener("click", (event) => {
      const link = event.target.closest("a.review-item-title");
      if (link) {
        event.preventDefault();
        chrome.tabs.create({ url: link.href, active: true });
        return;
      }

      const button = event.target.closest("button[data-action]");
      if (!button) {
        return;
      }

      const problemId = button.dataset.id;
      if (button.dataset.action === "review") {
        this.markReviewed(problemId);
      } else if (button.dataset.action === "remove") {
        this.unmarkProblem(problemId);
      }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") {
        return;
      }

      // A repository change (including logout/unlink) invalidates the catalog.
      if (
        changes.leetcode_tracker_repo ||
        changes.leetcode_tracker_subfolder ||
        changes.leetcode_tracker_username
      ) {
        this.handleRepositoryConfigurationChange();
      }

      // New solutions land after a successful sync, so refresh immediately
      // instead of waiting for the catalog cache to expire.
      if (
        changes.leetcode_tracker_last_sync_status &&
        changes.leetcode_tracker_last_sync_status.newValue === "success"
      ) {
        this.refreshCatalogIfNeeded(this.solvedCatalog, { force: true }).catch(
          () => {}
        );
      }
    });
  }

  /**
   * Reload or clear the hub when the linked account/repository changes.
   */
  async handleRepositoryConfigurationChange() {
    const identity = await this.getRepoIdentity();

    if (!identity) {
      this.solvedCatalog = null;
      this.catalogError = "";
      await this.loadReviewQueue();
      this.renderPatternMastery(null);
      this.renderReviewQueue();
      this.populateReviewPicker();
      return;
    }

    this.refreshCatalogIfNeeded(this.solvedCatalog, { force: true }).catch(
      () => {}
    );
  }

  /**
   * Read the credentials and repository details needed for hub data.
   *
   * @returns {Promise<Object|null>} Repository identity, or null when not configured
   */
  async getRepoIdentity() {
    try {
      const result = await chrome.storage.local.get([
        "leetcode_tracker_token",
        "leetcode_tracker_username",
        "leetcode_tracker_repo",
        "leetcode_tracker_subfolder",
      ]);

      if (
        !result.leetcode_tracker_token ||
        !result.leetcode_tracker_username ||
        !result.leetcode_tracker_repo
      ) {
        return null;
      }

      return {
        token: result.leetcode_tracker_token,
        username: result.leetcode_tracker_username,
        repo: result.leetcode_tracker_repo,
        subfolder: (result.leetcode_tracker_subfolder || "")
          .replace(/^\/+|\/+$/g, "")
          .replace(/\/\/+/g, "/"),
      };
    } catch (error) {
      return null;
    }
  }

  /**
   * Stable identifier for the repository currently being tracked.
   */
  repoKey(identity) {
    return `${identity.username}/${identity.repo}${
      identity.subfolder ? `/${identity.subfolder}` : ""
    }`;
  }

  /**
   * Read the last pattern catalog written by the popup.
   *
   * @returns {Promise<Object|null>} Cached catalog, or null when unavailable
   */
  async readCatalogCache() {
    try {
      const result = await chrome.storage.local.get(HUB_STORAGE_KEYS.catalog);
      const catalog = result[HUB_STORAGE_KEYS.catalog];

      if (catalog && Array.isArray(catalog.problems)) {
        return catalog;
      }
    } catch (error) {
      // Fall through to a fresh load.
    }

    return null;
  }

  /**
   * Refresh the pattern catalog only when it is stale or the repository moved.
   *
   * @param {Object|null} cachedCatalog - Catalog currently displayed
   * @param {Object} [options] - Refresh options
   * @param {boolean} [options.force] - Ignore cache age
   */
  async refreshCatalogIfNeeded(cachedCatalog, { force = false } = {}) {
    const identity = await this.getRepoIdentity();

    if (!identity) {
      if (!cachedCatalog) {
        this.renderPatternMastery(null);
      }
      return;
    }

    const isFresh =
      cachedCatalog &&
      cachedCatalog.repoKey === this.repoKey(identity) &&
      Date.now() - (cachedCatalog.computedAt || 0) < CATALOG_MAX_AGE_MS;

    if (!force && isFresh) {
      this.updatePatternMasteryMeta(cachedCatalog);
      return;
    }

    await this.refreshCatalog(identity);
  }

  /**
   * Fetch repository folders and question metadata, then recompute pattern
   * counts and cache the result.
   *
   * @param {Object} identity - Repository identity from storage
   */
  async refreshCatalog(identity) {
    const key = this.repoKey(identity);
    this.catalogError = "";

    // Never show another repository's mastery while the new one loads.
    if (this.solvedCatalog && this.solvedCatalog.repoKey !== key) {
      this.solvedCatalog = null;
      this.renderPatternMastery(null);
    }

    // If a refresh for another repository is still running, let it settle and
    // then load the newly selected repository instead of reusing its result.
    if (this.catalogRefreshInFlight && this.catalogRefreshKey !== key) {
      try {
        await this.catalogRefreshInFlight;
      } catch (error) {
        // The previous repository's error must not block this refresh.
      }
    }

    if (this.catalogRefreshInFlight && this.catalogRefreshKey === key) {
      return this.catalogRefreshInFlight;
    }

    this.catalogRefreshKey = key;
    this.catalogRefreshInFlight = (async () => {
      this.catalogError = "";
      this.setPatternMasteryMeta("Updating pattern coverage…");

      if (!this.solvedCatalog) {
        DOM.patternMasteryEmpty.style.display = "block";
        DOM.patternMasteryEmpty.textContent = "Loading pattern coverage…";
      }

      try {
        const catalog = await this.buildCatalog(identity);

        // The user may have logged out or relinked while the fetch was
        // running. Never persist a catalog for a repository that is gone.
        const currentIdentity = await this.getRepoIdentity();
        if (!currentIdentity || this.repoKey(currentIdentity) !== key) {
          return;
        }

        this.solvedCatalog = catalog;

        await chrome.storage.local.set({
          [HUB_STORAGE_KEYS.catalog]: catalog,
        });

        this.renderPatternMastery(catalog);
        this.populateReviewPicker();
        this.renderReviewQueue();
      } catch (error) {
        this.catalogError = error?.message || "Unable to load repository";

        if (this.solvedCatalog) {
          this.renderPatternMastery(this.solvedCatalog);
          this.setPatternMasteryMeta(
            "Could not refresh. Showing your last saved coverage."
          );
        } else {
          this.renderPatternMastery(null);
          this.setPatternMasteryMeta(this.catalogError);
        }
      } finally {
        if (this.catalogRefreshKey === key) {
          this.catalogRefreshInFlight = null;
          this.catalogRefreshKey = null;
        }
      }
    })();

    return this.catalogRefreshInFlight;
  }

  /**
   * Build the solved-problem catalog and derive per-pattern counts.
   *
   * A problem counts toward every canonical pattern its LeetCode topic tags
   * map to, so overlapping patterns are intentional.
   *
   * @param {Object} identity - Repository identity from storage
   * @returns {Promise<Object>} Pattern catalog
   */
  async buildCatalog(identity) {
    const [folders, questionPatterns] = await Promise.all([
      this.fetchSolvedFolders(identity),
      this.fetchQuestionPatterns(),
    ]);

    const problems = [];

    folders.forEach((folder) => {
      const metadata = questionPatterns[folder.id] || {};
      const patterns =
        Array.isArray(metadata.patterns) && metadata.patterns.length > 0
          ? metadata.patterns
          : PatternUtils.getPatterns([]);

      problems.push({
        id: folder.id,
        title: metadata.title || this.humanizeFolderName(folder.name),
        titleSlug: metadata.titleSlug || "",
        difficulty: metadata.difficulty || "",
        patterns,
      });
    });

    problems.sort(
      (a, b) => Number(a.id) - Number(b.id) || a.title.localeCompare(b.title)
    );

    const counts = {};
    problems.forEach((problem) => {
      problem.patterns.forEach((pattern) => {
        counts[pattern] = (counts[pattern] || 0) + 1;
      });
    });

    return {
      repoKey: this.repoKey(identity),
      computedAt: Date.now(),
      solvedCount: problems.length,
      counts,
      problems,
    };
  }

  /**
   * List problem folders in the repository through the Git tree API.
   * Works for flat repositories as well as nested pattern/topic folders.
   *
   * @param {Object} identity - Repository identity from storage
   * @returns {Promise<Map<string, Object>>} Problem id to folder metadata
   */
  async fetchSolvedFolders(identity) {
    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: `token ${identity.token}`,
    };

    const repoResponse = await fetch(
      `${GITHUB_API_URL}/repos/${identity.username}/${identity.repo}`,
      { headers }
    );

    if (!repoResponse.ok) {
      throw new Error(
        repoResponse.status === 401 || repoResponse.status === 403
          ? "GitHub rejected the saved token. Re-authenticate to continue."
          : `GitHub repository error (${repoResponse.status}).`
      );
    }

    const repoData = await repoResponse.json();
    const branch = repoData.default_branch || "main";

    const treeResponse = await fetch(
      `${GITHUB_API_URL}/repos/${identity.username}/${identity.repo}/git/trees/${encodeURIComponent(
        branch
      )}?recursive=1`,
      { headers }
    );

    if (!treeResponse.ok) {
      throw new Error(`GitHub tree error (${treeResponse.status}).`);
    }

    const treeData = await treeResponse.json();
    const prefix = identity.subfolder ? `${identity.subfolder}/` : "";
    const folders = new Map();

    (treeData.tree || []).forEach((entry) => {
      if (
        !entry ||
        entry.type !== "blob" ||
        typeof entry.path !== "string" ||
        (prefix && !entry.path.startsWith(prefix))
      ) {
        return;
      }

      const relativePath = prefix
        ? entry.path.slice(prefix.length)
        : entry.path;
      const folderName = relativePath
        .split("/")
        .find((segment) => /^\d+-[A-Z]/.test(segment));

      if (!folderName) {
        return;
      }

      const match = folderName.match(/^(\d+)-(.+)$/);
      if (!match) {
        return;
      }

      const id = match[1];
      if (!folders.has(id)) {
        folders.set(id, { id, name: match[2] });
      }
    });

    return folders;
  }

  /**
   * Fetch the topic tags of every LeetCode question and map them to patterns.
   * The result is cached because mapping thousands of tags is the slow part.
   *
   * @returns {Promise<Object>} Question id to title/difficulty/patterns
   */
  async fetchQuestionPatterns() {
    const cachedResult = await chrome.storage.local.get(
      HUB_STORAGE_KEYS.questionCache
    );
    const cached = cachedResult[HUB_STORAGE_KEYS.questionCache];

    if (
      cached &&
      cached.byId &&
      Date.now() - (cached.fetchedAt || 0) < QUESTION_CACHE_MAX_AGE_MS
    ) {
      return cached.byId;
    }

    try {
      const response = await fetch(LEETCODE_GRAPHQL_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: `
            query allQuestions {
              allQuestions {
                questionFrontendId
                title
                titleSlug
                difficulty
                topicTags {
                  name
                }
              }
            }
          `,
        }),
      });

      if (!response.ok) {
        throw new Error(`LeetCode API error (${response.status}).`);
      }

      const payload = await response.json();
      if (
        payload.errors ||
        !payload.data ||
        !Array.isArray(payload.data.allQuestions)
      ) {
        throw new Error("LeetCode returned an invalid question list.");
      }

      const byId = {};
      payload.data.allQuestions.forEach((question) => {
        if (!question || question.questionFrontendId == null) {
          return;
        }

        byId[String(question.questionFrontendId)] = {
          title: question.title || "",
          titleSlug: question.titleSlug || "",
          difficulty: question.difficulty || "",
          patterns: PatternUtils.getPatterns(question.topicTags || []),
        };
      });

      await chrome.storage.local.set({
        [HUB_STORAGE_KEYS.questionCache]: {
          fetchedAt: Date.now(),
          byId,
        },
      });

      return byId;
    } catch (error) {
      // A stale mapping is still useful when LeetCode is rate limiting.
      if (cached && cached.byId) {
        return cached.byId;
      }
      throw error;
    }
  }

  /**
   * Turn a PascalCase folder suffix into a readable title.
   */
  humanizeFolderName(name) {
    return String(name || "")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .trim();
  }

  /**
   * Render the pattern mastery list from a catalog.
   *
   * @param {Object|null} catalog - Pattern catalog to display
   */
  renderPatternMastery(catalog) {
    DOM.patternMasteryList.replaceChildren();

    if (!catalog || !Array.isArray(catalog.problems) || catalog.problems.length === 0) {
      DOM.patternMasteryCount.textContent = "0 solved";
      DOM.patternMasteryEmpty.style.display = "block";
      DOM.patternMasteryEmpty.textContent = this.catalogError
        ? "Could not load your repository. Check the GitHub connection and sync again."
        : "Sync your repository to see which DSA patterns you have covered.";

      if (catalog) {
        this.updatePatternMasteryMeta(catalog);
      } else {
        this.setPatternMasteryMeta("");
      }
      return;
    }

    DOM.patternMasteryEmpty.style.display = "none";
    DOM.patternMasteryCount.textContent = `${catalog.problems.length} solved`;

    const counts = catalog.counts || {};
    const canonicalOrder = new Map(
      PatternUtils.PATTERNS.map((pattern, index) => [pattern, index])
    );

    const rows = PatternUtils.PATTERNS.map((pattern) => ({
      pattern,
      count: Number(counts[pattern]) || 0,
    }))
      .filter((row) => row.count > 0)
      .sort(
        (a, b) =>
          b.count - a.count ||
          canonicalOrder.get(a.pattern) - canonicalOrder.get(b.pattern)
      );

    if (rows.length === 0) {
      DOM.patternMasteryEmpty.style.display = "block";
      DOM.patternMasteryEmpty.textContent =
        "No pattern coverage found in this repository yet.";
      this.updatePatternMasteryMeta(catalog);
      return;
    }

    const maxCount = Math.max(...rows.map((row) => row.count), 1);

    rows.forEach((row) => {
      const wrapper = document.createElement("div");
      wrapper.className = "pattern-row";

      const header = document.createElement("div");
      header.className = "pattern-row-header";

      const name = document.createElement("span");
      name.className = "pattern-name";
      name.textContent = row.pattern;

      const count = document.createElement("span");
      count.className = "pattern-count";
      count.textContent = `${row.count} solved`;

      header.append(name, count);

      const track = document.createElement("div");
      track.className = "pattern-track";
      track.setAttribute("role", "progressbar");
      track.setAttribute("aria-label", `${row.pattern} mastery`);
      track.setAttribute("aria-valuemin", "0");
      track.setAttribute("aria-valuemax", String(maxCount));
      track.setAttribute("aria-valuenow", String(row.count));

      const fill = document.createElement("div");
      fill.className = "pattern-fill";
      fill.style.width = `${Math.max(
        4,
        Math.round((row.count / maxCount) * 100)
      )}%`;
      track.appendChild(fill);

      wrapper.append(header, track);
      DOM.patternMasteryList.appendChild(wrapper);
    });

    this.updatePatternMasteryMeta(catalog);
  }

  /**
   * Update the small "last updated" line under pattern mastery.
   */
  updatePatternMasteryMeta(catalog) {
    if (!catalog || !catalog.computedAt) {
      this.setPatternMasteryMeta("");
      return;
    }

    const coveredPatterns = Object.values(catalog.counts || {}).filter(
      (count) => Number(count) > 0
    ).length;
    const coverage = `${coveredPatterns} pattern${
      coveredPatterns === 1 ? "" : "s"
    } covered`;

    this.setPatternMasteryMeta(
      `Updated ${this.formatRelativeTime(catalog.computedAt)} · ${coverage}`
    );
  }

  /**
   * Set the pattern mastery meta line.
   */
  setPatternMasteryMeta(message) {
    DOM.patternMasteryMeta.textContent = message || "";
  }

  /**
   * Format a timestamp as a short relative time string.
   */
  formatRelativeTime(timestamp) {
    const diff = Date.now() - Number(timestamp);

    if (diff < 60 * 1000) {
      return "just now";
    }
    if (diff < 60 * 60 * 1000) {
      const minutes = Math.max(1, Math.floor(diff / (60 * 1000)));
      return `${minutes}m ago`;
    }
    if (diff < DAY_IN_MS) {
      const hours = Math.floor(diff / (60 * 60 * 1000));
      return `${hours}h ago`;
    }

    return new Date(timestamp).toLocaleDateString();
  }

  /**
   * Load the review queue from storage and normalize older entries.
   */
  async loadReviewQueue() {
    try {
      const result = await chrome.storage.local.get(
        HUB_STORAGE_KEYS.reviewQueue
      );
      const stored = result[HUB_STORAGE_KEYS.reviewQueue];
      const seen = new Set();

      this.reviewQueue = Array.isArray(stored)
        ? stored
            .map((item) => this.normalizeReviewItem(item))
            .filter((item) => {
              if (!item || seen.has(item.id)) {
                return false;
              }
              seen.add(item.id);
              return true;
            })
        : [];
    } catch (error) {
      this.reviewQueue = [];
    }
  }

  /**
   * Normalize a stored review item so older or hand-edited data stays usable.
   */
  normalizeReviewItem(rawItem) {
    if (!rawItem || rawItem.id == null) {
      return null;
    }

    const id = String(rawItem.id);
    const addedAt = Number(rawItem.addedAt) || Date.now();
    const dueAt = Number(rawItem.dueAt) || addedAt;
    const reviewCount = Number(rawItem.reviewCount);

    return {
      id,
      title:
        typeof rawItem.title === "string" && rawItem.title.trim()
          ? rawItem.title
          : `Problem ${id}`,
      titleSlug:
        typeof rawItem.titleSlug === "string" ? rawItem.titleSlug : "",
      difficulty:
        typeof rawItem.difficulty === "string" ? rawItem.difficulty : "",
      patterns: Array.isArray(rawItem.patterns)
        ? rawItem.patterns.filter((pattern) => typeof pattern === "string")
        : [],
      addedAt,
      dueAt,
      reviewCount:
        Number.isFinite(reviewCount) && reviewCount >= 0 ? reviewCount : 0,
      lastReviewedAt: Number(rawItem.lastReviewedAt) || null,
    };
  }

  /**
   * Persist the current review queue.
   */
  async saveReviewQueue() {
    try {
      await chrome.storage.local.set({
        [HUB_STORAGE_KEYS.reviewQueue]: this.reviewQueue,
      });
    } catch (error) {
      // Leave the in-memory queue intact so the popup remains usable.
    }
  }

  /**
   * Render the spaced-repetition queue, due items first.
   */
  renderReviewQueue() {
    DOM.reviewList.replaceChildren();

    const now = Date.now();
    const dueCount = this.reviewQueue.filter(
      (item) => (item.dueAt || 0) <= now
    ).length;

    DOM.reviewBadge.textContent =
      dueCount > 0 ? `${dueCount} due` : `${this.reviewQueue.length} queued`;

    DOM.reviewEmpty.style.display =
      this.reviewQueue.length === 0 ? "block" : "none";

    const sortedQueue = [...this.reviewQueue].sort(
      (a, b) => (a.dueAt || 0) - (b.dueAt || 0)
    );

    sortedQueue.forEach((item) => {
      DOM.reviewList.appendChild(this.buildReviewItem(item, now));
    });
  }

  /**
   * Build one review queue row.
   *
   * @param {Object} item - Review queue item
   * @param {number} now - Current timestamp, shared by the whole render
   * @returns {HTMLElement} List item
   */
  buildReviewItem(item, now) {
    const catalogProblem = this.findCatalogProblem(item.id);
    const title = catalogProblem?.title || item.title;
    const titleSlug = catalogProblem?.titleSlug || item.titleSlug;
    const difficulty = catalogProblem?.difficulty || item.difficulty;
    const patterns = catalogProblem?.patterns || item.patterns;

    const listItem = document.createElement("li");
    listItem.className = "review-item";

    const main = document.createElement("div");
    main.className = "review-item-main";

    const titleElement = document.createElement(titleSlug ? "a" : "div");
    titleElement.className = "review-item-title";
    titleElement.textContent = `#${item.id} ${title}`;

    if (titleSlug) {
      titleElement.href = `https://leetcode.com/problems/${titleSlug}/`;
      titleElement.target = "_blank";
      titleElement.rel = "noreferrer";
    }

    const meta = document.createElement("div");
    meta.className = "review-item-meta";

    if (difficulty) {
      const difficultyLabel = document.createElement("span");
      difficultyLabel.textContent = difficulty;
      meta.appendChild(difficultyLabel);
    }

    if (Array.isArray(patterns) && patterns.length > 0) {
      const patternLabel = document.createElement("span");
      patternLabel.textContent = patterns.slice(0, 2).join(" · ");
      meta.appendChild(patternLabel);
    }

    const isDue = (item.dueAt || 0) <= now;
    const dueLabel = document.createElement("span");
    dueLabel.className = `review-item-due${isDue ? " is-due" : ""}`;
    dueLabel.textContent = this.formatDueLabel(item.dueAt, now);
    meta.appendChild(dueLabel);

    main.append(titleElement, meta);

    const actions = document.createElement("div");
    actions.className = "review-actions";

    const reviewedButton = document.createElement("button");
    reviewedButton.type = "button";
    reviewedButton.className = "review-action reviewed";
    reviewedButton.dataset.action = "review";
    reviewedButton.dataset.id = item.id;
    reviewedButton.textContent = "Reviewed";
    reviewedButton.title = "Schedule the next repetition";

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "review-action remove";
    removeButton.dataset.action = "remove";
    removeButton.dataset.id = item.id;
    removeButton.textContent = "Remove";
    removeButton.title = "Remove from the review queue";

    actions.append(reviewedButton, removeButton);
    listItem.append(main, actions);

    return listItem;
  }

  /**
   * Human-readable due label for a review item.
   */
  formatDueLabel(dueAt, now = Date.now()) {
    if (!dueAt) {
      return "Due now";
    }

    const diff = dueAt - now;
    if (diff <= 0) {
      return "Due now";
    }

    const days = Math.ceil(diff / DAY_IN_MS);
    if (days <= 1) {
      return "Due tomorrow";
    }
    if (days < 7) {
      return `Due in ${days} days`;
    }

    return `Due ${new Date(dueAt).toLocaleDateString()}`;
  }

  /**
   * Populate the problem picker with solved problems not already queued.
   */
  populateReviewPicker() {
    const select = DOM.reviewProblemSelect;
    const previousSelection = select.value;
    const queuedIds = new Set(this.reviewQueue.map((item) => item.id));

    select.replaceChildren();

    const problems = (this.solvedCatalog?.problems || [])
      .filter((problem) => !queuedIds.has(String(problem.id)))
      // Most recently numbered problems first, so the newest solve is easy to find.
      .sort((a, b) => Number(b.id) - Number(a.id));

    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent =
      problems.length > 0
        ? "Select a solved problem…"
        : "No solved problems available";
    select.appendChild(placeholder);

    problems.forEach((problem) => {
      const option = document.createElement("option");
      option.value = String(problem.id);
      option.textContent = `#${problem.id} ${problem.title}${
        problem.difficulty ? ` · ${problem.difficulty}` : ""
      }`;
      select.appendChild(option);
    });

    if (problems.some((problem) => String(problem.id) === previousSelection)) {
      select.value = previousSelection;
    }

    select.disabled = problems.length === 0;
    this.updateReviewAddButton();
  }

  /**
   * Enable the Add button only when a problem is selected.
   */
  updateReviewAddButton() {
    DOM.reviewAddButton.disabled =
      DOM.reviewProblemSelect.disabled || !DOM.reviewProblemSelect.value;
  }

  /**
   * Add the selected solved problem to the review queue.
   */
  async addSelectedProblem() {
    const problemId = DOM.reviewProblemSelect.value;
    if (!problemId) {
      return;
    }

    const alreadyQueued = this.reviewQueue.some(
      (item) => item.id === String(problemId)
    );
    if (alreadyQueued) {
      return;
    }

    const problem = this.findCatalogProblem(problemId);
    const now = Date.now();

    this.reviewQueue.push({
      id: String(problemId),
      title: problem?.title || `Problem ${problemId}`,
      titleSlug: problem?.titleSlug || "",
      difficulty: problem?.difficulty || "",
      patterns: Array.isArray(problem?.patterns) ? [...problem.patterns] : [],
      addedAt: now,
      dueAt: now,
      reviewCount: 0,
      lastReviewedAt: null,
    });

    await this.saveReviewQueue();
    this.renderReviewQueue();
    this.populateReviewPicker();
  }

  /**
   * Find a solved problem in the current catalog.
   */
  findCatalogProblem(problemId) {
    return (
      (this.solvedCatalog?.problems || []).find(
        (problem) => String(problem.id) === String(problemId)
      ) || null
    );
  }

  /**
   * Mark a review item as reviewed and schedule its next repetition.
   * Intervals grow from one day up to one month.
   */
  async markReviewed(problemId) {
    const item = this.reviewQueue.find(
      (entry) => entry.id === String(problemId)
    );
    if (!item) {
      return;
    }

    const intervalIndex = Math.min(
      item.reviewCount,
      REVIEW_INTERVALS_DAYS.length - 1
    );
    const intervalDays = REVIEW_INTERVALS_DAYS[intervalIndex];

    item.reviewCount += 1;
    item.lastReviewedAt = Date.now();
    item.dueAt = item.lastReviewedAt + intervalDays * DAY_IN_MS;

    await this.saveReviewQueue();
    this.renderReviewQueue();
  }

  /**
   * Remove a problem from the review queue (unmark for revision).
   */
  async unmarkProblem(problemId) {
    const nextQueue = this.reviewQueue.filter(
      (item) => item.id !== String(problemId)
    );

    if (nextQueue.length === this.reviewQueue.length) {
      return;
    }

    this.reviewQueue = nextQueue;
    await this.saveReviewQueue();
    this.renderReviewQueue();
    this.populateReviewPicker();
  }

  /**
   * Toggle the setting for syncing old problems that were solved before extension installation.
   * Provides backward compatibility for existing LeetCode solutions.
   */
  toggleSyncOldProblemsSetting() {
    chrome.storage.local.get("leetcode_tracker_sync_old_problems", (result) => {
      const syncOldProblems =
        result.leetcode_tracker_sync_old_problems !== undefined
          ? result.leetcode_tracker_sync_old_problems
          : false;

      chrome.storage.local.set({
        leetcode_tracker_sync_old_problems: !syncOldProblems,
      });

      this.initializeSetting();
    });
  }

  /**
   * Toggle the code submission setting with dependent setting management.
   * When disabled, automatically disables multiple submissions and comments
   * to maintain logical consistency.
   *
   * Algorithm:
   * 1. Get current code submit setting state
   * 2. Invert the setting value
   * 3. If disabling code submit, also disable dependent features
   * 4. Update storage and refresh UI
   */
  toggleCodeSubmitSetting() {
    chrome.storage.local.get("leetcode_tracker_code_submit", (result) => {
      const codeSubmit = result.leetcode_tracker_code_submit;
      chrome.storage.local.set({
        leetcode_tracker_code_submit: !codeSubmit,
      });

      // Disable dependent settings when code submit is disabled
      if (!codeSubmit) {
        chrome.storage.local.set({
          leetcode_tracker_sync_multiple_submission: false,
          leetcode_tracker_comment_submission: false,
        });
      }

      this.initializeSetting();
    });
  }

  /**
   * Toggle multiple submission synchronization with dependency management.
   * Handles complex interdependencies between settings to prevent invalid states.
   *
   * Settings Dependencies:
   * - When enabling: Disables code submit to prevent conflicts
   * - When disabling: Disables comment submission (requires multiple submissions)
   */
  toggleSyncMultipleSubmissionSetting() {
    chrome.storage.local.get(
      "leetcode_tracker_sync_multiple_submission",
      (result) => {
        const isSync = result.leetcode_tracker_sync_multiple_submission;
        chrome.storage.local.set({
          leetcode_tracker_sync_multiple_submission: !isSync,
        });

        if (!isSync) {
          // Enabling multiple submissions - disable conflicting settings
          chrome.storage.local.set({
            leetcode_tracker_code_submit: false,
          });
        } else {
          // Disabling multiple submissions - disable dependent settings
          chrome.storage.local.set({
            leetcode_tracker_comment_submission: false,
          });
        }

        this.initializeSetting();
      }
    );
  }

  /**
   * Toggle comment submission setting with prerequisite validation.
   * Comments require multiple submission mode, so enabling comments
   * automatically configures the required dependencies.
   */
  toggleCommentSubmissionSetting() {
    chrome.storage.local.get(
      "leetcode_tracker_comment_submission",
      (result) => {
        const isCommentEnabled = result.leetcode_tracker_comment_submission;
        chrome.storage.local.set({
          leetcode_tracker_comment_submission: !isCommentEnabled,
        });

        if (!isCommentEnabled) {
          // Enabling comments requires multiple submissions
          chrome.storage.local.set({
            leetcode_tracker_code_submit: false,
            leetcode_tracker_sync_multiple_submission: true,
          });
        }

        this.initializeSetting();
      }
    );
  }

  /**
   * Set up all event listeners for the popup interface.
   * Includes DOM event handlers and Chrome extension message listeners.
   */
  initializeEventListeners() {
    document.addEventListener("DOMContentLoaded", this.setupLinks.bind(this));
    DOM.authenticateButton.addEventListener(
      "click",
      this.handleAuthentication.bind(this)
    );
    DOM.hookButton.addEventListener("click", this.handleHookRepo.bind(this));
    DOM.unlinkButton.addEventListener("click", this.unlinkRepo.bind(this));
    DOM.logoutButton.addEventListener("click", this.logout.bind(this));
    DOM.changeAccountButton.addEventListener("click", this.logout.bind(this));
    DOM.checkboxCodeSubmitSetting.addEventListener(
      "click",
      this.toggleCodeSubmitSetting.bind(this)
    );
    DOM.checkboxSyncMultipleSubmissions.addEventListener(
      "click",
      this.toggleSyncMultipleSubmissionSetting.bind(this)
    );
    DOM.checkboxCommentSubmission.addEventListener(
      "click",
      this.toggleCommentSubmissionSetting.bind(this)
    );
    DOM.syncButton.addEventListener("click", this.startManualSync.bind(this));

    // Listen for statistics updates from background script
    chrome.runtime.onMessage.addListener((message) => {
      if (message.type === "statsUpdate") {
        const stats = message.data || {};
        const signature = `${stats.easy}:${stats.medium}:${stats.hard}`;
        const statsChanged =
          this.lastStatsSignature !== null &&
          signature !== this.lastStatsSignature;

        this.lastStatsSignature = signature;
        this.updateStatsDisplay(stats);

        // A real counter change means a solution was accepted, so pattern
        // coverage may have changed too. The initial recalculation is skipped
        // because initializeDsaHub already refreshes the catalog.
        if (statsChanged) {
          this.refreshCatalogIfNeeded(this.solvedCatalog, {
            force: true,
          }).catch(() => {});
        }
      }
    });
  }

  /**
   * Initiate manual synchronization of all solved problems.
   * Updates UI to show progress and sends sync command to background script.
   *
   * Algorithm:
   * 1. Disable sync button to prevent multiple concurrent syncs
   * 2. Replace button content with animated loading indicator
   * 3. Inject CSS animation for loading spinner
   * 4. Send sync message to background script
   * 5. Update sync status display
   */
  startManualSync() {
    DOM.syncButton.disabled = true;
    DOM.syncButton.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" class="spin" viewBox="0 0 16 16"><path d="M11.534 7h3.932a.25.25 0 0 1 .192.41l-1.966 2.36a.25.25 0 0 1-.384 0l-1.966-2.36a.25.25 0 0 1 .192-.41zm-11 2h3.932a.25.25 0 0 0 .192-.41L2.692 6.23a.25.25 0 0 0-.384 0L.342 8.59A.25.25 0 0 0 .534 9z"/><path fill-rule="evenodd" d="M8 3c-1.552 0-2.94.707-3.857 1.818a.5.5 0 1 1-.771-.636A6.002 6.002 0 0 1 13.917 7H12.9A5.002 5.002 0 0 0 8 3zM3.1 9a5.002 5.002 0 0 0 8.757 2.182.5.5 0 1 1 .771.636A6.002 6.002 0 0 1 2.083 9H3.1z"/></svg><span style="margin-left: 5px">Syncing...</span>';

    // Inject CSS animation for loading spinner
    const style = document.createElement("style");
    style.textContent = `
  .spin {
    animation: spin 1.5s linear infinite;
  }
  @keyframes spin {
    0% { transform: rotate(0deg); }
    100% { transform: rotate(360deg); }
  }
`;
    document.head.appendChild(style);

    chrome.runtime.sendMessage({ type: "syncSolvedProblems" });

    this.updateSyncStatus();
  }

  /**
   * Update the synchronization status display with current progress and results.
   * Monitors background sync process and updates UI accordingly.
   *
   * Algorithm:
   * 1. Fetch sync status data from Chrome storage
   * 2. Update button state based on sync progress
   * 3. Display appropriate status message and styling
   * 4. Show formatted timestamp of last sync operation
   * 5. Handle error cases and edge states gracefully
   */
  async updateSyncStatus() {
    try {
      const result = await chrome.storage.local.get([
        "leetcode_tracker_sync_in_progress",
        "leetcode_tracker_last_sync_status",
        "leetcode_tracker_last_sync_message",
        "leetcode_tracker_last_sync_date",
      ]);

      const inProgress = result.leetcode_tracker_sync_in_progress || false;
      const lastStatus = result.leetcode_tracker_last_sync_status || "";
      const lastMessage = result.leetcode_tracker_last_sync_message || "";
      const lastDate = result.leetcode_tracker_last_sync_date
        ? new Date(result.leetcode_tracker_last_sync_date)
        : null;

      if (inProgress) {
        DOM.syncButton.disabled = true;
        DOM.syncButton.innerHTML =
          '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" class="spin" viewBox="0 0 16 16"><path d="M11.534 7h3.932a.25.25 0 0 1 .192.41l-1.966 2.36a.25.25 0 0 1-.384 0l-1.966-2.36a.25.25 0 0 1 .192-.41zm-11 2h3.932a.25.25 0 0 0 .192-.41L2.692 6.23a.25.25 0 0 0-.384 0L.342 8.59A.25.25 0 0 0 .534 9z"/><path fill-rule="evenodd" d="M8 3c-1.552 0-2.94.707-3.857 1.818a.5.5 0 1 1-.771-.636A6.002 6.002 0 0 1 13.917 7H12.9A5.002 5.002 0 0 0 8 3zM3.1 9a5.002 5.002 0 0 0 8.757 2.182.5.5 0 1 1 .771.636A6.002 6.002 0 0 1 2.083 9H3.1z"/></svg><span style="margin-left: 5px">Syncing...</span>';
        DOM.syncStatus.textContent = "Synchronization in progress...";
      } else {
        DOM.syncButton.disabled = false;
        DOM.syncButton.innerHTML =
          '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16"><path d="M11.534 7h3.932a.25.25 0 0 1 .192.41l-1.966 2.36a.25.25 0 0 1-.384 0l-1.966-2.36a.25.25 0 0 1 .192-.41zm-11 2h3.932a.25.25 0 0 0 .192-.41L2.692 6.23a.25.25 0 0 0-.384 0L.342 8.59A.25.25 0 0 0 .534 9z"/><path fill-rule="evenodd" d="M8 3c-1.552 0-2.94.707-3.857 1.818a.5.5 0 1 1-.771-.636A6.002 6.002 0 0 1 13.917 7H12.9A5.002 5.002 0 0 0 8 3zM3.1 9a5.002 5.002 0 0 0 8.757 2.182.5.5 0 1 1 .771.636A6.002 6.002 0 0 1 2.083 9H3.1z"/></svg><span style="margin-left: 5px">Sync</span>';

        // Update status message based on last sync result
        if (lastStatus === "success") {
          DOM.syncStatus.textContent = "Last sync: Successful";
          DOM.syncStatus.className = "text-success";
        } else if (lastStatus === "failed") {
          DOM.syncStatus.textContent = "Last sync: Failed";
          DOM.syncStatus.className = "text-danger";

          if (lastMessage) {
            DOM.syncStatus.textContent = `Last sync: Failed - ${lastMessage}`;
          }
        } else if (!lastStatus) {
          DOM.syncStatus.textContent = "No synchronization performed yet";
          DOM.syncStatus.className = "text-muted";
        }
      }

      // Display formatted timestamp
      if (lastDate) {
        const formattedDate = this.formatDate(lastDate);
        DOM.syncTime.textContent = `${formattedDate}`;
        DOM.syncTime.className = "text-muted";
      } else {
        DOM.syncTime.textContent = "";
      }
    } catch (error) {
      // Handle errors silently to prevent popup disruption
    }
  }

  /**
   * Format a date object into a human-readable relative time string.
   * Provides intuitive time descriptions (e.g., "2 minutes ago", "Just now").
   *
   * @param {Date} date - The date to format
   * @returns {string} Human-readable relative time string
   */
  formatDate(date) {
    if (!date) return "";

    const now = new Date();
    const diffMs = now - date;
    const diffSeconds = Math.floor(diffMs / 1000);

    if (diffSeconds < 60) {
      return "Just now";
    } else if (diffSeconds < 3600) {
      const minutes = Math.floor(diffSeconds / 60);
      return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
    } else if (diffSeconds < 86400) {
      const hours = Math.floor(diffSeconds / 3600);
      return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
    } else {
      return date.toLocaleString();
    }
  }

  /**
   * Configure external links to open in new tabs.
   * Prevents navigation away from the popup interface.
   */
  setupLinks() {
    document.querySelectorAll("a.link").forEach((link) => {
      link.onclick = () => chrome.tabs.create({ active: true, url: link.href });
    });
  }

  /**
   * Check the current authentication status and display appropriate UI state.
   * Determines which section of the popup should be visible based on user progress.
   *
   * State Machine:
   * - No token/username → Show authentication section
   * - Has token but no repo → Show repository setup section
   * - Fully configured → Show main authenticated interface
   */
  async checkAuthStatus() {
    const result = await chrome.storage.local.get([
      "leetcode_tracker_token",
      "leetcode_tracker_username",
      "leetcode_tracker_mode",
      "leetcode_tracker_repo",
    ]);

    if (!result.leetcode_tracker_token || !result.leetcode_tracker_username) {
      DOM.authenticate.style.display = "block";
    } else if (!result.leetcode_tracker_repo || !result.leetcode_tracker_mode) {
      DOM.hookRepo.style.display = "block";
    } else {
      DOM.authenticated.style.display = "block";
    }

    this.updateUserInfos();
  }

  /**
   * Log out the user by clearing all stored data and resetting UI state.
   * Provides complete cleanup for account switching or privacy.
   */
  async logout() {
    try {
      await chrome.storage.local.clear();

      DOM.authenticate.style.display = "block";
      DOM.hookRepo.style.display = "none";
      DOM.authenticated.style.display = "none";
    } catch (error) {
      // Handle logout errors gracefully
    }
  }

  /**
   * Update the user information display with current GitHub username and repository.
   * Constructs the repository link for easy access to the GitHub repository.
   */
  async updateUserInfos() {
    const { leetcode_tracker_repo, leetcode_tracker_username, leetcode_tracker_subfolder } =
      await chrome.storage.local.get([
        "leetcode_tracker_repo",
        "leetcode_tracker_username",
        "leetcode_tracker_subfolder",
      ]);
    if (leetcode_tracker_repo) {
      DOM.repositoryName.textContent = leetcode_tracker_subfolder
        ? `${leetcode_tracker_repo} / ${leetcode_tracker_subfolder}`
        : leetcode_tracker_repo;
    }
    if (leetcode_tracker_username) {
      DOM.githubUsername.textContent = leetcode_tracker_username;
    }
    if (leetcode_tracker_username && leetcode_tracker_repo) {
      const subfolderSegment = leetcode_tracker_subfolder
        ? `/tree/main/${leetcode_tracker_subfolder}`
        : "";
      DOM.repositoryLink.href = `https://github.com/${leetcode_tracker_username}/${leetcode_tracker_repo}${subfolderSegment}`;
    }
  }

  /**
   * Initialize the statistics display by requesting current data from background script.
   * Shows loading state while fetching and updates display when data arrives.
   */
  async initializeStats() {
    try {
      this.startLoading();

      const initialStats = await this.getInitialStats();
      if (initialStats) {
        this.updateStatsDisplay(initialStats);
      }
    } catch (error) {
      // Handle stats loading errors gracefully
    }
  }

  /**
   * Request initial statistics data from the background script.
   * Uses Chrome messaging API to communicate with background processes.
   *
   * @returns {Promise<Object>} Promise resolving to statistics object
   */
  getInitialStats() {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { type: "requestInitialStats" },
        (response) => {
          resolve(response);
        }
      );
    });
  }

  /**
   * Update the statistics display with new data from background script.
   * Handles both initial load and real-time updates during synchronization.
   *
   * @param {Object} stats - Statistics object with easy, medium, hard counts
   */
  updateStatsDisplay(stats) {
    if (!stats) return;

    this.stopLoading();

    Object.keys(DOM.stats).forEach((key) => {
      if (DOM.stats[key]) {
        DOM.stats[key].textContent = stats[key] || 0;
      }
    });
  }

  /**
   * Show loading animation for statistics section.
   * Provides visual feedback during data fetching.
   */
  startLoading() {
    document.getElementById("loading-container").style.display = "flex";
    document.getElementById("stats").classList.add("loading");
  }

  /**
   * Hide loading animation and show statistics content.
   * Called when data loading completes successfully.
   */
  stopLoading() {
    document.getElementById("loading-container").style.display = "none";
    document.getElementById("stats").classList.remove("loading");
  }

  /**
   * Handle GitHub authentication by opening OAuth flow in new tab.
   * Constructs proper OAuth URL with required parameters and scopes.
   */
  async handleAuthentication() {
    try {
      const data = await chrome.runtime.sendMessage({ type: "getDataConfig" });
      const url = `${data.URL}?client_id=${data.CLIENT_ID}&redirect_uri${
        data.REDIRECT_URL
      }&scope=${data.SCOPES.join(" ")}`;
      chrome.tabs.create({ url, active: true });
    } catch (error) {
      // Handle authentication errors gracefully
    }
  }

  /**
   * Handle repository setup and validation process.
   * Validates user input and attempts to link the specified repository.
   */
  async handleHookRepo() {
    const repositoryName = DOM.repoName.value;
    DOM.repoNameError.textContent = "";

    if (!repositoryName) {
      DOM.repoNameError.textContent = "Please enter a repository name";
      return;
    }

    // Sanitize subfolder path
    let subfolderPath = (DOM.subfolderPath.value || "").trim();
    subfolderPath = subfolderPath.replace(/^\/+|\/+$/g, "");
    subfolderPath = subfolderPath.replace(/\/\/+/g, "/");

    try {
      const result = await chrome.storage.local.get([
        "leetcode_tracker_token",
        "leetcode_tracker_username",
      ]);

      if (result) {
        await this.linkRepo(result, repositoryName, subfolderPath);
      }
    } catch (error) {
      DOM.repoNameError.textContent =
        "An error occurred while linking the repository";
    }
  }

  /**
   * Link and validate a GitHub repository for synchronization.
   * Verifies repository exists and user has appropriate access permissions.
   *
   * Algorithm:
   * 1. Extract authentication data and repository name
   * 2. Get API configuration from background script
   * 3. Make authenticated request to GitHub API to verify repository
   * 4. Handle authentication errors by logging out user
   * 5. Store repository configuration on successful validation
   * 6. Update UI to show authenticated state
   *
   * @param {Object} githubAuthData - Authentication data with token and username
   * @param {string} repositoryName - Name of repository to link
   */
  async linkRepo(githubAuthData, repositoryName, subfolderPath = "") {
    const { leetcode_tracker_token, leetcode_tracker_username } =
      githubAuthData;
    const dataConfig = await chrome.runtime.sendMessage({
      type: "getDataConfig",
    });

    try {
      const response = await fetch(
        `${dataConfig.REPOSITORY_URL}${leetcode_tracker_username}/${repositoryName}`,
        {
          method: "GET",
          headers: {
            ...dataConfig.HEADERS,
            Authorization: `token ${leetcode_tracker_token}`,
          },
        }
      );

      const result = await response.json();

      if (!response.ok) {
        if (response.status === 401) {
          this.logout();
        }

        throw new Error(result.message);
      }

      await chrome.storage.local.set({
        leetcode_tracker_mode: "commit",
        leetcode_tracker_repo: repositoryName,
        leetcode_tracker_subfolder: subfolderPath,
      });

      DOM.hookRepo.style.display = "none";
      DOM.authenticated.style.display = "block";
    } catch (error) {
      DOM.repoNameError.textContent = error.message;
    }
  }

  /**
   * Unlink the current repository and return to repository setup state.
   * Allows users to change repositories without full logout.
   */
  async unlinkRepo() {
    try {
      await chrome.storage.local.remove([
        "leetcode_tracker_mode",
        "leetcode_tracker_repo",
        "leetcode_tracker_subfolder",
      ]);
      DOM.authenticated.style.display = "none";
      DOM.hookRepo.style.display = "block";
    } catch (error) {
      // Handle unlink errors gracefully
    }
  }
}

// Initialize the popup manager and check authentication status
const popupManager = new PopupManager();
popupManager.checkAuthStatus();
