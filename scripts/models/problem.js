import LanguageUtils from "../utils/language-utils.js";
import LeetCodeService from "../services/leetcode-service.js";
import {
  buildProblemFolderSlug,
  formatLegacyProblemFolderName,
} from "../utils/topic-index-utils.js";

export default class Problem {
  constructor() {
    this.slug = "";
    this.legacySlug = "";
    this.titleSlug = "";
    this.questionFrontendId = "";
    this.problemTitle = "";
    this.difficulty = "";
    this.description = "";
    this.topicTags = [];
    this.problemUrl = "";
    this.code = "";
    this.language = {};
    this.loadToken = 0;
    this.metadataLoaded = false;
    this.metadataPromise = null;
  }

  /**
   * Reload problem metadata for the current LeetCode page.
   * Resets slug/difficulty/description first so a submission that races ahead
   * of extraction never reuses the previous problem's stale metadata, then
   * returns a Promise that resolves once extraction completes (or times out).
   */
  loadProblemFromDOM() {
    this.slug = "";
    this.legacySlug = "";
    this.titleSlug = "";
    this.questionFrontendId = "";
    this.problemTitle = "";
    this.difficulty = "";
    this.description = "";
    this.topicTags = [];
    this.metadataLoaded = false;
    this.metadataPromise = null;

    const url = this.getDescriptionUrl();

    if (!url) {
      return Promise.resolve();
    }

    return this.extractProblemInfos(url);
  }

  async fetchGraphQLMetadata(titleSlug, expectedToken = this.loadToken, options = {}) {
    if (!titleSlug) {
      return null;
    }

    const leetcodeService = new LeetCodeService();
    const metadata = await leetcodeService.fetchQuestionMetadata(titleSlug, options);

    if (!metadata || expectedToken !== this.loadToken) {
      return null;
    }

    if (metadata.questionFrontendId) {
      this.questionFrontendId = metadata.questionFrontendId;
    }
    if (metadata.title) {
      this.problemTitle = metadata.title;
    }
    if (metadata.titleSlug) {
      this.titleSlug = metadata.titleSlug;
    }
    if (metadata.difficulty && !this.difficulty) {
      this.difficulty = metadata.difficulty;
    }
    if (Array.isArray(metadata.topicTags) && metadata.topicTags.length > 0) {
      this.topicTags = metadata.topicTags;
    }

    this.applyCanonicalFolderSlug();
    return metadata;
  }

  applyCanonicalFolderSlug() {
    if (!this.legacySlug && this.slug) {
      this.legacySlug = this.slug;
    }
    if (!this.questionFrontendId && this.slug) {
      const idMatch = this.slug.match(/^(\d+)-/);
      if (idMatch) {
        this.questionFrontendId = idMatch[1];
      }
    }
    if (this.questionFrontendId && this.titleSlug) {
      this.slug = buildProblemFolderSlug(
        this.questionFrontendId,
        this.titleSlug,
        this.slug
      );
    }
  }

  async ensureMetadata(options = {}) {
    if (!this.titleSlug) {
      this.getDescriptionUrl();
    }
    this.applyCanonicalFolderSlug();

    if (this.metadataLoaded || !this.titleSlug) {
      return null;
    }

    if (this.metadataPromise) {
      return this.metadataPromise;
    }

    const expectedToken = this.loadToken;
    const promise = (async () => {
      try {
        const metadata = await this.fetchGraphQLMetadata(
          this.titleSlug,
          expectedToken,
          options
        );
        if (metadata && expectedToken === this.loadToken) {
          this.metadataLoaded = true;
        }
        return metadata;
      } finally {
        if (this.metadataPromise === promise) {
          this.metadataPromise = null;
        }
      }
    })();

    this.metadataPromise = promise;
    return promise;
  }

