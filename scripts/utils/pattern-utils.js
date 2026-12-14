/**
 * Maps LeetCode topic tags onto the DSA patterns used in generated READMEs.
 *
 * LeetCode tags are granular ("Monotonic Stack", "Heap (Priority Queue)"),
 * while a README benefits from a small, stable vocabulary. Every tag is
 * reduced to a normalized key, looked up explicitly, and only then matched
 * against a handful of keyword rules for tags LeetCode adds over time.
 */

const PATTERN_NAMES = Object.freeze([
  "Arrays",
  "Two-Pointers",
  "Sliding-Window",
  "Binary-Search",
  "Stack",
  "Linked-List",
  "Trees",
  "Graphs",
  "Dynamic-Programming",
  "Backtracking",
  "Heap",
  "Greedy",
  "Math",
  "Misc",
]);

/**
 * Explicit tag mappings, keyed by the normalized topic name.
 * Normalization lowercases, expands "&" and strips punctuation.
 */
const TOPIC_PATTERN_MAP = Object.freeze({
  // Arrays and array-adjacent techniques
  array: "Arrays",
  matrix: "Arrays",
  "prefix sum": "Arrays",
  "hash table": "Arrays",
  "hash function": "Arrays",
  sorting: "Arrays",
  "counting sort": "Arrays",
  "bucket sort": "Arrays",
  "radix sort": "Arrays",
  "merge sort": "Arrays",
  "quick sort": "Arrays",
  "suffix array": "Arrays",
  "rolling hash": "Arrays",
  "line sweep": "Arrays",
  string: "Arrays",
  "string matching": "Arrays",

  // Two pointers / windows
  "two pointers": "Two-Pointers",
  "sliding window": "Sliding-Window",
  "monotonic queue": "Sliding-Window",

  // Search
  "binary search": "Binary-Search",
  "ternary search": "Binary-Search",

  // Stack
  stack: "Stack",
  "monotonic stack": "Stack",

  // Linked list
  "linked list": "Linked-List",
  "doubly linked list": "Linked-List",

  // Trees
  tree: "Trees",
  "binary tree": "Trees",
  "binary search tree": "Trees",
  "n ary tree": "Trees",
  trie: "Trees",
  "segment tree": "Trees",
  "binary indexed tree": "Trees",
  "fenwick tree": "Trees",
  "depth first search": "Trees",
  dfs: "Trees",

  // Graphs
  graph: "Graphs",
  "union find": "Graphs",
  "disjoint set union": "Graphs",
  "topological sort": "Graphs",
  "breadth first search": "Graphs",
  bfs: "Graphs",
  "minimum spanning tree": "Graphs",
  "shortest path": "Graphs",
  "strongly connected component": "Graphs",
  "biconnected component": "Graphs",
  "eulerian circuit": "Graphs",
  "minimum cut": "Graphs",
  bridges: "Graphs",

  // Dynamic programming
  "dynamic programming": "Dynamic-Programming",
  memoization: "Dynamic-Programming",
  bitmask: "Dynamic-Programming",
  "bitmask dynamic programming": "Dynamic-Programming",

  // Backtracking
  backtracking: "Backtracking",
  recursion: "Backtracking",

  // Heap
  heap: "Heap",
  "heap priority queue": "Heap",
  "priority queue": "Heap",
  quickselect: "Heap",

  // Greedy
  greedy: "Greedy",

  // Math
  math: "Math",
  "number theory": "Math",
  geometry: "Math",
  combinatorics: "Math",
  "probability and statistics": "Math",
  "bit manipulation": "Math",
  "game theory": "Math",
  randomized: "Math",
  "linear algebra": "Math",
  brainteaser: "Math",
  fft: "Math",
  "fast fourier transform": "Math",

  // Explicitly miscellaneous tags
  design: "Misc",
  database: "Misc",
  shell: "Misc",
  concurrency: "Misc",
  interactive: "Misc",
  "data stream": "Misc",
  iterator: "Misc",
  queue: "Misc",
  simulation: "Misc",
  "divide and conquer": "Misc",
});

/**
 * Keyword fallbacks for tags without an explicit entry. Order matters: more
 * specific concepts are checked before the broad "array"/"string" rules.
 */
