// Unit tests for cleaning a technician's skills list from a form.
const test = require("node:test");
const assert = require("node:assert/strict");

const { normalizeSkills } = require("../utils/skills");

test("accepts comma-separated text and trims extra spaces", () => {
  assert.deepEqual(normalizeSkills(" Brakes ,  Engine   Oil , "), [
    "Brakes",
    "Engine Oil",
  ]);
});

test("removes duplicates regardless of letter case, keeping the first", () => {
  assert.deepEqual(normalizeSkills(["Brakes", "brakes", "BRAKES", "AC"]), [
    "Brakes",
    "AC",
  ]);
});

test("ignores blanks and non-text values", () => {
  assert.deepEqual(normalizeSkills(["", "  ", 42, null, "Suspension"]), [
    "Suspension",
  ]);
});

test("returns an empty list for missing input", () => {
  assert.deepEqual(normalizeSkills(undefined), []);
  assert.deepEqual(normalizeSkills(null), []);
});

test("rejects a skill that is too long", () => {
  assert.throws(
    () => normalizeSkills(["x".repeat(61)]),
    (error) => error.statusCode === 400 && /too long/.test(error.message)
  );
});

test("rejects more than 30 skills", () => {
  const many = Array.from({ length: 31 }, (_, i) => `Skill ${i}`);

  assert.throws(
    () => normalizeSkills(many),
    (error) => error.statusCode === 400 && /at most 30/.test(error.message)
  );
});
