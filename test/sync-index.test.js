import { test } from "node:test";
import assert from "node:assert/strict";
import GithubService, {
  allocateFallbackRevision,
} from "../scripts/services/github-service.js";
import LeetCodeService from "../scripts/services/leetcode-service.js";
import SyncService from "../scripts/services/sync-service.js";
import Problem from "../scripts/models/problem.js";
import {
  utf8ToBase64,
  base64ToUtf8,
  createSourceEventMeta,
  MANAGED_START,
  MANAGED_END,
} from "../scripts/utils/topic-index-utils.js";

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

test("new solution creation updates root README index", async () => {
  createMockChromeStorage();
  const repoFiles = new Map();

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    const path = url.replace(
      "https://api.github.com/repos/testuser/leetcode-solutions/contents/",
      ""
    );

    if (method === "GET") {
      if (!repoFiles.has(path)) return jsonResponse(404, { message: "Not Found" });
      return jsonResponse(200, repoFiles.get(path));
    }

    if (method === "PUT") {
      const body = JSON.parse(options.body);
      const isNew = !repoFiles.has(path);
      repoFiles.set(path, {
        content: body.content,
        sha: `sha-${repoFiles.size + 1}`,
      });
      return jsonResponse(isNew ? 201 : 200, { content: repoFiles.get(path) });
    }

    throw new Error(`Unexpected ${method} ${url}`);
  };

  const githubService = new GithubService();
  const result = await githubService.submitToGitHub(makeProblem());

  assert.deepEqual(result, {
    solutionSynced: true,
    skipped: false,
    indexUpdated: true,
  });
  assert.ok(repoFiles.has("README.md"));
  const readmeText = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeText.includes(MANAGED_START));
  assert.ok(readmeText.includes("### Array"));
  assert.ok(readmeText.includes("### Hash Table"));
  assert.ok(readmeText.includes("- [1. Two Sum](./1-TwoSum/) — Easy"));
  assert.ok(readmeText.includes(MANAGED_END));
});

test("existing solution update refreshes index without duplication and preserves user README content", async () => {
  createMockChromeStorage();
  const existingUserReadme = "# My Repo\n\nKeep this intro.\n";
  const repoFiles = new Map([
    [
      "1-TwoSum/1-TwoSum.js",
      { content: utf8ToBase64("// old"), sha: "file-sha-1" },
    ],
    [
      "README.md",
      { content: utf8ToBase64(existingUserReadme), sha: "readme-sha-1" },
    ],
  ]);

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    const path = url.replace(
      "https://api.github.com/repos/testuser/leetcode-solutions/contents/",
      ""
    );
    if (method === "GET") {
      return repoFiles.has(path)
        ? jsonResponse(200, repoFiles.get(path))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      const body = JSON.parse(options.body);
      repoFiles.set(path, { content: body.content, sha: `sha-${Date.now()}` });
      return jsonResponse(200, {});
    }
  };

  const githubService = new GithubService();
  await githubService.submitToGitHub(makeProblem({ code: "function twoSum() { return [0,1]; }" }));
  // Submit again with updated code
  await githubService.submitToGitHub(makeProblem({ code: "function twoSum() { return [1,0]; }" }));

  const readmeText = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeText.startsWith(existingUserReadme));
  assert.equal(readmeText.match(/1\. Two Sum/g).length, 2); // Once under Array, once under Hash Table
});

test("GitHub SHA conflict (409) refetches latest README and retries safely", async () => {
  createMockChromeStorage();
  let getCount = 0;
  let putCount = 0;
  let savedReadme = "";

  const initialReadme = "# Header\n";
  const concurrentReadme =
    "# Header\n\n" +
    `${MANAGED_START}\n## LeetCode Solutions Index\n\n_This section is automatically generated by LeetCode Tracker. Do not edit between these markers._\n\n### Math\n\n- [9. Palindrome Number](./9-PalindromeNumber/) — Easy\n\n${MANAGED_END}\n`;

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      getCount++;
      if (getCount === 1) {
        return jsonResponse(200, {
          content: utf8ToBase64(initialReadme),
          sha: "stale-sha",
        });
      }
      return jsonResponse(200, {
        content: utf8ToBase64(concurrentReadme),
        sha: "fresh-sha",
      });
    }
    if (method === "PUT") {
      putCount++;
      const body = JSON.parse(options.body);
      if (body.sha === "stale-sha") {
        return jsonResponse(409, { message: "SHA conflict" });
      }
      assert.equal(body.sha, "fresh-sha");
      savedReadme = base64ToUtf8(body.content);
      return jsonResponse(200, {});
    }
  };

  const githubService = new GithubService();
  await githubService.init();
  const res = await githubService.updateRootReadmeIndex([
    {
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      slug: "1-TwoSum",
    },
  ]);

  assert.equal(res.updated, true);
  assert.equal(getCount, 2);
  assert.equal(putCount, 2);
  assert.ok(savedReadme.includes("1. Two Sum"));
  assert.ok(savedReadme.includes("9. Palindrome Number"));
});

test("README update failure does not invalidate solution upload and persists pending entries for retry", async () => {
  const store = createMockChromeStorage();
  let failReadme = true;
  const repoFiles = new Map();

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    const path = url.replace(
      "https://api.github.com/repos/testuser/leetcode-solutions/contents/",
      ""
    );

    if (path === "README.md" && failReadme) {
      return jsonResponse(401, { message: "Bad credentials" });
    }

    if (method === "GET") {
      return repoFiles.has(path)
        ? jsonResponse(200, repoFiles.get(path))
        : jsonResponse(404, { message: "Not Found" });
    }

    if (method === "PUT") {
      const body = JSON.parse(options.body);
      const isNew = !repoFiles.has(path);
      repoFiles.set(path, { content: body.content, sha: "sha-1" });
      return jsonResponse(isNew ? 201 : 200, {});
    }
  };

  const githubService = new GithubService();
  const firstResult = await githubService.submitToGitHub(makeProblem());

  assert.equal(firstResult.solutionSynced, true);
  assert.equal(firstResult.indexUpdated, false);
  assert.ok(firstResult.indexError.includes("401"));
  assert.ok(repoFiles.has("1-TwoSum/1-TwoSum.js"));
  assert.equal((await githubService.readPendingIndexEntries()).length, 1);

  // Now recover on a subsequent eligible submission
  failReadme = false;
  const secondResult = await githubService.submitToGitHub(
    makeProblem({
      slug: "2-AddTwoNumbers",
      titleSlug: "add-two-numbers",
      questionFrontendId: "2",
      problemTitle: "Add Two Numbers",
      difficulty: "Medium",
      topicTags: [{ name: "Linked List", slug: "linked-list" }],
    })
  );

  assert.equal(secondResult.solutionSynced, true);
  assert.equal(secondResult.indexUpdated, true);
  assert.equal((await githubService.readPendingIndexEntries()).length, 0);

  const readmeText = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeText.includes("1. Two Sum"));
  assert.ok(readmeText.includes("2. Add Two Numbers"));
});

test("bulk synchronization performs one root README update, deduplicates languages, and excludes failed uploads", async () => {
  createMockChromeStorage({ leetcode_tracker_subfolder: "solutions" });
  let readmePutCount = 0;
  const repoFiles = new Map();

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    const path = url.replace(
      "https://api.github.com/repos/testuser/leetcode-solutions/contents/",
      ""
    );

    if (path.includes("FailProblem")) {
      return jsonResponse(500, { message: "Internal Server Error" });
    }

    if (method === "GET") {
      return repoFiles.has(path)
        ? jsonResponse(200, repoFiles.get(path))
        : jsonResponse(404, { message: "Not Found" });
    }

    if (method === "PUT") {
      if (path === "README.md") readmePutCount++;
      const body = JSON.parse(options.body);
      const isNew = !repoFiles.has(path);
      repoFiles.set(path, { content: body.content, sha: "sha-1" });
      return jsonResponse(isNew ? 201 : 200, {});
    }
  };

  const syncService = new SyncService();
  syncService.sleep = async () => {};
  syncService.leetcodeService.getSolvedProblems = async () => [
    { stat: { question__title_slug: "two-sum", question__title: "Two Sum" }, difficulty: { level: 1 } },
    { stat: { question__title_slug: "fail-problem", question__title: "Fail Problem" }, difficulty: { level: 2 } },
  ];
  syncService.leetcodeService.getSubmissionsByLanguage = async (slug) => {
    if (slug === "two-sum") {
      return {
        javascript: {
          questionId: "1",
          questionFrontendId: "1",
          title: "TwoSum",
          problemTitle: "Two Sum",
          titleSlug: "two-sum",
          difficulty: "Easy",
          topicTags: [{ tagId: "1", slug: "array", name: "Array" }],
          content: "<p>Desc</p>",
          code: "var twoSum = function() {};",
          lang: "javascript",
        },
        python3: {
          questionId: "1",
          questionFrontendId: "1",
          title: "TwoSum",
          problemTitle: "Two Sum",
          titleSlug: "two-sum",
          difficulty: "Easy",
          topicTags: [{ tagId: "1", slug: "array", name: "Array" }],
          content: "<p>Desc</p>",
          code: "class Solution: pass",
          lang: "python3",
        },
      };
    }
    return {
      javascript: {
        questionId: "99",
        questionFrontendId: "99",
        title: "FailProblem",
        problemTitle: "Fail Problem",
        titleSlug: "fail-problem",
        difficulty: "Medium",
        topicTags: [{ tagId: "2", slug: "tree", name: "Tree" }],
        content: "<p>Desc</p>",
        code: "var x = 1;",
        lang: "javascript",
      },
    };
  };

  const result = await syncService.startSync();
  assert.equal(result.stats.synced, 1);
  assert.equal(result.stats.failed, 1);
  assert.equal(readmePutCount, 1);

  const readmeText = base64ToUtf8(repoFiles.get("README.md").content);
  assert.equal(readmeText.match(/1\. Two Sum/g).length, 1);
  assert.ok(readmeText.includes("./solutions/1-TwoSum/"));
  assert.ok(!readmeText.includes("Fail Problem"));
});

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