  getDescriptionUrl() {
    const rawUrl = window?.location?.href || "";

    if (!rawUrl.includes("leetcode.com/problems/")) {
      return "";
    }

    let pathname = "";
    try {
      pathname = new URL(rawUrl).pathname;
    } catch (_) {
      pathname = rawUrl.replace(/^https?:\/\/[^/]+/i, "").split(/[?#]/)[0];
    }

    const match = pathname.match(/\/problems\/([^/?#]+)/i);
    const problemSlug = match ? match[1].trim() : "";
    if (!problemSlug) {
      return "";
    }

    this.titleSlug = problemSlug;
    this.problemUrl = `/problems/${problemSlug}/`;
    return `https://leetcode.com/problems/${problemSlug}/description/`;
  }

  extractLanguageFromDOM() {
    const language =
      JSON.parse(window.localStorage.getItem("global_lang")) ||
      document.querySelector("#headlessui-popover-button-\\:r1s\\: button")
        ?.textContent;

    this.language = LanguageUtils.getLanguageInfo(language);
  }

  extractCodeFromDOM() {
    const codeElements = document.querySelectorAll(
      `code.language-${this.language.langName}`
    );

    this.code = codeElements[codeElements.length - 1].textContent;
  }

  extractProblemInfos(url) {
    const token = ++this.loadToken;

    return new Promise((resolve) => {
      const iframe = document.createElement("iframe");

      // Invisible iframe
      iframe.style.position = "absolute";
      iframe.style.width = "0";
      iframe.style.height = "0";
      iframe.style.border = "none";
      iframe.style.opacity = "0";
      iframe.style.pointerEvents = "none";

      iframe.src = url;

      const cleanup = (observer) => {
        observer.disconnect();
        if (document.body.contains(iframe)) {
          document.body.removeChild(iframe);
        }
        resolve();
      };

      // Observer to retrieve data from the iframe
      iframe.onload = () => {
        const iframeDocument =
          iframe.contentDocument || iframe.contentWindow.document;

        const observer = new MutationObserver((mutations, obs) => {
          if (token !== this.loadToken) {
            cleanup(obs);
            return;
          }

          // Extract data from the iframe
          this.extractDifficultyFromDOM(iframeDocument);
          this.extractDescriptionFromDOM(iframeDocument);
          this.extractSlugFromDOM(iframeDocument);

          // If all data is extracted, stop the observer
          if (this.difficulty && this.description && this.slug) {
            cleanup(obs);
          }
        });

        observer.observe(document.body, {
          childList: true,
          subtree: true,
        });

        // Stop the observer after 3 seconds and remove the iframe
        setTimeout(() => cleanup(observer), 3000);
      };

      document.body.appendChild(iframe);
    });
  }

  async extractSlugFromDOM(iframeContent) {
    const problemNameSelector = iframeContent.querySelector(
      `a[href='${this.problemUrl}']`
    );

    if (problemNameSelector) {
      const rawText = problemNameSelector.textContent || "";
      const idTitleMatch = rawText.trim().match(/^(\d+)\.\s*(.+)$/);
      if (idTitleMatch) {
        if (!this.questionFrontendId) {
          this.questionFrontendId = idTitleMatch[1];
        }
        if (!this.problemTitle) {
          this.problemTitle = idTitleMatch[2].trim();
        }
      }
      this.slug = this.formatProblemName(rawText);
      this.legacySlug = this.slug;
    }
  }

  async extractDifficultyFromDOM(iframeDocument) {
    const easy = iframeDocument.querySelector("div.text-difficulty-easy");
    const medium = iframeDocument.querySelector("div.text-difficulty-medium");
    const hard = iframeDocument.querySelector("div.text-difficulty-hard");

    if (easy) {
      this.difficulty = "easy";
    } else if (medium) {
      this.difficulty = "medium";
    } else if (hard) {
      this.difficulty = "hard";
    } else {
      this.difficulty = "";
    }
  }

  async extractDescriptionFromDOM(iframeDocument) {
    const problemDescription = iframeDocument.querySelector(
      'div[data-track-load="description_content"]'
    );
    if (problemDescription) {
      this.description = problemDescription.textContent;
    }
  }

  formatProblemName(problemName) {
    return formatLegacyProblemFolderName(problemName);
  }
}
