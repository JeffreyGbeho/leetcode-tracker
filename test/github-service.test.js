import { test } from "node:test";
import assert from "node:assert/strict";
import GithubService from "../scripts/services/github-service.js";

function makeService(mode = "flat", problemOverrides = {}) {
  const service = new GithubService();

  service.userConfig = {
    leetcode_tracker_username: "alice",
    leetcode_tracker_repo: "dsa",
    leetcode_tracker_subfolder: "",
    leetcode_tracker_token: "token",
  };
  service.dataConfig = {
    REPOSITORY_URL: "https://api.github.com/repos/",
    HEADERS: { Accept: "application/vnd.github+json" },
  };
  service.folderSegregationMode = mode;
  service.problem = {
    slug: "1-TwoSum",
    difficulty: "Easy",
    language: { extension: ".js", langName: "JavaScript" },
    topicTags: ["Array", "Hash Table"],
    ...problemOverrides,
  };

  return service;
}

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => body,
  };
}

function stubFetch(t, implementation) {
  const originalFetch = global.fetch;

  global.fetch = implementation;

  t.after(() => {
    if (originalFetch === undefined) {
      delete global.fetch;
    } else {
      global.fetch = originalFetch;
    }
  });
}

test("flat mode keeps the historical folder layout", () => {
  const service = makeService("flat");

  assert.equal(
    service.buildGitHubUrl(true),
    "https://api.github.com/repos/alice/dsa/contents/1-TwoSum/1-TwoSum.js"
  );
});

test("pattern mode uses PatternUtils.getPrimaryPattern as the grouping folder", () => {
  const service = makeService("pattern");

  assert.equal(service.getSegregationFolder(), "Arrays");
  assert.equal(
    service.buildGitHubUrl(true),
    "https://api.github.com/repos/alice/dsa/contents/Arrays/1-TwoSum/1-TwoSum.js"
  );
});

test("topic mode uses the first topic tag as the grouping folder", () => {
  const service = makeService("topic", {
    topicTags: ["Hash Table", "Array"],
  });

  assert.equal(service.getSegregationFolder(), "Hash Table");
  assert.equal(
    service.buildGitHubUrl(true),
    "https://api.github.com/repos/alice/dsa/contents/Hash Table/1-TwoSum/1-TwoSum.js"
  );
});

test("segregation folders respect an optional subfolder", () => {
  const service = makeService("pattern");
  service.userConfig.leetcode_tracker_subfolder = "/solutions/";

  assert.equal(
    service.buildGitHubUrl(true),
    "https://api.github.com/repos/alice/dsa/contents/solutions/Arrays/1-TwoSum/1-TwoSum.js"
  );
});

test("unknown or missing topic tags fall back to Misc", () => {
  const patternService = makeService("pattern", { topicTags: [] });
  const topicService = makeService("topic", { topicTags: [] });

  assert.equal(patternService.getSegregationFolder(), "Misc");
  assert.equal(topicService.getSegregationFolder(), "Misc");
});

test("topic folder names are sanitized for repository paths", () => {
  const service = makeService("topic", {
    topicTags: ["Hash Table/Map"],
  });

  assert.equal(service.getSegregationFolder(), "Hash Table/Map");
  assert.equal(service.getProblemFolderPath(), "Hash Table-Map/1-TwoSum");
});

