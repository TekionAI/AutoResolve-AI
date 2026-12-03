// #41: 4xx responses never carry raw database or runtime error text.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GENERIC_CLIENT_MESSAGE,
  clientErrorMessage,
  sendClientError,
  looksRaw,
} = require("../utils/clientError");
const { hideServerErrors } = require("../middleware/errorHandling");

const fakeRes = () => {
  const res = { statusCode: 200, body: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  return res;
};
const req = { method: "POST", originalUrl: "/api/parts" };

const quietly = (fn) => {
  const original = console.error;
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.error = original;
  }
};

test("keeps messages we wrote ourselves", () => {
  const { message, safe } = clientErrorMessage(new Error("Recommendation already applied"));
  assert.equal(message, "Recommendation already applied");
  assert.equal(safe, true);
});

test("keeps a message tagged with a 4xx statusCode", () => {
  const error = new RangeError("Delay must be between 1 and 720 hours");
  error.statusCode = 400;
  assert.equal(clientErrorMessage(error).message, "Delay must be between 1 and 720 hours");
});

test("turns a Mongoose validation error into field names only", () => {
  const error = {
    name: "ValidationError",
    message: "Part validation failed: partNumber: Path `partNumber` is required.",
    errors: {
      partNumber: { path: "partNumber" },
      "requiredParts.0.requiredQuantity": { path: "requiredParts.0.requiredQuantity" },
    },
  };
  const { message } = clientErrorMessage(error);
  assert.equal(message, "Please check these fields: part number, required parts required quantity.");
  assert.doesNotMatch(message, /Path|validation failed/);
});

test("turns a CastError into 'Invalid ID.'", () => {
  const error = {
    name: "CastError",
    path: "_id",
    message: 'Cast to ObjectId failed for value "abc" (type string) at path "_id"',
  };
  assert.equal(clientErrorMessage(error).message, "Invalid ID.");
});

test("turns a duplicate key error into a plain sentence", () => {
  const error = {
    name: "MongoServerError",
    code: 11000,
    keyValue: { partNumber: "BRK-001" },
    message: "E11000 duplicate key error collection: test.parts index: partNumber_1",
  };
  const { message } = clientErrorMessage(error);
  assert.equal(message, "A record with this part number already exists.");
  assert.doesNotMatch(message, /BRK-001|E11000|test\.parts/);
});

test("hides runtime errors behind a generic message", () => {
  const { message, safe } = clientErrorMessage(
    new TypeError("Cannot read properties of undefined (reading 'quantity')")
  );
  assert.equal(message, GENERIC_CLIENT_MESSAGE);
  assert.equal(safe, false);
});

test("hides a plain Error whose text is raw", () => {
  const error = new Error("connect ECONNREFUSED 127.0.0.1:27017");
  assert.equal(clientErrorMessage(error).message, GENERIC_CLIENT_MESSAGE);
});

test("sendClientError sends 400 with an errorId when it hides something", () => {
  const res = fakeRes();
  quietly(() => sendClientError(req, res, new TypeError("x is not a function")));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, GENERIC_CLIENT_MESSAGE);
  assert.match(res.body.errorId, /^[0-9a-f]{8}$/);
});

test("sendClientError keeps the error's own 4xx status", () => {
  const error = new Error("Repair order not found");
  error.statusCode = 404;
  const res = fakeRes();
  sendClientError(req, res, error);
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { success: false, message: "Repair order not found" });
});

test("hideServerErrors replaces a raw message on any 4xx", () => {
  const res = fakeRes();
  hideServerErrors(req, res, () => {});
  quietly(() =>
    res.status(400).json({ success: false, message: "E11000 duplicate key error collection" })
  );
  assert.equal(res.body.message, GENERIC_CLIENT_MESSAGE);
  assert.ok(res.body.errorId);
});

test("hideServerErrors leaves our own 4xx messages alone", () => {
  const res = fakeRes();
  hideServerErrors(req, res, () => {});
  res.status(409).json({ success: false, message: "User already exists" });
  assert.deepEqual(res.body, { success: false, message: "User already exists" });
});

test("looksRaw does not flag ordinary sentences", () => {
  for (const text of [
    "Insufficient stock for Brake Pad",
    "Invalid dealership ID",
    "This delivery has already been fully received",
    "Quantity must be at least 1",
  ]) {
    assert.equal(looksRaw(text), false, text);
  }
});