test("live submission and bulk sync produce identical folder names for problem 167, and preserve legacy folders", async () => {
  createMockChromeStorage();
  global.window = {
    location: {
      href: "https://leetcode.com/problems/two-sum-ii-input-array-is-sorted/",
    },
  };

  try {
    global.fetch = async (url, options = {}) => {
      if (url === "https://leetcode.com/graphql") {
        return jsonResponse(200, {
          data: {
            question: {
              questionId: "167",
              questionFrontendId: "167",
              title: "Two Sum II - Input Array Is Sorted",
              titleSlug: "two-sum-ii-input-array-is-sorted",
              difficulty: "Medium",
              topicTags: [{ name: "Array", slug: "array" }],
            },
          },
        });
      }
      return jsonResponse(404, { message: "Not Found" });
    };

    const liveProblem = new Problem();
    liveProblem.slug = "167-TwoSumII-InputArrayIsSorted";
    liveProblem.legacySlug = "167-TwoSumII-InputArrayIsSorted";
    await liveProblem.ensureMetadata();
    assert.equal(liveProblem.slug, "167-TwoSumIiInputArrayIsSorted");

    // Now test legacy folder preservation when 167-TwoSumII-InputArrayIsSorted already exists on GitHub
    const repoFiles = new Map([
      [
        "167-TwoSumII-InputArrayIsSorted/167-TwoSumII-InputArrayIsSorted.js",
        { content: utf8ToBase64("// old"), sha: "legacy-file-sha" },
      ],
    ]);

    global.fetch = async (url, options = {}) => {
      const method = options.method || "GET";
      const path = url.replace(
        "https://api.github.com/repos/testuser/leetcode-solutions/contents/",
        ""
      );
      if (method === "GET") {
        if (path === "167-TwoSumII-InputArrayIsSorted") {
          return jsonResponse(200, [{ name: "167-TwoSumII-InputArrayIsSorted.js" }]);
        }
        return repoFiles.has(path)
          ? jsonResponse(200, repoFiles.get(path))
          : jsonResponse(404, { message: "Not Found" });
      }
      if (method === "PUT") {
        const body = JSON.parse(options.body);
        const isNew = !repoFiles.has(path);
        repoFiles.set(path, { content: body.content, sha: "new-sha" });
        return jsonResponse(isNew ? 201 : 200, {});
      }
    };

    liveProblem.code = "var twoSum = function() { return [1,2]; };";
    liveProblem.language = { langName: "javascript", extension: ".js" };
    const githubService = new GithubService();
    const res = await githubService.submitToGitHub(liveProblem);
    assert.equal(res.solutionSynced, true);
    assert.equal(res.indexUpdated, true);
    // Must reuse legacy folder without creating a duplicate canonical folder
    assert.ok(
      !repoFiles.has("167-TwoSumIiInputArrayIsSorted/167-TwoSumIiInputArrayIsSorted.js")
    );
    const readmeText = base64ToUtf8(repoFiles.get("README.md").content);
    assert.ok(readmeText.includes("./167-TwoSumII-InputArrayIsSorted/"));
  } finally {
    delete global.window;
  }
});

test("metadata timeout and failure fallback allow sync under Uncategorized and support concurrent ensureMetadata + retry", async () => {
  createMockChromeStorage();
  global.window = {
    location: { href: "https://leetcode.com/problems/two-sum/" },
  };

  try {
    // 1. Timeout aborts cleanly and returns null
    let fetchCalls = 0;
    global.fetch = (_url, options = {}) => {
      fetchCalls++;
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener("abort", () => {
          reject(new Error("Aborted"));
        });
      });
    };

    const lc = new LeetCodeService();
    const timedOut = await lc.fetchQuestionMetadata("two-sum", { timeoutMs: 20 });
    assert.equal(timedOut, null);

    // 2. Concurrent ensureMetadata calls share one in-flight request and clear state on failure
    fetchCalls = 0;
    let shouldFail = true;
    global.fetch = async () => {
      fetchCalls++;
      if (shouldFail) {
        return jsonResponse(500, { message: "Server Error" });
      }
      return jsonResponse(200, {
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
      });
    };

    const problem = new Problem();
    problem.slug = "1-Two-Sum";
    problem.difficulty = "easy";
    await Promise.all([problem.ensureMetadata(), problem.ensureMetadata()]);
    assert.equal(fetchCalls, 1);
    assert.equal(problem.metadataLoaded, false);
    assert.equal(problem.questionFrontendId, "1");
    assert.deepEqual(problem.topicTags, []);

    // Retry now succeeds and caches metadataLoaded = true
    shouldFail = false;
    await problem.ensureMetadata();
    assert.equal(fetchCalls, 2);
    assert.equal(problem.metadataLoaded, true);
    assert.deepEqual(problem.topicTags, [{ name: "Array", slug: "array" }]);

    // Subsequent call does not re-fetch
    await problem.ensureMetadata();
    assert.equal(fetchCalls, 2);
  } finally {
    delete global.window;
  }
});

test("pending-entry persistence preserves concurrent updates on both failure and selective clear on success", async () => {
  const store = createMockChromeStorage();
  const repoFiles = new Map();
  let mode = "fail-after-concurrent-write";

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return repoFiles.has("README.md")
        ? jsonResponse(200, repoFiles.get("README.md"))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      // Simulate another context writing pending entry C while PUT is in flight
      store.leetcode_tracker_pending_index_entries = [
        {
          key: "three-sum",
          titleSlug: "three-sum",
          questionFrontendId: "15",
          title: "3Sum",
          difficulty: "Medium",
          topicTags: [{ name: "Array", slug: "array" }],
          relativePath: "./15-3Sum/",
        },
      ];
      if (mode === "fail-after-concurrent-write") {
        return jsonResponse(401, { message: "Unauthorized" });
      }
      const body = JSON.parse(options.body);
      repoFiles.set("README.md", { content: body.content, sha: "sha-2" });
      return jsonResponse(200, {});
    }
  };

  const githubService = new GithubService();
  await githubService.init();

  await assert.rejects(() =>
    githubService.updateRootReadmeIndex([
      {
        titleSlug: "two-sum",
        questionFrontendId: "1",
        problemTitle: "Two Sum",
        difficulty: "Easy",
        topicTags: [{ name: "Array", slug: "array" }],
        folderName: "1-TwoSum",
      },
    ])
  );

  // Both two-sum (failed) and three-sum (concurrently written) must be preserved
  const pendingAfterFailure = await githubService.readPendingIndexEntries();
  assert.equal(pendingAfterFailure.length, 2);

  // Now succeed for two-sum while three-sum is concurrently written again;
  // selective clear must keep three-sum and remove two-sum.
  for (const k of Object.keys(store)) {
    if (k.startsWith("leetcode_tracker_pending_")) delete store[k];
  }
  mode = "succeed-after-concurrent-write";
  const res = await githubService.updateRootReadmeIndex([
    {
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      folderName: "1-TwoSum",
    },
  ]);

  assert.equal(res.updated, true);
  const pendingAfterSuccess = await githubService.readPendingIndexEntries();
  assert.equal(pendingAfterSuccess.length, 1);
  assert.equal(pendingAfterSuccess[0].titleSlug, "three-sum");
});

test("content script delegates README index update to background single-writer when available", async () => {
  const sentMessages = [];
  createMockChromeStorage();
  global.window = { location: { href: "https://leetcode.com/problems/two-sum/" } };
  global.document = {};
  global.chrome.runtime.sendMessage = (msg, cb) => {
    sentMessages.push(msg);
    cb({ handled: true, success: true, result: { updated: true } });
  };

  try {
    const githubService = new GithubService();
    await githubService.init();
    const res = await githubService.updateRootReadmeIndex([
      {
        titleSlug: "two-sum",
        questionFrontendId: "1",
        problemTitle: "Two Sum",
        difficulty: "Easy",
        topicTags: [{ name: "Array", slug: "array" }],
        folderName: "1-TwoSum",
      },
    ]);

    assert.equal(res.updated, true);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].type, "updateTopicIndex");
  } finally {
    delete global.window;
    delete global.document;
  }
});