test("DSA Hub groups problems by pattern and orders each group by difficulty", () => {
  const section = GithubService.buildDsaHubIndex([
    {
      slug: "20-ValidParentheses",
      title: "Valid Parentheses",
      difficulty: "Easy",
      topicTags: ["Stack"],
      path: "Stack/20-ValidParentheses",
    },
    {
      slug: "15-3Sum",
      title: "3Sum",
      difficulty: "Medium",
      topicTags: ["Two Pointers"],
      path: "Two-Pointers/15-3Sum",
    },
    {
      slug: "42-TrappingRainWater",
      title: "Trapping Rain Water",
      difficulty: "Hard",
      topicTags: ["Two Pointers"],
      path: "Two-Pointers/42-TrappingRainWater",
    },
    {
      slug: "1-TwoSum",
      title: "Two Sum",
      difficulty: "Easy",
      topicTags: ["Array"],
      path: "Arrays/1-TwoSum",
    },
  ]);

  assert.match(section, /^<!-- DSA_HUB_START -->/);
  assert.match(section, /<!-- DSA_HUB_END -->$/);
  assert.match(section, /## DSA Hub/);

  // Patterns follow the canonical display order from PatternUtils.
  assert.ok(section.indexOf("### Arrays") < section.indexOf("### Two-Pointers"));
  assert.ok(section.indexOf("### Two-Pointers") < section.indexOf("### Stack"));

  // Within a pattern, Easy/Medium/Hard ordering wins over problem number.
  assert.ok(
    section.indexOf("[15. 3Sum](./Two-Pointers/15-3Sum/)") <
      section.indexOf(
        "[42. Trapping Rain Water](./Two-Pointers/42-TrappingRainWater/)"
      )
  );

  // Digit-leading titles must stay intact instead of becoming "3 Sum".
  assert.match(
    section,
    /\| \[15\. 3Sum\]\(\.\/Two-Pointers\/15-3Sum\/\) \| Medium \|/
  );
  assert.doesNotMatch(section, /3 Sum/);

  assert.match(
    section,
    /\| \[1\. Two Sum\]\(\.\/Arrays\/1-TwoSum\/\) \| Easy \|/
  );
});

test("normalizeIndexEntry only splits camelCase for slug-style titles", () => {
  assert.equal(
    GithubService.normalizeIndexEntry({ slug: "15-3Sum" }).title,
    "3Sum"
  );
  assert.equal(
    GithubService.normalizeIndexEntry({ slug: "1-TwoSum" }).title,
    "Two Sum"
  );
  assert.equal(
    GithubService.normalizeIndexEntry({ slug: "215-KthLargestElementInAnArray" })
      .title,
    "Kth Largest Element In An Array"
  );
});

test("DSA Hub entries survive a generate/parse round trip", () => {
  const section = GithubService.buildDsaHubIndex([
    {
      slug: "215-KthLargestElementInAnArray",
      title: "Kth Largest Element in an Array",
      difficulty: "Medium",
      topicTags: ["Heap (Priority Queue)"],
      path: "Heap (Priority Queue)/215-KthLargestElementInAnArray",
    },
  ]);

  const entries = GithubService.parseDsaHubEntries(section);

  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0], {
    slug: "215-KthLargestElementInAnArray",
    number: "215",
    title: "Kth Largest Element in an Array",
    difficulty: "Medium",
    pattern: "Heap",
    path: "Heap (Priority Queue)/215-KthLargestElementInAnArray",
  });
});

