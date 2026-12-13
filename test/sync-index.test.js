import { test } from "node:test";
import assert from "node:assert/strict";
import LeetCodeService from "../scripts/services/leetcode-service.js";
import Problem from "../scripts/models/problem.js";

function createMockChromeStorage(initial = {}) {
  const store = {
    leetcode_tracker_repo: "leetcode-solutions",
    leetcode_tracker_username: "testuser",
    leetcode_tracker_token: "test-token",
    leetcode_tracker_subfolder: "",
    leetcode_tracker_sync_multiple_submission: false,
    leetcode_tracker_code_submit: false,
    leetcode_tracker_data_config: {
      REPOSITORY_URL: "https://api.github.com/repos/",
      HEADERS: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
    },
    ...initial,
  };

  global.chrome = {
    storage: {
      local: {
        get(keys, cb) {
          let result = {};
          if (Array.isArray(keys)) {
            for (const k of keys) {
              if (k in store) result[k] = store[k];
            }
          } else if (typeof keys === "string") {
            if (keys in store) result[keys] = store[keys];
          } else if (keys && typeof keys === "object") {
            result = { ...keys };
            for (const k of Object.keys(keys)) {
              if (k in store) result[k] = store[k];
            }
          } else {
            result = { ...store };
          }
          if (typeof cb === "function") {
            cb(result);
            return;
          }
          return Promise.resolve(result);
        },
        set(items, cb) {
          Object.assign(store, items);
          if (typeof cb === "function") {
            cb();
            return;
          }
          return Promise.resolve();
        },
        remove(keys, cb) {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) delete store[k];
          if (typeof cb === "function") {
            cb();
            return;
          }
          return Promise.resolve();
        },
      },
    },
    runtime: {
      sendMessage: () => Promise.resolve({}),
    },
  };

  return store;
}

