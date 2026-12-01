// #41: what a 4xx response may tell the client about a caught error.
//
// Controllers used to send `error.message` straight back with a 400. Messages
// we write ourselves ("Recommendation already applied") are meant for users,
// but errors from Mongoose, MongoDB or a bug in our code are not: they show
// schema paths, index names, raw values and stack-like text such as
// "Cast to ObjectId failed for value "abc" (type string) at path "_id"" or
// "E11000 duplicate key error collection: test.parts index: partNumber_1".
//
// clientErrorMessage() keeps our own messages, turns the common database
// errors into short safe ones, and replaces anything else with a generic
// message. sendClientError() sends that, logging the real error with a
// reference ID that is also sent to the client.

const crypto = require("crypto");

const GENERIC_CLIENT_MESSAGE =
  "We couldn't process that request. Please check the details and try again.";

// Text that only ever comes from a library or a bug, never from our own
// messages. Also used by hideServerErrors as a last safety net.
const RAW_ERROR_PATTERN =
  /E11000|duplicate key|Cast to \w+ failed|validation failed|Path `|MongoServerError|MongoNetworkError|buffering timed out|Cannot read propert|Cannot set propert|is not a function|is not defined|is not iterable|Unexpected token|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|\bat \S+ \(.*:\d+:\d+\)/i;

const looksRaw = (message) =>
  typeof message === "string" && RAW_ERROR_PATTERN.test(message);

const newErrorId = () => crypto.randomUUID().slice(0, 8);

// "requiredParts.0.part" -> "required parts part"; "_id" -> "ID"
const readableField = (path = "") => {
  const last = String(path)
    .split(".")
    .filter((piece) => !/^\d+$/.test(piece))
    .join(" ");
  if (!last || last === "_id") return "ID";
  return last
    .replace(/_id$/i, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase()
    .trim();
};

const unique = (items) => [...new Set(items.filter(Boolean))];

// Returns { message, safe }. safe=false means the original message was
// hidden and should be logged.
const clientErrorMessage = (error) => {
  if (!error) return { message: GENERIC_CLIENT_MESSAGE, safe: false };

  // Mongoose: a document failed its schema rules
  if (error.name === "ValidationError" && error.errors) {
    const fields = unique(Object.values(error.errors).map((e) => readableField(e.path)));
    return {
      message: fields.length
        ? `Please check these fields: ${fields.join(", ")}.`
        : "Some of the details are not valid.",
      safe: true,
    };
  }

  // Mongoose: a value of the wrong type, usually a bad ID in the URL
  if (error.name === "CastError") {
    return { message: `Invalid ${readableField(error.path)}.`, safe: true };
  }

  // MongoDB: unique index
  if (error.code === 11000) {
    const fields = unique(Object.keys(error.keyValue || error.keyPattern || {}).map(readableField));
    return {
      message: fields.length
        ? `A record with this ${fields.join(" and ")} already exists.`
        : "That record already exists.",
      safe: true,
    };
  }

  // Our own errors: thrown with `new Error("...")`, or tagged with a 4xx
  // statusCode by httpError(). Library and runtime errors have other names
  // (TypeError, MongoServerError, ...). A raw-looking message is still hidden.
  const ours =
    error.expose === true ||
    (Number(error.statusCode) >= 400 && Number(error.statusCode) < 500) ||
    error.name === "Error";

  if (ours && error.message && !looksRaw(error.message)) {
    return { message: error.message, safe: true };
  }

  return { message: GENERIC_CLIENT_MESSAGE, safe: false };
};

// Use in a catch block instead of res.status(400).json({ message: error.message }).
// A 5xx statusCode on the error is left to hideServerErrors, which masks it.
const sendClientError = (req, res, error, fallbackStatus = 400) => {
  const status = Number(error?.statusCode) || fallbackStatus;

  if (status >= 500) {
    return res.status(status).json({ success: false, message: error?.message });
  }

  const { message, safe } = clientErrorMessage(error);
  if (safe) {
    return res.status(status).json({ success: false, message });
  }

  const errorId = newErrorId();
  console.error(
    `[client error ${errorId}] ${req.method} ${req.originalUrl}:`,
    error?.stack || error?.message || error
  );
  return res.status(status).json({ success: false, message, errorId });
};

module.exports = {
  GENERIC_CLIENT_MESSAGE,
  RAW_ERROR_PATTERN,
  looksRaw,
  newErrorId,
  readableField,
  clientErrorMessage,
  sendClientError,
};