test("upsert replaces the generated section but preserves surrounding README content", () => {
  const original = GithubService.buildDsaHubIndex([
    {
      slug: "1-TwoSum",
      title: "Two Sum",
      difficulty: "Easy",
      topicTags: ["Array"],
      path: "Arrays/1-TwoSum",
    },
  ]);
  const existing = `# My Solutions\n\nWelcome!\n\n${original}\n\nKeep this footer.\n`;

  const updated = GithubService.upsertDsaHubSection(existing, [
    {
      slug: "20-ValidParentheses",
      title: "Valid Parentheses",
      difficulty: "Easy",
      topicTags: ["Stack"],
      path: "Stack/20-ValidParentheses",
    },
  ]);

  assert.match(updated, /^# My Solutions\n\nWelcome!/);
  assert.match(updated, /Keep this footer\.\n$/);
  assert.match(updated, /\[20\. Valid Parentheses\]/);
  assert.equal(
    (updated.match(/<!-- DSA_HUB_START -->/g) || []).length,
    1,
    "the marker section must be replaced, not duplicated"
  );
});

test("merging entries updates an existing problem instead of duplicating it", () => {
  const existing = GithubService.parseDsaHubEntries(
    GithubService.buildDsaHubIndex([
      {
        slug: "1-TwoSum",
        title: "Two Sum",
        difficulty: "Easy",
        topicTags: ["Array"],
        path: "Arrays/1-TwoSum",
      },
    ])
  );

  const merged = GithubService.mergeDsaHubEntries(existing, [
    {
      slug: "1-TwoSum",
      title: "Two Sum",
      difficulty: "Medium",
      topicTags: ["Array"],
      path: "Arrays/1-TwoSum",
    },
    {
      slug: "20-ValidParentheses",
      title: "Valid Parentheses",
      difficulty: "Easy",
      topicTags: ["Stack"],
      path: "Stack/20-ValidParentheses",
    },
  ]);

  assert.equal(merged.length, 2);
  assert.equal(
    merged.find((entry) => entry.slug === "1-TwoSum").difficulty,
    "Medium"
  );

  const section = GithubService.buildDsaHubIndex(merged);

  assert.equal(
    (section.match(/\[1\. Two Sum\]/g) || []).length,
    1,
    "the same problem must appear only once"
  );
});

test("updateDsaHubIndex creates a root README when none exists", async (t) => {
  const service = makeService("pattern");
  const calls = [];

  stubFetch(t, async (url, options = {}) => {
    calls.push({ url, options });

    if (options.method === "GET") {
      return jsonResponse({}, { ok: false, status: 404 });
    }

    return jsonResponse({}, { ok: true, status: 201 });
  });

  await service.updateDsaHubIndex();

  assert.equal(calls.length, 2);
  assert.equal(
    calls[0].url,
    "https://api.github.com/repos/alice/dsa/contents/README.md"
  );
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[1].options.method, "PUT");

  const body = JSON.parse(calls[1].options.body);
  const content = service.base64ToUtf8(body.content);

  assert.equal(body.sha, undefined);
  assert.match(content, /## DSA Hub/);
  assert.match(
    content,
    /\| \[1\. Two Sum\]\(\.\/Arrays\/1-TwoSum\/\) \| Easy \|/
  );
});

test("updateDsaHubIndex merges new problems into an existing README", async (t) => {
  const service = makeService("pattern");
  const oldProblem = {
    slug: "20-ValidParentheses",
    title: "Valid Parentheses",
    difficulty: "Easy",
    topicTags: ["Stack"],
    path: "Stack/20-ValidParentheses",
  };
  const existing = `# My Solutions\n\nWelcome!\n\n${GithubService.buildDsaHubIndex(
    [oldProblem]
  )}\n\nKeep this footer.\n`;
  const calls = [];

  stubFetch(t, async (url, options = {}) => {
    calls.push({ url, options });

    if (options.method === "GET") {
      return jsonResponse({
        content: Buffer.from(existing, "utf8").toString("base64"),
        sha: "existing-sha",
      });
    }

    return jsonResponse({}, { ok: true, status: 200 });
  });

  await service.updateDsaHubIndex();

  const putCall = calls.find((call) => call.options.method === "PUT");
  const body = JSON.parse(putCall.options.body);
  const content = service.base64ToUtf8(body.content);

  assert.equal(body.sha, "existing-sha");
  assert.match(content, /^# My Solutions\n\nWelcome!/);
  assert.match(content, /Keep this footer\.\n$/);
  assert.match(content, /\[20\. Valid Parentheses\]/);
  assert.match(content, /\[1\. Two Sum\]/);
  assert.equal((content.match(/<!-- DSA_HUB_START -->/g) || []).length, 1);
});

test("updateDsaHubIndex skips the commit when the README is already current", async (t) => {
  const service = makeService("pattern");
  service.problem.path = "Arrays/1-TwoSum";

  const current = `${GithubService.buildDsaHubIndex([service.problem])}\n`;
  const calls = [];

  stubFetch(t, async (url, options = {}) => {
    calls.push({ url, options });

    return jsonResponse({
      content: Buffer.from(current, "utf8").toString("base64"),
      sha: "current-sha",
    });
  });

  const result = await service.updateDsaHubIndex();

  assert.equal(result, null);
  assert.equal(
    calls.filter((call) => call.options.method === "PUT").length,
    0
  );
});
