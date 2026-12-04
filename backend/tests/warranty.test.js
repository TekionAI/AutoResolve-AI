// #37: warranty check input
const test = require("node:test");
const assert = require("node:assert/strict");

const { parseSaleDate } = require("../utils/warrantyInput");

test("sale date: empty means not given", () => {
  assert.equal(parseSaleDate(undefined), null);
  assert.equal(parseSaleDate(""), null);
  assert.equal(parseSaleDate(null), null);
});

test("sale date: a real past date is accepted", () => {
  assert.equal(parseSaleDate("2024-03-15").toISOString().slice(0, 10), "2024-03-15");
});

test("sale date: nonsense, future and ancient dates are refused", () => {
  assert.equal(parseSaleDate("not a date"), undefined);
  assert.equal(parseSaleDate("2999-01-01"), undefined);
  assert.equal(parseSaleDate("1950-01-01"), undefined);
});