test("duplicate-content skip recovers pending entries, guard returns are structured, fallback slug is consistent, and indexUpdated reflects actual README writes", async () => {
  const store = createMockChromeStorage({
    leetcode_tracker_code_submit: true,
    leetcode_tracker_pending_index_entries: [
      {
        key: "two-sum",
        titleSlug: "two-sum",
        questionFrontendId: "1",
        title: "Two Sum",
        difficulty: "Easy",
        topicTags: [{ name: "Array", slug: "array" }],
        relativePath: "./1-TwoSum/",
      },
    ],
  });

  const code = "function twoSum() {}";
  const formattedCode = `// Last updated: now\n${code}`;
  const repoFiles = new Map([
    [
      "1-TwoSum/1-TwoSum.js",
      { content: utf8ToBase64(formattedCode), sha: "file-sha-1" },
    ],
  ]);

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    const path = url.replace(
      "https://api.github.com/repos/testuser/leetcode-solutions/contents/",
      ""
    );
    if (method === "GET") {
      return repoFiles.has(path)
        ? jsonResponse(200, repoFiles.get(path))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      const body = JSON.parse(options.body);
      repoFiles.set(path, { content: body.content, sha: "sha-new" });
      return jsonResponse(201, {});
    }
  };

  const githubService = new GithubService();
  // Patch getFormattedCode so contentsDiffer matches identical code
  githubService.getFormattedCode = () => formattedCode;
  const dupResult = await githubService.submitToGitHub(makeProblem({ code }));
  assert.deepEqual(dupResult, {
    solutionSynced: false,
    skipped: true,
    reason: "duplicate_content",
    indexUpdated: true,
  });
  assert.equal(store.leetcode_tracker_pending_index_entries, undefined);

  // Guard return: invalid config returns structured object, not undefined
  store.leetcode_tracker_token = "";
  const invalidResult = await githubService.submitToGitHub(makeProblem());
  assert.deepEqual(invalidResult, {
    solutionSynced: false,
    skipped: true,
    reason: "invalid_config",
    indexUpdated: false,
  });

  // Consistent deterministic fallback slug when problem.slug is empty + accurate indexUpdated=false when README unchanged
  store.leetcode_tracker_token = "test-token";
  store.leetcode_tracker_code_submit = false;
  const freshService = new GithubService();
  const sameFallbackEvent = createSourceEventMeta();
  const emptySlugProblem = makeProblem({ slug: "", problemTitle: "" });
  emptySlugProblem.questionFrontendId = "";
  emptySlugProblem.titleSlug = "";
  const firstFallbackRes = await freshService.submitToGitHub(
    emptySlugProblem,
    "",
    sameFallbackEvent
  );
  assert.equal(firstFallbackRes.solutionSynced, true);
  assert.equal(firstFallbackRes.indexUpdated, true);
  assert.ok(emptySlugProblem.slug.startsWith("problem-"));
  assert.ok(
    repoFiles.has(`${emptySlugProblem.slug}/${emptySlugProblem.slug}.js`)
  );
  const readmeAfterFallback = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeAfterFallback.includes(`./${emptySlugProblem.slug}/`));

  // Re-submitting the same fallback event with identical metadata results in indexUpdated: false
  const secondEmptySlugProblem = makeProblem({ slug: "", problemTitle: "" });
  secondEmptySlugProblem.questionFrontendId = "";
  secondEmptySlugProblem.titleSlug = "";
  const secondRes = await freshService.submitToGitHub(
    secondEmptySlugProblem,
    "",
    sameFallbackEvent
  );
  assert.equal(secondEmptySlugProblem.slug, emptySlugProblem.slug);
  assert.equal(secondRes.solutionSynced, true);
  assert.equal(secondRes.indexUpdated, false);
});

test("stale pending entries are cleared on superseded path, topic tags, and id:1 vs titleSlug keys, never rolling back README", async () => {
  const store = createMockChromeStorage();
  const repoFiles = new Map();
  let failPut = false;

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return repoFiles.has("README.md")
        ? jsonResponse(200, repoFiles.get("README.md"))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      if (failPut) return jsonResponse(500, { message: "Server Error" });
      const body = JSON.parse(options.body);
      repoFiles.set("README.md", { content: body.content, sha: `sha-${repoFiles.size + 1}` });
      return jsonResponse(200, {});
    }
  };

  const githubService = new GithubService();
  await githubService.init();

  // 1 & 2. Stale pending entry with old path & old tags -> superseded by newer path & tags
  store.leetcode_tracker_pending_index_entries = [
    {
      key: "two-sum",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      title: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      relativePath: "./1-OldPath/",
      _pendingId: "stale-1",
    },
  ];

  // 4. Even if the newer update fails, stale ./1-OldPath/ must not override newer ./1-TwoSum/
  failPut = true;
  await assert.rejects(() =>
    githubService.updateRootReadmeIndex([
      {
        titleSlug: "two-sum",
        questionFrontendId: "1",
        problemTitle: "Two Sum",
        difficulty: "Easy",
        topicTags: [
          { name: "Array", slug: "array" },
          { name: "Hash Table", slug: "hash-table" },
        ],
        folderName: "1-TwoSum",
      },
    ])
  );
  const pendingAfterStaleFail = await githubService.readPendingIndexEntries();
  assert.equal(pendingAfterStaleFail.length, 1);
  assert.equal(pendingAfterStaleFail[0].relativePath, "./1-TwoSum/");
  assert.equal(pendingAfterStaleFail[0].topicTags.length, 2);

  // Reset to stale pending entry (same titleSlug, old path & tags), then succeed with newer entry
  for (const k of Object.keys(store)) {
    if (k.startsWith("leetcode_tracker_pending_")) delete store[k];
  }
  store.leetcode_tracker_pending_index_entries = [
    {
      key: "two-sum",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      title: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      relativePath: "./1-OldPath/",
      _pendingId: "stale-2",
    },
  ];
  failPut = false;
  await githubService.updateRootReadmeIndex([
    {
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [
        { name: "Array", slug: "array" },
        { name: "Hash Table", slug: "hash-table" },
      ],
      folderName: "1-TwoSum",
    },
  ]);
  assert.equal((await githubService.readPendingIndexEntries()).length, 0);

  // 5. Subsequent unrelated update must NOT roll back two-sum
  await githubService.updateRootReadmeIndex([
    {
      titleSlug: "add-two-numbers",
      questionFrontendId: "2",
      problemTitle: "Add Two Numbers",
      difficulty: "Medium",
      topicTags: [{ name: "Linked List", slug: "linked-list" }],
      folderName: "2-AddTwoNumbers",
    },
  ]);
  const readmeAfterUnrelated = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeAfterUnrelated.includes("./1-TwoSum/"));
  assert.ok(!readmeAfterUnrelated.includes("./1-OldPath/"));
  assert.ok(readmeAfterUnrelated.includes("### Hash Table"));

  // 3. Pending key id:1 (no titleSlug) is cleared when incoming titleSlug entry with ID 1 succeeds
  store.leetcode_tracker_pending_index_entries = [
    {
      key: "id:1",
      titleSlug: "",
      questionFrontendId: "1",
      title: "Two Sum",
      difficulty: "Easy",
      topicTags: [],
      relativePath: "./1-Legacy/",
      _pendingId: "stale-id-1",
    },
  ];
  await githubService.updateRootReadmeIndex([
    {
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [
        { name: "Array", slug: "array" },
        { name: "Hash Table", slug: "hash-table" },
      ],
      folderName: "1-TwoSum",
    },
  ]);
  assert.equal(store.leetcode_tracker_pending_index_entries, undefined);

  // 6. A genuinely newer same-problem pending update arriving during an earlier in-flight operation is preserved
  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return jsonResponse(200, repoFiles.get("README.md"));
    }
    if (method === "PUT") {
      // Simulate concurrent newer update for two-sum arriving in storage while PUT is in flight
      store.leetcode_tracker_pending_index_entries = [
        {
          key: "two-sum",
          titleSlug: "two-sum",
          questionFrontendId: "1",
          title: "Two Sum",
          difficulty: "Easy",
          topicTags: [
            { name: "Array", slug: "array" },
            { name: "Hash Table", slug: "hash-table" },
            { name: "Two Pointers", slug: "two-pointers" },
          ],
          relativePath: "./1-NewestPath/",
          _pendingId: "concurrent-newer-id",
        },
      ];
      const body = JSON.parse(options.body);
      repoFiles.set("README.md", { content: body.content, sha: "sha-concurrent" });
      return jsonResponse(200, {});
    }
  };

  await githubService.updateRootReadmeIndex([
    {
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      folderName: "1-TwoSum",
    },
  ]);

  assert.equal(store.leetcode_tracker_pending_index_entries.length, 1);
  assert.equal(
    store.leetcode_tracker_pending_index_entries[0].relativePath,
    "./1-NewestPath/"
  );
});

