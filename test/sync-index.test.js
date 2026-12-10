import { test } from "node:test";
import assert from "node:assert/strict";
import GithubService from "../scripts/services/github-service.js";
import LeetCodeService from "../scripts/services/leetcode-service.js";
import SyncService from "../scripts/services/sync-service.js";
import Problem from "../scripts/models/problem.js";
import {
  utf8ToBase64,
  base64ToUtf8,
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
  assert.equal(store.leetcode_tracker_pending_index_entries.length, 1);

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
  assert.equal(store.leetcode_tracker_pending_index_entries, undefined);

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
            ],
          },
        },
      });
    }
    if (body.query.includes("submissionDetails")) {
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
            },
            topicTags: [
              { tagId: "1", slug: "array", name: "Array" },
              { tagId: "2", slug: "hash-table", name: "Hash Table" },
            ],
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
    { tagId: "1", slug: "array", name: "Array" },
    { tagId: "2", slug: "hash-table", name: "Hash Table" },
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
  assert.equal(store.leetcode_tracker_pending_index_entries.length, 2);

  // Now succeed for two-sum while three-sum is concurrently written again;
  // selective clear must keep three-sum and remove two-sum.
  store.leetcode_tracker_pending_index_entries = [];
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
  assert.equal(store.leetcode_tracker_pending_index_entries.length, 1);
  assert.equal(store.leetcode_tracker_pending_index_entries[0].titleSlug, "three-sum");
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
  const emptySlugProblem = makeProblem({ slug: "", problemTitle: "" });
  emptySlugProblem.questionFrontendId = "";
  emptySlugProblem.titleSlug = "";
  const firstFallbackRes = await freshService.submitToGitHub(emptySlugProblem);
  assert.equal(firstFallbackRes.solutionSynced, true);
  assert.equal(firstFallbackRes.indexUpdated, true);
  assert.ok(emptySlugProblem.slug.startsWith("problem-"));
  assert.ok(
    repoFiles.has(`${emptySlugProblem.slug}/${emptySlugProblem.slug}.js`)
  );
  const readmeAfterFallback = base64ToUtf8(repoFiles.get("README.md").content);
  assert.ok(readmeAfterFallback.includes(`./${emptySlugProblem.slug}/`));

  // A second Problem instance with identical content derives the exact same fallback slug
  const secondEmptySlugProblem = makeProblem({ slug: "", problemTitle: "" });
  secondEmptySlugProblem.questionFrontendId = "";
  secondEmptySlugProblem.titleSlug = "";
  const secondRes = await freshService.submitToGitHub(secondEmptySlugProblem);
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
  assert.equal(store.leetcode_tracker_pending_index_entries.length, 1);
  assert.equal(store.leetcode_tracker_pending_index_entries[0].relativePath, "./1-TwoSum/");
  assert.equal(store.leetcode_tracker_pending_index_entries[0].topicTags.length, 2);

  // Reset to stale pending entry (same titleSlug, old path & tags), then succeed with newer entry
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
  assert.equal(store.leetcode_tracker_pending_index_entries, undefined);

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

  // Second run must remain completely idempotent (0 PUT calls)
  const putsBeforeSecond = putCalls;
  const secondRun = await makeSyncService().startSync();
  assert.equal(secondRun.success, true);
  assert.equal(putCalls, putsBeforeSecond);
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
    store.leetcode_tracker_pending_index_entries = [
      {
        key: "two-sum",
        titleSlug: "two-sum",
        questionFrontendId: "1",
        title: "Two Sum",
        difficulty: "Easy",
        topicTags: [{ name: "Array", slug: "array" }],
        relativePath: "./1-OldPath/",
        _pendingId: "delayed-fresh-looking-pending-id",
        _rev: 1,
      },
    ];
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
      },
    ])
  );
  assert.equal(store.leetcode_tracker_pending_index_entries.length, 1);
  assert.equal(store.leetcode_tracker_pending_index_entries[0].relativePath, "./1-NewPath/");
  assert.equal(store.leetcode_tracker_pending_index_entries[0].topicTags.length, 2);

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
    },
  ]);
  assert.equal(store.leetcode_tracker_pending_index_entries, undefined);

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
    assert.equal(store.leetcode_tracker_pending_index_entries.length, 1);
    assert.equal(store.leetcode_tracker_pending_index_entries[0].titleSlug, "two-sum");
  } finally {
    delete global.window;
    delete global.document;
  }
});
