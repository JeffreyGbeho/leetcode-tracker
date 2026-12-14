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