test("bulk sync adopts existing legacy problem folder without creating canonical duplicate", async () => {
  createMockChromeStorage();
  const repoFiles = new Map([
    [
      "167-TwoSumII-InputArrayIsSorted/167-TwoSumII-InputArrayIsSorted.js",
      { content: utf8ToBase64("// existing js"), sha: "legacy-js-sha" },
    ],
  ]);
  let putCalls = 0;
  let solutionPutCalls = 0;

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    const path = url.replace(
      "https://api.github.com/repos/testuser/leetcode-solutions/contents/",
      ""
    );
    if (method === "GET") {
      if (path === "167-TwoSumII-InputArrayIsSorted") {
        return jsonResponse(200, [{ name: "167-TwoSumII-InputArrayIsSorted.js" }]);
      }
      return repoFiles.has(path)
        ? jsonResponse(200, repoFiles.get(path))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      putCalls++;
      if (path !== "README.md") {
        solutionPutCalls++;
      }
      const body = JSON.parse(options.body);
      const isNew = !repoFiles.has(path);
      repoFiles.set(path, { content: body.content, sha: `sha-${putCalls}` });
      return jsonResponse(isNew ? 201 : 200, {});
    }
  };

  const makeSyncService = () => {
    const svc = new SyncService();
    svc.sleep = async () => {};
    svc.leetcodeService.getSolvedProblems = async () => [
      {
        stat: {
          question__title_slug: "two-sum-ii-input-array-is-sorted",
          question__title: "Two Sum II - Input Array Is Sorted",
        },
        difficulty: { level: 2 },
      },
    ];
    svc.leetcodeService.getSubmissionsByLanguage = async () => ({
      javascript: {
        questionId: "167",
        questionFrontendId: "167",
        title: "TwoSumIiInputArrayIsSorted",
        problemTitle: "Two Sum II - Input Array Is Sorted",
        titleSlug: "two-sum-ii-input-array-is-sorted",
        difficulty: "Medium",
        topicTags: [{ tagId: "1", slug: "array", name: "Array" }],
        content: "<p>Sorted array</p>",
        code: "var twoSum = function() {};",
        lang: "javascript",
      },
      python3: {
        questionId: "167",
        questionFrontendId: "167",
        title: "TwoSumIiInputArrayIsSorted",
        problemTitle: "Two Sum II - Input Array Is Sorted",
        titleSlug: "two-sum-ii-input-array-is-sorted",
        difficulty: "Medium",
        topicTags: [{ tagId: "1", slug: "array", name: "Array" }],
        content: "<p>Sorted array</p>",
        code: "class Solution: pass",
        lang: "python3",
      },
    });
    return svc;
  };

  const firstRun = await makeSyncService().startSync();
  assert.equal(firstRun.success, true);
  assert.ok(
    repoFiles.has("167-TwoSumII-InputArrayIsSorted/167-TwoSumII-InputArrayIsSorted.py")
  );
  assert.ok(
    repoFiles.has("167-TwoSumII-InputArrayIsSorted/README.md")
  );
  assert.ok(
    !repoFiles.has("167-TwoSumIiInputArrayIsSorted/167-TwoSumIiInputArrayIsSorted.js")
  );
  assert.ok(
    !repoFiles.has("167-TwoSumIiInputArrayIsSorted/167-TwoSumIiInputArrayIsSorted.py")
  );

  const readmeText = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeText.includes("./167-TwoSumII-InputArrayIsSorted/"));
  assert.ok(!readmeText.includes("./167-TwoSumIiInputArrayIsSorted/"));

  // Second run must not create duplicate solution files/folders or duplicate README entries
  const solutionPutsBeforeSecond = solutionPutCalls;
  const secondRun = await makeSyncService().startSync();
  assert.equal(secondRun.success, true);
  assert.equal(solutionPutCalls, solutionPutsBeforeSecond);
  const readmeAfterSecond = base64ToUtf8(repoFiles.get("README.md").content);
  assert.equal(
    readmeAfterSecond.match(/167\. Two Sum II - Input Array Is Sorted/g).length,
    1
  );
  // Empty recovery pass with no new events makes 0 PUT calls
  const putsBeforeEmptyRecovery = putCalls;
  const recoverySvc = new GithubService();
  await recoverySvc.init();
  const recoveryRes = await recoverySvc.updateRootReadmeIndex([]);
  assert.equal(recoveryRes.skipped, true);
  assert.equal(putCalls, putsBeforeEmptyRecovery);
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

test("delayed stale pending write with new _pendingId never rolls back on PUT success or failure", async () => {
  const store = createMockChromeStorage();
  const repoFiles = new Map();
  let shouldFailPut = false;

  const injectDelayedStalePending = () => {
    store["leetcode_tracker_pending_evt_delayed"] = {
      key: "two-sum",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      title: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      relativePath: "./1-OldPath/",
      _eventId: "delayed-fresh-looking-pending-id",
      _rev: 1,
    };
  };

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return repoFiles.has("README.md")
        ? jsonResponse(200, repoFiles.get("README.md"))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      injectDelayedStalePending();
      if (shouldFailPut) {
        return jsonResponse(500, { message: "Server Error" });
      }
      const body = JSON.parse(options.body);
      repoFiles.set("README.md", {
        content: body.content,
        sha: `sha-${repoFiles.size + 1}`,
      });
      return jsonResponse(200, {});
    }
  };

  const githubService = new GithubService();
  await githubService.init();

  // 1. Delayed stale write during failed PUT must NOT replace newer _rev: 2 entry
  store.leetcode_tracker_pending_index_entries = [
    {
      key: "two-sum",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      title: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      relativePath: "./1-OldPath/",
      _pendingId: "orig-stale-id",
      _rev: 1,
    },
  ];
  shouldFailPut = true;
  await assert.rejects(() =>
    githubService.updateRootReadmeIndex([
      {
        titleSlug: "two-sum",
        questionFrontendId: "1",
        problemTitle: "Two Sum",
        difficulty: "Easy",
        topicTags: [
          { name: "Array", slug: "array" },
          { name: "Hash Table", slug: "hash-table" },
        ],
        folderName: "1-NewPath",
        _rev: 2,
        _eventId: "evt-rev-2",
      },
    ])
  );
  const pendingRev2 = await githubService.readPendingIndexEntries();
  assert.equal(pendingRev2.length, 1);
  assert.equal(pendingRev2[0].relativePath, "./1-NewPath/");
  assert.equal(pendingRev2[0].topicTags.length, 2);

  // 2. Delayed stale write during successful PUT must be cleared, not retained
  shouldFailPut = false;
  await githubService.updateRootReadmeIndex([
    {
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [
        { name: "Array", slug: "array" },
        { name: "Hash Table", slug: "hash-table" },
      ],
      folderName: "1-NewPath",
      _rev: 2,
      _eventId: "evt-rev-2",
    },
  ]);
  assert.equal((await githubService.readPendingIndexEntries()).length, 0);

  // 3. Subsequent unrelated update must preserve ./1-NewPath/ and Hash Table
  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return jsonResponse(200, repoFiles.get("README.md"));
    }
    const body = JSON.parse(options.body);
    repoFiles.set("README.md", { content: body.content, sha: "sha-unrelated" });
    return jsonResponse(200, {});
  };
  await githubService.updateRootReadmeIndex([
    {
      titleSlug: "add-two-numbers",
      questionFrontendId: "2",
      problemTitle: "Add Two Numbers",
      difficulty: "Medium",
      topicTags: [{ name: "Linked List", slug: "linked-list" }],
      folderName: "2-AddTwoNumbers",
    },
  ]);
  const readmeText = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeText.includes("./1-NewPath/"));
  assert.ok(!readmeText.includes("./1-OldPath/"));
  assert.ok(readmeText.includes("### Hash Table"));
});

test("genuinely newer entry arriving during failed PUT wins, and concurrent different problems serialize cleanly", async () => {
  const store = createMockChromeStorage();
  const repoFiles = new Map();

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return repoFiles.has("README.md")
        ? jsonResponse(200, repoFiles.get("README.md"))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      // Inject genuinely newer _rev: 5 update during failed PUT for _rev: 2
      store.leetcode_tracker_pending_index_entries = [
        {
          key: "two-sum",
          titleSlug: "two-sum",
          questionFrontendId: "1",
          title: "Two Sum",
          difficulty: "Easy",
          topicTags: [
            { name: "Array", slug: "array" },
            { name: "Two Pointers", slug: "two-pointers" },
          ],
          relativePath: "./1-NewestPath/",
          _rev: 5,
        },
      ];
      return jsonResponse(500, { message: "Server Error" });
    }
  };

  const githubService = new GithubService();
  await githubService.init();

  await assert.rejects(() =>
    githubService.updateRootReadmeIndex([
      {
        titleSlug: "two-sum",
        questionFrontendId: "1",
        problemTitle: "Two Sum",
        difficulty: "Easy",
        topicTags: [{ name: "Array", slug: "array" }],
        folderName: "1-NewPath",
        _rev: 2,
      },
    ])
  );
  assert.equal(store.leetcode_tracker_pending_index_entries.length, 1);
  assert.equal(
    store.leetcode_tracker_pending_index_entries[0].relativePath,
    "./1-NewestPath/"
  );

  // Concurrent updates for two different problems serialize via readmeWriteQueue
  store.leetcode_tracker_pending_index_entries = [];
  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return repoFiles.has("README.md")
        ? jsonResponse(200, repoFiles.get("README.md"))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      const body = JSON.parse(options.body);
      repoFiles.set("README.md", {
        content: body.content,
        sha: `sha-${repoFiles.size + 1}`,
      });
      return jsonResponse(200, {});
    }
  };

  const svcA = new GithubService();
  const svcB = new GithubService();
  await Promise.all([
    svcA.updateRootReadmeIndex([
      {
        titleSlug: "two-sum",
        questionFrontendId: "1",
        problemTitle: "Two Sum",
        difficulty: "Easy",
        topicTags: [{ name: "Array", slug: "array" }],
        folderName: "1-TwoSum",
      },
    ]),
    svcB.updateRootReadmeIndex([
      {
        titleSlug: "3sum",
        questionFrontendId: "15",
        problemTitle: "3Sum",
        difficulty: "Medium",
        topicTags: [{ name: "Two Pointers", slug: "two-pointers" }],
        folderName: "15-3Sum",
      },
    ]),
  ]);

  const readmeText = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeText.includes("1. Two Sum"));
  assert.ok(readmeText.includes("15. 3Sum"));
});

test("background messaging failure in content script does not start a competing README writer and preserves pending retry", async () => {
  const store = createMockChromeStorage();
  const repoFiles = new Map();
  let readmeFetchAttempted = false;

  global.window = { location: { href: "https://leetcode.com/problems/two-sum/" } };
  global.document = {};
  global.chrome.runtime.sendMessage = (_msg, cb) => {
    global.chrome.runtime.lastError = { message: "Receiving end does not exist" };
    cb(undefined);
    delete global.chrome.runtime.lastError;
  };

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    const path = url.replace(
      "https://api.github.com/repos/testuser/leetcode-solutions/contents/",
      ""
    );
    if (path === "README.md") {
      readmeFetchAttempted = true;
      return jsonResponse(500, { message: "Should not be called from content script" });
    }
    if (method === "GET") {
      return repoFiles.has(path)
        ? jsonResponse(200, repoFiles.get(path))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      const body = JSON.parse(options.body);
      repoFiles.set(path, { content: body.content, sha: "sha-sol" });
      return jsonResponse(201, {});
    }
  };

  try {
    const githubService = new GithubService();
    const res = await githubService.submitToGitHub(makeProblem());
    assert.equal(res.solutionSynced, true);
    assert.equal(res.indexUpdated, false);
    assert.ok(res.indexError.includes("Receiving end does not exist"));
    assert.equal(readmeFetchAttempted, false);
    const pending = await githubService.readPendingIndexEntries();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].titleSlug, "two-sum");
  } finally {
    delete global.window;
    delete global.document;
  }
});