const FALLBACK_RULES = Object.freeze([
  ["linked list", "Linked-List"],
  ["tree", "Trees"],
  ["trie", "Trees"],
  ["graph", "Graphs"],
  ["union find", "Graphs"],
  ["topological", "Graphs"],
  ["shortest path", "Graphs"],
  ["pointer", "Two-Pointers"],
  ["window", "Sliding-Window"],
  ["binary search", "Binary-Search"],
  ["stack", "Stack"],
  ["heap", "Heap"],
  ["priority queue", "Heap"],
  ["dynamic programming", "Dynamic-Programming"],
  ["memo", "Dynamic-Programming"],
  ["backtrack", "Backtracking"],
  ["recursion", "Backtracking"],
  ["greedy", "Greedy"],
  ["math", "Math"],
  ["geometry", "Math"],
  ["number", "Math"],
  ["combinator", "Math"],
  ["probability", "Math"],
  ["bit manipulation", "Math"],
  ["array", "Arrays"],
  ["string", "Arrays"],
  ["hash", "Arrays"],
  ["sort", "Arrays"],
]);

export default class PatternUtils {
  /**
   * Canonical pattern names, in the order they should be displayed.
   */
  static PATTERNS = PATTERN_NAMES;

  /**
   * Explicit topic-to-pattern lookup table.
   */
  static TOPIC_PATTERN_MAP = TOPIC_PATTERN_MAP;

  /**
   * Normalize a topic tag into a lookup key.
   *
   * Accepts a topic name, or a LeetCode tag object carrying `name`/`slug`.
   *
   * @param {string|object} topic - Topic tag to normalize
   * @returns {string} Lowercase, punctuation-free key
   */
  static normalizeTopic(topic) {
    const raw =
      typeof topic === "string"
        ? topic
        : topic?.name || topic?.slug || "";

    if (typeof raw !== "string") {
      return "";
    }

    return raw
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  /**
   * Map a single LeetCode topic tag to a canonical pattern.
   *
   * @param {string|object} topic - Topic tag to map
   * @returns {string|null} Pattern name, or null for an empty tag
   */
  static mapTopic(topic) {
    const normalized = this.normalizeTopic(topic);

    if (!normalized) {
      return null;
    }

    if (TOPIC_PATTERN_MAP[normalized]) {
      return TOPIC_PATTERN_MAP[normalized];
    }

    for (const [keyword, pattern] of FALLBACK_RULES) {
      if (normalized.includes(keyword)) {
        return pattern;
      }
    }

    return "Misc";
  }

  /**
   * Map every topic tag of a problem to unique canonical patterns.
   *
   * Patterns are returned in canonical display order. Problems without a
   * recognized tag fall back to ["Misc"].
   *
   * @param {Array<string|object>|string|object} topicTags - Problem topic tags
   * @returns {string[]} Canonical pattern names
   */
  static getPatterns(topicTags) {
    const topics = Array.isArray(topicTags)
      ? topicTags
      : topicTags == null
        ? []
        : [topicTags];

    const found = new Set();

    for (const topic of topics) {
      const pattern = this.mapTopic(topic);

      // Misc only describes the absence of a better mapping, so it must not
      // hide a specific pattern found in another tag.
      if (pattern && pattern !== "Misc") {
        found.add(pattern);
      }
    }

    if (found.size === 0) {
      return ["Misc"];
    }

    return PATTERN_NAMES.filter((pattern) => found.has(pattern));
  }

  /**
   * Return the most representative pattern for a problem.
   *
   * @param {Array<string|object>|string|object} topicTags - Problem topic tags
   * @returns {string} First canonical pattern, or "Misc"
   */
  static getPrimaryPattern(topicTags) {
    return this.getPatterns(topicTags)[0];
  }

  /**
   * Format a problem's patterns for display in a README.
   *
   * @param {Array<string|object>|string|object} topicTags - Problem topic tags
   * @returns {string} Comma separated pattern names
   */
  static formatPatterns(topicTags) {
    return this.getPatterns(topicTags).join(", ");
  }
}

export { PATTERN_NAMES, PATTERN_NAMES as PATTERNS, TOPIC_PATTERN_MAP };
