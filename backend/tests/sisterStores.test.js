// Unit tests for sister-store transfer times and reliability (task #26).
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  DEFAULT_RELIABILITY,
  haversineKm,
  estimateTransferHours,
  deliveryScore,
  reliabilityFromScores,
} = require("../services/sisterStoreService");

const PUNE_CENTRAL = { city: "Pune", state: "Maharashtra", coordinates: { lat: 18.559, lng: 73.7868 } };
const PUNE_EAST = { city: "Pune", state: "Maharashtra", coordinates: { lat: 18.5515, lng: 73.9348 } };
const MUMBAI_WEST = { city: "Mumbai", state: "Maharashtra", coordinates: { lat: 19.1364, lng: 72.8296 } };

test("distance between Pune and Mumbai stores is about right", () => {
  const km = haversineKm(MUMBAI_WEST.coordinates, PUNE_CENTRAL.coordinates);
  assert.ok(km > 110 && km < 130, `got ${km}`);
});

test("a cross-town transfer takes 1.5 h, Mumbai to Pune 4 h", () => {
  assert.equal(estimateTransferHours(PUNE_EAST, PUNE_CENTRAL), 1.5);
  assert.equal(estimateTransferHours(MUMBAI_WEST, PUNE_CENTRAL), 4);
});

test("a transfer never takes less than an hour", () => {
  assert.equal(estimateTransferHours(PUNE_CENTRAL, PUNE_CENTRAL), 1);
});

test("without coordinates: same city 2 h, same state 6 h, elsewhere 24 h", () => {
  assert.equal(estimateTransferHours({ city: "Pune" }, { city: " pune " }), 2);
  assert.equal(
    estimateTransferHours(
      { city: "Nagpur", state: "Maharashtra" },
      { city: "Pune", state: "Maharashtra" }
    ),
    6
  );
  assert.equal(
    estimateTransferHours({ city: "Delhi", state: "Delhi" }, PUNE_CENTRAL),
    24
  );
  // One side with coordinates is not enough to measure a distance.
  assert.equal(estimateTransferHours({ city: "Pune" }, PUNE_CENTRAL), 2);
});

const delivered = ({ ordered = 4, damaged = 0, expected, received }) => ({
  orderedQuantity: ordered,
  damagedQuantity: damaged,
  expectedAt: expected,
  receipts: [{ receivedAt: received }],
});

test("an on-time, undamaged transfer scores 100", () => {
  assert.equal(
    deliveryScore(
      delivered({ expected: "2026-12-01T10:00:00Z", received: "2026-12-01T09:40:00Z" })
    ),
    100
  );
});

test("lateness costs 10 points an hour, at most 60", () => {
  assert.equal(
    deliveryScore(
      delivered({ expected: "2026-12-01T10:00:00Z", received: "2026-12-01T12:00:00Z" })
    ),
    80
  );
  assert.equal(
    deliveryScore(
      delivered({ expected: "2026-12-01T10:00:00Z", received: "2026-12-03T10:00:00Z" })
    ),
    40
  );
});

test("damaged units cost their share", () => {
  assert.equal(
    deliveryScore(
      delivered({ damaged: 1, expected: "2026-12-01T10:00:00Z", received: "2026-12-01T09:00:00Z" })
    ),
    75
  );
});

test("the score never goes below zero", () => {
  assert.equal(
    deliveryScore(
      delivered({ damaged: 4, expected: "2026-12-01T10:00:00Z", received: "2026-12-05T10:00:00Z" })
    ),
    0
  );
});

test("reliability starts at the default and moves with history", () => {
  assert.equal(reliabilityFromScores([]), DEFAULT_RELIABILITY);
  assert.equal(reliabilityFromScores([100, 100, 100, 100, 100]), 96);
  // One bad delivery dents a new store's score, it does not wreck it.
  assert.equal(reliabilityFromScores([40]), 78);
  assert.equal(reliabilityFromScores([30, 30, 30]), 60);
  // Unscorable records are ignored.
  assert.equal(reliabilityFromScores([null, NaN]), DEFAULT_RELIABILITY);
});