test("production source-event ordering defeats unversioned stale fallback on both PUT success and failure", async () => {
  const store = createMockChromeStorage();
  const repoFiles = new Map();
  let failReadme = false;

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    const path = url.replace(
      "https://api.github.com/repos/testuser/leetcode-solutions/contents/",
      ""
    );
    if (path === "README.md") {
      if (method === "GET") {
        return repoFiles.has("README.md")
          ? jsonResponse(200, repoFiles.get("README.md"))
          : jsonResponse(404, { message: "Not Found" });
      }
      if (method === "PUT") {
        // Inject an older unversioned fallback entry into pending storage while PUT is in flight
        await new GithubService().persistPendingEvents([
          {
            titleSlug: "two-sum",
            questionFrontendId: "1",
            problemTitle: "Two Sum",
            difficulty: "Easy",
            topicTags: [{ name: "Array", slug: "array" }],
            relativePath: "./1-OldPath/",
          },
        ]);
        if (failReadme) {
          return jsonResponse(500, { message: "Server Error" });
        }
        const body = JSON.parse(options.body);
        repoFiles.set("README.md", {
          content: body.content,
          sha: `sha-${repoFiles.size + 1}`,
        });
        return jsonResponse(200, {});
      }
    }
    if (method === "GET") {
      return repoFiles.has(path)
        ? jsonResponse(200, repoFiles.get(path))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      const body = JSON.parse(options.body);
      repoFiles.set(path, { content: body.content, sha: "sha-sol" });
      return jsonResponse(201, {});
    }
  };

  // Case 1: PUT succeeds using real production sourceEvent created by submitToGitHub
  const svcSuccess = new GithubService();
  const successRes = await svcSuccess.submitToGitHub(
    makeProblem({
      slug: "1-NewPath",
      topicTags: [
        { name: "Array", slug: "array" },
        { name: "Hash Table", slug: "hash-table" },
      ],
    })
  );
  assert.equal(successRes.solutionSynced, true);
  assert.equal(successRes.indexUpdated, true);
  // Stale unversioned fallback must NOT survive or roll back README on unrelated update
  assert.equal((await svcSuccess.readPendingIndexEntries()).length, 0);

  await svcSuccess.submitToGitHub(
    makeProblem({
      slug: "2-AddTwoNumbers",
      titleSlug: "add-two-numbers",
      questionFrontendId: "2",
      problemTitle: "Add Two Numbers",
      difficulty: "Medium",
      topicTags: [{ name: "Linked List", slug: "linked-list" }],
    })
  );
  const readmeAfterSuccess = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeAfterSuccess.includes("./1-NewPath/"));
  assert.ok(!readmeAfterSuccess.includes("./1-OldPath/"));
  assert.ok(readmeAfterSuccess.includes("### Hash Table"));

  // Case 2: PUT fails; newer production sourceEvent must beat unversioned stale fallback
  for (const k of Object.keys(store)) {
    if (k.startsWith("leetcode_tracker_pending_")) delete store[k];
  }
  repoFiles.delete("README.md");
  failReadme = true;
  const svcFail = new GithubService();
  const failRes = await svcFail.submitToGitHub(
    makeProblem({
      slug: "1-NewPath",
      topicTags: [
        { name: "Array", slug: "array" },
        { name: "Hash Table", slug: "hash-table" },
      ],
    })
  );
  assert.equal(failRes.solutionSynced, true);
  assert.equal(failRes.indexUpdated, false);

  const recoveredPending = await svcFail.readPendingIndexEntries();
  assert.equal(recoveredPending.length, 1);
  assert.equal(recoveredPending[0].relativePath, "./1-NewPath/");
  assert.equal(recoveredPending[0].topicTags.length, 2);
});

test("concurrent pending-storage writes from independent contexts preserve distinct problems, same-problem ordering, and legacy migration", async () => {
  const store = createMockChromeStorage({
    // Pre-existing legacy pending entry
    leetcode_tracker_pending_index_entries: [
      {
        titleSlug: "valid-parentheses",
        questionFrontendId: "20",
        title: "Valid Parentheses",
        difficulty: "Easy",
        topicTags: [{ name: "Stack", slug: "stack" }],
        relativePath: "./20-ValidParentheses/",
      },
    ],
  });

  const tabA = new GithubService();
  const tabB = new GithubService();
  await Promise.all([tabA.init(), tabB.init()]);

  // Simulate Tab A and Tab B originating events and failing background messaging concurrently
  const evtA = createSourceEventMeta();
  const evtB = createSourceEventMeta();
  const evtSameOld = createSourceEventMeta();
  const evtSameNew = createSourceEventMeta();

  await Promise.all([
    tabA.persistPendingEvents([
      {
        ...evtA,
        titleSlug: "two-sum",
        questionFrontendId: "1",
        problemTitle: "Two Sum",
        difficulty: "Easy",
        topicTags: [{ name: "Array", slug: "array" }],
        folderName: "1-TwoSum",
      },
    ]),
    tabB.persistPendingEvents([
      {
        ...evtB,
        titleSlug: "add-two-numbers",
        questionFrontendId: "2",
        problemTitle: "Add Two Numbers",
        difficulty: "Medium",
        topicTags: [{ name: "Linked List", slug: "linked-list" }],
        folderName: "2-AddTwoNumbers",
      },
    ]),
    // Deliver newer first, older second for same problem
    tabB.persistPendingEvents([
      {
        ...evtSameNew,
        titleSlug: "3sum",
        questionFrontendId: "15",
        problemTitle: "3Sum",
        difficulty: "Medium",
        topicTags: [
          { name: "Array", slug: "array" },
          { name: "Two Pointers", slug: "two-pointers" },
        ],
        folderName: "15-3SumNew",
      },
    ]),
    tabA.persistPendingEvents([
      {
        ...evtSameOld,
        titleSlug: "3sum",
        questionFrontendId: "15",
        problemTitle: "3Sum",
        difficulty: "Medium",
        topicTags: [{ name: "Array", slug: "array" }],
        folderName: "15-3SumOld",
      },
    ]),
  ]);

  // Verify independent per-event keys were written (4 evt keys + 1 legacy key)
  const evtKeys = Object.keys(store).filter((k) =>
    k.startsWith("leetcode_tracker_pending_evt_")
  );
  assert.equal(evtKeys.length, 4);

  // Background worker recovers all (legacy + Tab A + Tab B + newer 3Sum) in one PUT,
  // while preserving a concurrent Tab C event written while PUT is in flight
  const repoFiles = new Map();
  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      await tabA.persistPendingEvents([
        {
          ...createSourceEventMeta(),
          titleSlug: "merge-intervals",
          questionFrontendId: "56",
          problemTitle: "Merge Intervals",
          difficulty: "Medium",
          topicTags: [{ name: "Sorting", slug: "sorting" }],
          folderName: "56-MergeIntervals",
        },
      ]);
      const body = JSON.parse(options.body);
      repoFiles.set("README.md", { content: body.content, sha: "sha-1" });
      return jsonResponse(201, {});
    }
  };

  const bgService = new GithubService();
  await bgService.init();
  await bgService.updateRootReadmeIndex([]);

  const readmeText = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeText.includes("1. Two Sum"));
  assert.ok(readmeText.includes("2. Add Two Numbers"));
  assert.ok(readmeText.includes("15. 3Sum"));
  assert.ok(readmeText.includes("./15-3SumNew/"));
  assert.ok(!readmeText.includes("./15-3SumOld/"));
  assert.ok(readmeText.includes("20. Valid Parentheses"));

  // Legacy array must be cleaned up, while Tab C's concurrent event survived
  assert.equal(store.leetcode_tracker_pending_index_entries, undefined);
  const remaining = await bgService.readPendingIndexEntries();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].titleSlug, "merge-intervals");
});