function jsonResponse(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

function makeProblem({
  slug = "1-TwoSum",
  titleSlug = "two-sum",
  questionFrontendId = "1",
  problemTitle = "Two Sum",
  difficulty = "Easy",
  topicTags = [
    { name: "Array", slug: "array" },
    { name: "Hash Table", slug: "hash-table" },
  ],
  code = "function twoSum() {}",
} = {}) {
  const problem = new Problem();
  problem.slug = slug;
  problem.titleSlug = titleSlug;
  problem.questionFrontendId = questionFrontendId;
  problem.problemTitle = problemTitle;
  problem.difficulty = difficulty;
  problem.topicTags = topicTags;
  problem.description = "Given an array of integers...";
  problem.code = code;
  problem.language = { langName: "javascript", extension: ".js" };
  return problem;
}

test("LeetCodeService retains topicTags in getSubmissionsByLanguage and fetches metadata via GraphQL", async () => {
  let submissionDetailsCall = 0;
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    if (body.query.includes("questionSubmissionList")) {
      return jsonResponse(200, {
        data: {
          questionSubmissionList: {
            hasNext: false,
            lastKey: null,
            submissions: [
              {
                id: "1001",
                title: "Two Sum",
                titleSlug: "two-sum",
                status: 10,
                lang: "javascript",
                timestamp: "1700000000",
              },
              {
                id: "1002",
                title: "Two Sum",
                titleSlug: "two-sum",
                status: 10,
                lang: "python3",
                timestamp: "1700000001",
              },
            ],
          },
        },
      });
    }
    if (body.query.includes("submissionDetails")) {
      assert.match(body.query, /question\s*\{[\s\S]*?topicTags\s*\{/);
      if (submissionDetailsCall === 0) {
        submissionDetailsCall++;
        return jsonResponse(200, {
          data: {
            submissionDetails: {
              code: "var twoSum = function() {};",
              timestamp: 1700000000,
              question: {
                questionId: "1",
                questionFrontendId: "1",
                title: "Two Sum",
                titleSlug: "two-sum",
                difficulty: "Easy",
                content: "<p>Given...</p>",
                topicTags: [
                  { name: "Array", slug: "array" },
                  { name: "Hash Table", slug: "hash-table" },
                ],
              },
              topicTags: [],
            },
          },
        });
      }
      return jsonResponse(200, {
        data: {
          submissionDetails: {
            code: "var fallback = function() {};",
            timestamp: 1700000000,
            question: {
              questionId: "1",
              questionFrontendId: "1",
              title: "Two Sum",
              titleSlug: "two-sum",
              difficulty: "Easy",
              content: "<p>Given...</p>",
            },
            topicTags: [{ tagId: "1", slug: "array", name: "Array" }],
          },
        },
      });
    }
    if (body.query.includes("questionData")) {
      return jsonResponse(200, {
        data: {
          question: {
            questionId: "1",
            questionFrontendId: "1",
            title: "Two Sum",
            titleSlug: "two-sum",
            difficulty: "Easy",
            topicTags: [
              { name: "Array", slug: "array" },
              { name: "Hash Table", slug: "hash-table" },
            ],
          },
        },
      });
    }
  };

  const lc = new LeetCodeService();
  lc.sleep = async () => {};

  const subs = await lc.getSubmissionsByLanguage("two-sum");
  assert.deepEqual(subs.javascript.topicTags, [
    { name: "Array", slug: "array" },
    { name: "Hash Table", slug: "hash-table" },
  ]);
  assert.deepEqual(subs.python3.topicTags, [
    { tagId: "1", slug: "array", name: "Array" },
  ]);

  const meta = await lc.fetchQuestionMetadata("two-sum");
  assert.equal(meta.questionFrontendId, "1");
  assert.deepEqual(meta.topicTags, [
    { name: "Array", slug: "array" },
    { name: "Hash Table", slug: "hash-table" },
  ]);
});

test("Problem.ensureMetadata does not clear newer navigation promise and parses query/fragment URLs consistently", async () => {
  let resolveA;
  let resolveB;
  let fetchCount = 0;

  global.fetch = () => {
    fetchCount++;
    if (fetchCount === 1) {
      return new Promise((r) => {
        resolveA = () =>
          r(
            jsonResponse(200, {
              data: {
                question: {
                  questionId: "1",
                  questionFrontendId: "1",
                  title: "Two Sum",
                  titleSlug: "two-sum",
                  difficulty: "Easy",
                  topicTags: [{ name: "Array", slug: "array" }],
                },
              },
            })
          );
      });
    }
    return new Promise((r) => {
      resolveB = () =>
        r(
          jsonResponse(200, {
            data: {
              question: {
                questionId: "2",
                questionFrontendId: "2",
                title: "Add Two Numbers",
                titleSlug: "add-two-numbers",
                difficulty: "Medium",
                topicTags: [{ name: "Linked List", slug: "linked-list" }],
              },
            },
          })
        );
    });
  };

  class NoopObserver {
    observe() {}
    disconnect() {}
  }
  const origMO = global.MutationObserver;
  const origDoc = global.document;
  global.MutationObserver = NoopObserver;
  global.document = {
    body: { appendChild() {}, removeChild() {}, contains: () => false },
    createElement: () => ({ style: {} }),
  };

  try {
    const problem = new Problem();

    // Priority 5: URL with query parameters parses consistently
    global.window = {
      location: { href: "https://leetcode.com/problems/two-sum?envType=daily" },
    };
    const descUrl = problem.getDescriptionUrl();
    assert.equal(problem.titleSlug, "two-sum");
    assert.equal(problem.problemUrl, "/problems/two-sum/");
    assert.equal(descUrl, "https://leetcode.com/problems/two-sum/description/");

    // Priority 4: Navigation A starts ensureMetadata, then Navigation B starts before A resolves
    problem.loadProblemFromDOM();
    const promiseA = problem.ensureMetadata();

    global.window = {
      location: { href: "https://leetcode.com/problems/add-two-numbers/" },
    };
    problem.loadProblemFromDOM();
    const promiseB1 = problem.ensureMetadata();
    const activePromiseB = problem.metadataPromise;

    // Navigation A resolves first; it must NOT clear Navigation B's metadataPromise
    resolveA();
    await promiseA;
    assert.equal(problem.metadataPromise, activePromiseB);

    // Concurrent ensureMetadata during Navigation B reuses B's in-flight promise (no 3rd fetch)
    const promiseB2 = problem.ensureMetadata();
    assert.equal(fetchCount, 2);

    resolveB();
    await Promise.all([promiseB1, promiseB2]);
    assert.equal(problem.titleSlug, "add-two-numbers");
    assert.equal(problem.metadataLoaded, true);
    assert.equal(problem.metadataPromise, null);
  } finally {
    global.MutationObserver = origMO;
    global.document = origDoc;
    delete global.window;
  }
});
