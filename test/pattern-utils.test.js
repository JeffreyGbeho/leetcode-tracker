import { test } from "node:test";
import assert from "node:assert/strict";
import PatternUtils from "../scripts/utils/pattern-utils.js";
import ReadmeUtils from "../scripts/utils/readme-utils.js";

test("maps common LeetCode topic tags to canonical patterns", () => {
  assert.equal(PatternUtils.mapTopic("Array"), "Arrays");
  assert.equal(PatternUtils.mapTopic("Two Pointers"), "Two-Pointers");
  assert.equal(PatternUtils.mapTopic("Sliding Window"), "Sliding-Window");
  assert.equal(PatternUtils.mapTopic("Linked List"), "Linked-List");
  assert.equal(PatternUtils.mapTopic("Heap (Priority Queue)"), "Heap");
  assert.equal(PatternUtils.mapTopic("Dynamic Programming"), "Dynamic-Programming");
  assert.equal(PatternUtils.mapTopic("Math"), "Math");
});

test("returns unique patterns in canonical display order", () => {
  assert.deepEqual(
    PatternUtils.getPatterns(["Hash Table", "Array", "Two Pointers"]),
    ["Arrays", "Two-Pointers"]
  );
});

test("handles tag objects and unknown tags", () => {
  assert.deepEqual(
    PatternUtils.getPatterns([
      { name: "Binary Search Tree" },
      { slug: "binary-search" },
    ]),
    ["Binary-Search", "Trees"]
  );

  assert.deepEqual(PatternUtils.getPatterns(["Unmapped Topic"]), ["Misc"]);
  assert.deepEqual(PatternUtils.getPatterns([]), ["Misc"]);
});

test("README includes pattern and complexity sections", () => {
  const readme = ReadmeUtils.build({
    questionFrontendId: "1",
    problemTitle: "Two Sum",
    difficulty: "Easy",
    titleSlug: "two-sum",
    content: "<p>Find two numbers.</p>",
    topicTags: ["Array", "Two Pointers"],
    timeComplexity: "O(n)",
    spaceComplexity: "O(n)",
  });

  assert.match(readme, /## Pattern\n\nArrays, Two-Pointers/);
  assert.match(readme, /## Time Complexity\n\n`O\(n\)`/);
  assert.match(readme, /## Space Complexity\n\n`O\(n\)`/);
});

test("README falls back to a complexity placeholder when none is provided", () => {
  const readme = ReadmeUtils.build({
    questionFrontendId: "1",
    problemTitle: "Two Sum",
    titleSlug: "two-sum",
    content: "<p>Find two numbers.</p>",
    topicTags: ["Array"],
  });

  assert.match(readme, /## Time Complexity\n\n`O\(\?\)`/);
  assert.match(readme, /## Space Complexity\n\n`O\(\?\)`/);
});