test("durable README revision metadata prevents rollback even when chrome.storage.local.remove fails and service restarts", async () => {
  const store = createMockChromeStorage();
  const repoFiles = new Map();
  let allowRemove = false;
  const origRemove = global.chrome.storage.local.remove;
  global.chrome.storage.local.remove = async (keys) => {
    if (!allowRemove) {
      throw new Error("Simulated storage remove failure");
    }
    return origRemove(keys);
  };

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return repoFiles.has("README.md")
        ? jsonResponse(200, repoFiles.get("README.md"))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      const body = JSON.parse(options.body);
      repoFiles.set("README.md", {
        content: body.content,
        sha: `sha-${repoFiles.size + 1}`,
      });
      return jsonResponse(200, {});
    }
  };

  const olderEvt = createSourceEventMeta();
  const newerEvt = createSourceEventMeta();

  // Persist older pending event + genuinely unapplied problem pending event
  const svc1 = new GithubService();
  await svc1.init();
  await svc1.persistPendingEvents([
    {
      ...olderEvt,
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      folderName: "1-OldPath",
    },
  ]);

  // Newer revision succeeds in publishing to GitHub, but pending removal fails!
  await svc1.updateRootReadmeIndex([
    {
      ...newerEvt,
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [
        { name: "Array", slug: "array" },
        { name: "Hash Table", slug: "hash-table" },
      ],
      folderName: "1-NewPath",
    },
  ]);

  // Confirm old pending key is still in storage because remove() threw
  assert.ok((await svc1.readPendingIndexEntries()).length >= 1);

  // Restart service (new instance) + run unrelated update: README must NOT roll back!
  const svcRestarted = new GithubService();
  await svcRestarted.init();
  await svcRestarted.updateRootReadmeIndex([
    {
      ...createSourceEventMeta(),
      titleSlug: "add-two-numbers",
      questionFrontendId: "2",
      problemTitle: "Add Two Numbers",
      difficulty: "Medium",
      topicTags: [{ name: "Linked List", slug: "linked-list" }],
      folderName: "2-AddTwoNumbers",
    },
  ]);

  const readmeAfterRestart = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeAfterRestart.includes("./1-NewPath/"));
  assert.ok(!readmeAfterRestart.includes("./1-OldPath/"));
  assert.ok(readmeAfterRestart.includes("### Hash Table"));
  assert.ok(readmeAfterRestart.includes("2. Add Two Numbers"));

  // Now queue one genuinely unapplied event and allow cleanup to succeed on recovery
  await svcRestarted.persistPendingEvents([
    {
      ...createSourceEventMeta(),
      titleSlug: "3sum",
      questionFrontendId: "15",
      problemTitle: "3Sum",
      difficulty: "Medium",
      topicTags: [{ name: "Two Pointers", slug: "two-pointers" }],
      folderName: "15-3Sum",
    },
  ]);
  allowRemove = true;
  const svcRecovery = new GithubService();
  await svcRecovery.init();
  await svcRecovery.updateRootReadmeIndex([]);

  const finalReadme = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(finalReadme.includes("./1-NewPath/"));
  assert.ok(!finalReadme.includes("./1-OldPath/"));
  assert.ok(finalReadme.includes("15. 3Sum"));
  assert.equal((await svcRecovery.readPendingIndexEntries()).length, 0);
});

test("acknowledged background failure without persisted flag and messaging timeout both persist durable retry records", async () => {
  const store = createMockChromeStorage();
  global.window = { location: { href: "https://leetcode.com/problems/two-sum/" } };
  global.document = {};

  try {
    // 1. Background responds { handled: true, success: false, persisted: false }
    global.chrome.runtime.sendMessage = (_msg, cb) => {
      cb({
        handled: true,
        success: false,
        persisted: false,
        error: "Background init failed",
      });
    };

    const svcAckFail = new GithubService();
    await svcAckFail.init();
    await assert.rejects(
      () =>
        svcAckFail.updateRootReadmeIndex([
          {
            titleSlug: "two-sum",
            questionFrontendId: "1",
            problemTitle: "Two Sum",
            difficulty: "Easy",
            topicTags: [{ name: "Array", slug: "array" }],
            folderName: "1-TwoSum",
          },
        ]),
      /Background init failed/
    );
    const pendingAfterAckFail = await svcAckFail.readPendingIndexEntries();
    assert.equal(pendingAfterAckFail.length, 1);
    assert.equal(pendingAfterAckFail[0].titleSlug, "two-sum");

    // 2. Background never invokes callback -> bounded timeout triggers and persists pending record
    for (const k of Object.keys(store)) {
      if (k.startsWith("leetcode_tracker_pending_")) delete store[k];
    }
    global.chrome.runtime.sendMessage = () => {};
    await assert.rejects(
      () =>
        svcAckFail.delegateIndexUpdateToBackground(
          [
            {
              ...createSourceEventMeta(),
              titleSlug: "add-two-numbers",
              questionFrontendId: "2",
              problemTitle: "Add Two Numbers",
              difficulty: "Medium",
              topicTags: [{ name: "Linked List", slug: "linked-list" }],
              folderName: "2-AddTwoNumbers",
            },
          ],
          { timeoutMs: 25 }
        ),
      /timed out/
    );
    const pendingAfterTimeout = await svcAckFail.readPendingIndexEntries();
    assert.equal(pendingAfterTimeout.length, 1);
    assert.equal(pendingAfterTimeout[0].titleSlug, "add-two-numbers");
  } finally {
    delete global.window;
    delete global.document;
  }
});

test("Priority 1: no-op update advances applied revision watermark and blocks subsequent older delayed events", async () => {
  createMockChromeStorage();
  const repoFiles = new Map();
  let readmePuts = 0;

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return repoFiles.has("README.md")
        ? jsonResponse(200, repoFiles.get("README.md"))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      readmePuts++;
      const body = JSON.parse(options.body);
      repoFiles.set("README.md", {
        content: body.content,
        sha: `sha-${readmePuts}`,
      });
      return jsonResponse(200, {});
    }
  };

  const svc = new GithubService();
  await svc.init();

  // 1. Publish Two Sum at revision 100
  await svc.updateRootReadmeIndex([
    {
      _rev: 100,
      _eventId: "evt-100",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      folderName: "1-TwoSum",
    },
  ]);

  // 2. Newer no-op event (rev 200) with identical visible content MUST advance revision to 200
  const noopAdvance = await svc.updateRootReadmeIndex([
    {
      _rev: 200,
      _eventId: "evt-200",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      folderName: "1-TwoSum",
    },
  ]);
  assert.equal(noopAdvance.updated, true);
  const readmeAt200 = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeAt200.includes('"r":200'));

  // 3. Replaying the exact same event (rev 200, evt-200) is idempotent (0 PUTs)
  const putsBeforeReplay = readmePuts;
  const replay = await svc.updateRootReadmeIndex([
    {
      _rev: 200,
      _eventId: "evt-200",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      folderName: "1-TwoSum",
    },
  ]);
  assert.equal(replay.upToDate, true);
  assert.equal(readmePuts, putsBeforeReplay);

  // 4. Delayed older event (rev 150) with stale path must NOT overwrite rev 200
  const staleRes = await svc.updateRootReadmeIndex([
    {
      _rev: 150,
      _eventId: "evt-150",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      folderName: "1-StaleOld",
    },
  ]);
  assert.equal(staleRes.upToDate, true);
  assert.equal(readmePuts, putsBeforeReplay);

  // 5. Subsequent unrelated update preserves Two Sum at revision 200
  await svc.updateRootReadmeIndex([
    {
      _rev: 250,
      _eventId: "evt-250",
      titleSlug: "add-two-numbers",
      questionFrontendId: "2",
      problemTitle: "Add Two Numbers",
      difficulty: "Medium",
      topicTags: [{ name: "Linked List", slug: "linked-list" }],
      folderName: "2-AddTwoNumbers",
    },
  ]);
  const finalReadme = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(finalReadme.includes("./1-TwoSum/"));
  assert.ok(!finalReadme.includes("./1-StaleOld/"));
  assert.ok(finalReadme.includes('"r":200'));
});

test("Priority 2: authoritative allocator orders same-ms events, equal-rev cleanup spares unapplied events, and deterministic tie-breaker holds", async () => {
  const store = createMockChromeStorage();
  const repoFiles = new Map();

  // 1. Independent contexts calling authoritative allocator in the same millisecond get strictly increasing revisions
  let bgSeq = 0;
  const origDateNow = Date.now;
  Date.now = () => 1700000000000;
  try {
    global.window = { location: { href: "https://leetcode.com/problems/two-sum/" } };
    global.document = {};
    global.chrome.runtime.sendMessage = (msg, cb) => {
      if (msg.type === "allocateSourceRevision") {
        bgSeq += 1;
        cb({ revision: 1700000000000000 + bgSeq });
        return;
      }
      cb({ handled: false });
    };

    const evtCtxA = await GithubService.allocateSourceEventMeta();
    const evtCtxB = await GithubService.allocateSourceEventMeta();
    assert.ok(evtCtxB._rev > evtCtxA._rev);
    assert.notEqual(evtCtxA._eventId, evtCtxB._eventId);
  } finally {
    Date.now = origDateNow;
    delete global.window;
    delete global.document;
  }

  // 2. Equal-revision event arriving during PUT is NOT deleted by cleanup, and different problems stay independent
  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return repoFiles.has("README.md")
        ? jsonResponse(200, repoFiles.get("README.md"))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      // Inject an equal-revision (_rev: 1000) event with a DIFFERENT _eventId and DIFFERENT content while PUT executes
      await new GithubService().persistPendingEvents([
        {
          _rev: 1000,
          _eventId: "evt-z-concurrent",
          titleSlug: "two-sum",
          questionFrontendId: "1",
          problemTitle: "Two Sum",
          difficulty: "Easy",
          topicTags: [
            { name: "Array", slug: "array" },
            { name: "Hash Table", slug: "hash-table" },
          ],
          folderName: "1-ConcurrentPath",
        },
        {
          _rev: 1000,
          _eventId: "evt-other-problem",
          titleSlug: "3sum",
          questionFrontendId: "15",
          problemTitle: "3Sum",
          difficulty: "Medium",
          topicTags: [{ name: "Two Pointers", slug: "two-pointers" }],
          folderName: "15-3Sum",
        },
      ]);
      const body = JSON.parse(options.body);
      repoFiles.set("README.md", {
        content: body.content,
        sha: `sha-${repoFiles.size + 1}`,
      });
      return jsonResponse(200, {});
    }
  };

  const svc = new GithubService();
  await svc.init();
  await svc.updateRootReadmeIndex([
    {
      _rev: 1000,
      _eventId: "evt-a-first",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      folderName: "1-FirstPath",
    },
  ]);

  // Both unapplied equal-revision events (two-sum evt-z-concurrent & 3sum) MUST remain in pending storage
  const remaining = await svc.readPendingIndexEntries();
  assert.equal(remaining.length, 2);
  assert.ok(remaining.some((e) => e._eventId === "evt-z-concurrent"));
  assert.ok(remaining.some((e) => e._eventId === "evt-other-problem"));

  // Next sync applies evt-z-concurrent ("evt-z-concurrent" > "evt-a-first") and 3sum,
  // while a stale _rev: 500 event cannot overwrite either.
  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return jsonResponse(200, repoFiles.get("README.md"));
    }
    const body = JSON.parse(options.body);
    repoFiles.set("README.md", {
      content: body.content,
      sha: `sha-${repoFiles.size + 1}`,
    });
    return jsonResponse(200, {});
  };
  await svc.updateRootReadmeIndex([
    {
      _rev: 500,
      _eventId: "evt-stale-500",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      folderName: "1-Stale500",
    },
  ]);
  const finalReadme = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(finalReadme.includes("./1-ConcurrentPath/"));
  assert.ok(!finalReadme.includes("./1-Stale500/"));
  assert.ok(finalReadme.includes("15. 3Sum"));
  assert.equal((await svc.readPendingIndexEntries()).length, 0);
});

test("Priority 3 & 5: untrusted legacy high _rev loses to source event, and multiplicity-aware legacy cleanup preserves concurrent legacy appends/modifications", async () => {
  const store = createMockChromeStorage({
    leetcode_tracker_pending_index_entries: [
      {
        titleSlug: "two-sum",
        questionFrontendId: "1",
        title: "Two Sum",
        difficulty: "Easy",
        topicTags: [{ name: "Array", slug: "array" }],
        relativePath: "./1-LegacyOld/",
        _rev: 999999999999999, // Untrusted artificial high write-time _rev from old format
        _eventId: "untrusted-old-id",
      },
      {
        titleSlug: "valid-parentheses",
        questionFrontendId: "20",
        title: "Valid Parentheses",
        difficulty: "Easy",
        topicTags: [{ name: "Stack", slug: "stack" }],
        relativePath: "./20-ValidParentheses/",
      },
      {
        titleSlug: "valid-parentheses",
        questionFrontendId: "20",
        title: "Valid Parentheses",
        difficulty: "Easy",
        topicTags: [{ name: "Stack", slug: "stack" }],
        relativePath: "./20-ValidParentheses/",
      },
    ],
  });

  const repoFiles = new Map();
  let failPut = true;
  let modifyLegacyDuringPut = false;

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return repoFiles.has("README.md")
        ? jsonResponse(200, repoFiles.get("README.md"))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      if (modifyLegacyDuringPut) {
        // Older extension context appends a new legacy item, appends a 3rd identical Valid Parentheses,
        // and modifies an existing entry in the legacy array during PUT.
        store.leetcode_tracker_pending_index_entries.push(
          {
            titleSlug: "merge-intervals",
            questionFrontendId: "56",
            title: "Merge Intervals",
            difficulty: "Medium",
            topicTags: [{ name: "Sorting", slug: "sorting" }],
            relativePath: "./56-MergeIntervals/",
          },
          {
            titleSlug: "valid-parentheses",
            questionFrontendId: "20",
            title: "Valid Parentheses",
            difficulty: "Easy",
            topicTags: [{ name: "Stack", slug: "stack" }],
            relativePath: "./20-ValidParentheses/",
          }
        );
      }
      if (failPut) {
        return jsonResponse(500, { message: "Server Error" });
      }
      const body = JSON.parse(options.body);
      repoFiles.set("README.md", {
        content: body.content,
        sha: `sha-${repoFiles.size + 1}`,
      });
      return jsonResponse(200, {});
    }
  };

  const svc = new GithubService();
  await svc.init();
  const realSourceEvent = await GithubService.allocateSourceEventMeta();

  // 1. Failed PUT: newer source event beats legacy untrusted high _rev, AND legacy data is migrated safely without loss
  await assert.rejects(() =>
    svc.updateRootReadmeIndex([
      {
        ...realSourceEvent,
        titleSlug: "two-sum",
        questionFrontendId: "1",
        problemTitle: "Two Sum",
        difficulty: "Easy",
        topicTags: [
          { name: "Array", slug: "array" },
          { name: "Hash Table", slug: "hash-table" },
        ],
        folderName: "1-SourceNew",
      },
    ])
  );

  // Legacy array was migrated to evt_* keys and cleared; source event wins for two-sum, Valid Parentheses preserved
  assert.equal(store.leetcode_tracker_pending_index_entries, undefined);
  const migratedPending = await svc.readPendingIndexEntries();
  assert.equal(migratedPending.length, 2);
  const twoSumPending = migratedPending.find((e) => e.titleSlug === "two-sum");
  assert.equal(twoSumPending.relativePath, "./1-SourceNew/");
  assert.ok(migratedPending.some((e) => e.titleSlug === "valid-parentheses"));

  // 2. Re-seed legacy array with duplicates to test multiplicity-aware cleanup + concurrent legacy append during PUT success
  store.leetcode_tracker_pending_index_entries = [
    {
      titleSlug: "valid-parentheses",
      questionFrontendId: "20",
      title: "Valid Parentheses",
      difficulty: "Easy",
      topicTags: [{ name: "Stack", slug: "stack" }],
      relativePath: "./20-ValidParentheses/",
    },
    {
      titleSlug: "valid-parentheses",
      questionFrontendId: "20",
      title: "Valid Parentheses",
      difficulty: "Easy",
      topicTags: [{ name: "Stack", slug: "stack" }],
      relativePath: "./20-ValidParentheses/",
    },
  ];
  failPut = false;
  modifyLegacyDuringPut = true;

  await svc.updateRootReadmeIndex([]);
  modifyLegacyDuringPut = false;

  // Snapshot consumed 2 copies of Valid Parentheses; the 3rd copy appended during PUT and Merge Intervals MUST survive!
  assert.equal(store.leetcode_tracker_pending_index_entries.length, 2);
  assert.ok(
    store.leetcode_tracker_pending_index_entries.some(
      (e) => e.titleSlug === "merge-intervals"
    )
  );
  assert.ok(
    store.leetcode_tracker_pending_index_entries.some(
      (e) => e.titleSlug === "valid-parentheses"
    )
  );

  // Final recovery consumes the remaining 2 legacy entries cleanly and is idempotent
  await svc.updateRootReadmeIndex([]);
  assert.equal(store.leetcode_tracker_pending_index_entries, undefined);
  const readmeFinal = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeFinal.includes("./1-SourceNew/"));
  assert.ok(!readmeFinal.includes("./1-LegacyOld/"));
  assert.ok(readmeFinal.includes("20. Valid Parentheses"));
  assert.ok(readmeFinal.includes("56. Merge Intervals"));
});

test("Priority 4: persistPendingEvents and background delegation report storage failures truthfully", async () => {
  const store = createMockChromeStorage();
  const svc = new GithubService();
  await svc.init();

  // 1. storage.set succeeds -> truthful { ok: true, count: 1 }
  const okRes = await svc.persistPendingEvents([
    {
      ...createSourceEventMeta(),
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      folderName: "1-TwoSum",
    },
  ]);
  assert.deepEqual(okRes, { ok: true, count: 1 });

  // 2. storage.set rejects -> truthful { ok: false, count: 0, error }
  const origSet = global.chrome.storage.local.set;
  global.chrome.storage.local.set = async () => {
    throw new Error("QuotaExceededError");
  };
  try {
    const failRes = await svc.persistPendingEvents([
      {
        ...createSourceEventMeta(),
        titleSlug: "add-two-numbers",
        questionFrontendId: "2",
        problemTitle: "Add Two Numbers",
        difficulty: "Medium",
        topicTags: [{ name: "Linked List", slug: "linked-list" }],
        folderName: "2-AddTwoNumbers",
      },
    ]);
    assert.equal(failRes.ok, false);
    assert.equal(failRes.count, 0);
    assert.ok(failRes.error.includes("QuotaExceededError"));

    // 3. Content-side delegation handles background { success: false, persisted: false } + storage rejection
    //    without starting a competing writer and surfaces honest error
    global.window = { location: { href: "https://leetcode.com/problems/two-sum/" } };
    global.document = {};
    let readmeFetchCalled = false;
    global.fetch = async (url) => {
      if (url.includes("README.md")) readmeFetchCalled = true;
      return jsonResponse(200, {});
    };
    global.chrome.runtime.sendMessage = (_msg, cb) => {
      cb({
        handled: true,
        success: false,
        persisted: false,
        persistError: "QuotaExceededError",
        error: "GitHub 500",
      });
    };

    let caughtErr = null;
    try {
      await svc.updateRootReadmeIndex([
        {
          ...createSourceEventMeta(),
          titleSlug: "two-sum",
          questionFrontendId: "1",
          problemTitle: "Two Sum",
          difficulty: "Easy",
          topicTags: [{ name: "Array", slug: "array" }],
          folderName: "1-TwoSum",
        },
      ]);
    } catch (err) {
      caughtErr = err;
    }

    assert.ok(caughtErr);
    assert.equal(caughtErr.persisted, false);
    assert.ok(caughtErr.message.includes("pending persistence failed"));
    assert.equal(readmeFetchCalled, false);
  } finally {
    global.chrome.storage.local.set = origSet;
    delete global.window;
    delete global.document;
  }
});

test("equal-rev lower-ID event arriving during PUT stays pending and is cleared when a higher-rev event arrives", async () => {
  createMockChromeStorage();
  const repoFiles = new Map();
  let injectDuringPut = false;

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return repoFiles.has("README.md")
        ? jsonResponse(200, repoFiles.get("README.md"))
        : jsonResponse(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      if (injectDuringPut) {
        injectDuringPut = false;
        await new GithubService().persistPendingEvents([
          {
            _rev: 1000,
            _eventId: "evt-a-later-but-lower",
            titleSlug: "two-sum",
            questionFrontendId: "1",
            problemTitle: "Two Sum",
            difficulty: "Easy",
            topicTags: [
              { name: "Array", slug: "array" },
              { name: "Hash Table", slug: "hash-table" },
            ],
            folderName: "1-LaterLowerPath",
          },
        ]);
      }
      const body = JSON.parse(options.body);
      repoFiles.set("README.md", {
        content: body.content,
        sha: `sha-${repoFiles.size + 1}`,
      });
      return jsonResponse(200, {});
    }
  };

  const svc = new GithubService();
  await svc.init();

  // First PUT publishes higher-ID equal-rev event while lower-ID event arrives mid-PUT
  injectDuringPut = true;
  const firstRes = await svc.updateRootReadmeIndex([
    {
      _rev: 1000,
      _eventId: "evt-z-older-higher",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      folderName: "1-OlderHigherPath",
    },
  ]);
  assert.equal(firstRes.updated, true);
  assert.equal(firstRes.pendingConflicts, 1);

  const pendingAfterFirst = await svc.readPendingIndexEntries();
  assert.equal(pendingAfterFirst.length, 1);
  assert.equal(pendingAfterFirst[0]._eventId, "evt-a-later-but-lower");

  // Second updateRootReadmeIndex([]) must NOT delete the conflict or claim upToDate: true
  const secondRes = await svc.updateRootReadmeIndex([]);
  assert.equal(secondRes.updated, false);
  assert.equal(secondRes.upToDate, false);
  assert.equal(secondRes.pendingConflicts, 1);
  const pendingAfterSecond = await svc.readPendingIndexEntries();
  assert.equal(pendingAfterSecond.length, 1);
  assert.equal(pendingAfterSecond[0]._eventId, "evt-a-later-but-lower");

  // Strictly higher-rev event arrives -> applies and clears the old equal-rev conflict
  const thirdRes = await svc.updateRootReadmeIndex([
    {
      _rev: 2000,
      _eventId: "evt-higher-rev",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [
        { name: "Array", slug: "array" },
        { name: "Hash Table", slug: "hash-table" },
      ],
      folderName: "1-ResolvedPath",
    },
  ]);
  assert.equal(thirdRes.updated, true);
  assert.equal(thirdRes.pendingConflicts, undefined);
  assert.equal((await svc.readPendingIndexEntries()).length, 0);

  const finalReadme = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(finalReadme.includes("./1-ResolvedPath/"));
  assert.ok(finalReadme.includes("### Hash Table"));
});

test("direct equal-rev lower-ID incoming event is persisted for retry and surfaces failure when storage rejects", async () => {
  const store = createMockChromeStorage();
  const repoFiles = new Map();

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return repoFiles.has("README.md")
        ? jsonResponse(200, repoFiles.get("README.md"))
        : jsonResponse(404, { message: "Not Found" });
    }
    const body = JSON.parse(options.body);
    repoFiles.set("README.md", {
      content: body.content,
      sha: `sha-${repoFiles.size + 1}`,
    });
    return jsonResponse(200, {});
  };

  const svc = new GithubService();
  await svc.init();

  // Publish higher-ID event at rev 1000
  await svc.updateRootReadmeIndex([
    {
      _rev: 1000,
      _eventId: "evt-z-published",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [{ name: "Array", slug: "array" }],
      folderName: "1-PublishedPath",
    },
  ]);

  // Direct incoming lower-ID equal-rev event must be persisted and not claim upToDate: true
  const lowerRes = await svc.updateRootReadmeIndex([
    {
      _rev: 1000,
      _eventId: "evt-a-direct-loser",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [
        { name: "Array", slug: "array" },
        { name: "Hash Table", slug: "hash-table" },
      ],
      folderName: "1-DirectLoserPath",
    },
  ]);
  assert.equal(lowerRes.updated, false);
  assert.equal(lowerRes.upToDate, false);
  assert.equal(lowerRes.pendingConflicts, 1);

  const pending = await svc.readPendingIndexEntries();
  assert.equal(pending.length, 1);
  assert.equal(pending[0]._eventId, "evt-a-direct-loser");

  // If persistence fails while storing an unapplied direct incoming loser, surface persisted: false
  for (const k of Object.keys(store)) {
    if (k.startsWith("leetcode_tracker_pending_")) delete store[k];
  }
  const origSet = global.chrome.storage.local.set;
  global.chrome.storage.local.set = async () => {
    throw new Error("Disk full");
  };
  try {
    let caught = null;
    try {
      await svc.updateRootReadmeIndex([
        {
          _rev: 1000,
          _eventId: "evt-a-direct-loser-2",
          titleSlug: "two-sum",
          questionFrontendId: "1",
          problemTitle: "Two Sum",
          difficulty: "Easy",
          topicTags: [{ name: "Array", slug: "array" }],
          folderName: "1-DirectLoserPath2",
        },
      ]);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught);
    assert.equal(caught.persisted, false);
    assert.ok(caught.message.includes("Disk full"));
  } finally {
    global.chrome.storage.local.set = origSet;
  }
});

test("allocateFallbackRevision orders sub-millisecond timestamps and two-context fallback applies later event", async () => {
  const rev1 = allocateFallbackRevision(1700000000000.1);
  const rev2 = allocateFallbackRevision(1700000000000.2);
  assert.ok(Number.isSafeInteger(rev1));
  assert.ok(Number.isSafeInteger(rev2));
  assert.ok(rev2 > rev1);

  // Simulate two independent offline content contexts falling back within the same millisecond
  createMockChromeStorage();
  const repoFiles = new Map();
  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return repoFiles.has("README.md")
        ? jsonResponse(200, repoFiles.get("README.md"))
        : jsonResponse(404, { message: "Not Found" });
    }
    const body = JSON.parse(options.body);
    repoFiles.set("README.md", {
      content: body.content,
      sha: `sha-${repoFiles.size + 1}`,
    });
    return jsonResponse(200, {});
  };

  const origPerf = global.performance;
  let perfNow = 100.1;
  global.performance = {
    timeOrigin: 1700000000000,
    now: () => perfNow,
  };
  global.window = { location: { href: "https://leetcode.com/problems/two-sum/" } };
  global.document = {};
  global.chrome.runtime.sendMessage = (_msg, cb) => cb(undefined);

  try {
    const evtCtxA = await GithubService.allocateSourceEventMeta({ timeoutMs: 10 });
    perfNow = 100.25; // Later in the exact same millisecond
    const evtCtxB = await GithubService.allocateSourceEventMeta({ timeoutMs: 10 });
    assert.ok(evtCtxB._rev > evtCtxA._rev);

    delete global.window;
    delete global.document;

    const svc = new GithubService();
    await svc.init();
    await svc.updateRootReadmeIndex([
      {
        ...evtCtxA,
        titleSlug: "two-sum",
        questionFrontendId: "1",
        problemTitle: "Two Sum",
        difficulty: "Easy",
        topicTags: [{ name: "Array", slug: "array" }],
        folderName: "1-EarlierPath",
      },
    ]);
    await svc.updateRootReadmeIndex([
      {
        ...evtCtxB,
        titleSlug: "two-sum",
        questionFrontendId: "1",
        problemTitle: "Two Sum",
        difficulty: "Easy",
        topicTags: [
          { name: "Array", slug: "array" },
          { name: "Hash Table", slug: "hash-table" },
        ],
        folderName: "1-LaterPath",
      },
    ]);

    const readme = base64ToUtf8(repoFiles.get("README.md").content);
    assert.ok(readme.includes("./1-LaterPath/"));
    assert.ok(!readme.includes("./1-EarlierPath/"));
  } finally {
    global.performance = origPerf;
    delete global.window;
    delete global.document;
  }
});

test("legacy numeric REVISIONS entry allows equal-rev _eventId incoming event to apply cleanly without conflict", async () => {
  createMockChromeStorage();
  const legacyNumericReadme = [
    MANAGED_START,
    "## LeetCode Solutions Index",
    "",
    "_This section is automatically generated by LeetCode Tracker. Do not edit between these markers._",
    "",
    "### Array",
    "- [1. Two Sum](./1-LegacyPath/) — Easy",
    "",
    '<!-- LEETCODE-TRACKER:REVISIONS {"id:1":1000} -->',
    "",
    MANAGED_END,
    "",
  ].join("\n");

  const repoFiles = new Map([
    ["README.md", { content: utf8ToBase64(legacyNumericReadme), sha: "sha-legacy" }],
  ]);

  global.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET") {
      return jsonResponse(200, repoFiles.get("README.md"));
    }
    const body = JSON.parse(options.body);
    repoFiles.set("README.md", {
      content: body.content,
      sha: "sha-upgraded",
    });
    return jsonResponse(200, {});
  };

  const svc = new GithubService();
  await svc.init();
  const res = await svc.updateRootReadmeIndex([
    {
      _rev: 1000,
      _eventId: "evt-a-upgraded",
      titleSlug: "two-sum",
      questionFrontendId: "1",
      problemTitle: "Two Sum",
      difficulty: "Easy",
      topicTags: [
        { name: "Array", slug: "array" },
        { name: "Hash Table", slug: "hash-table" },
      ],
      folderName: "1-TwoSum",
    },
  ]);

  assert.equal(res.updated, true);
  assert.equal(res.pendingConflicts, undefined);
  assert.equal((await svc.readPendingIndexEntries()).length, 0);
  const updatedReadme = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(updatedReadme.includes("./1-TwoSum/"));
  assert.ok(updatedReadme.includes('"e":"evt-a-upgraded"'));
});
