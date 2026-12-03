// #15: never send internal error details to clients.
//
// Controllers across the app do `res.status(500).json({ message: error.message })`.
// Instead of editing every controller, `hideServerErrors` watches every JSON
// response: if the status is 500 or above, the real message is logged on the
// server and the client gets a short generic message plus a reference ID.
// 4xx messages ("Invalid dealership ID", "User already exists") are written for
// users on purpose, so they pass through, unless (#41) they look like a raw
// database or runtime error, which is logged and replaced the same way.
// Controllers should send 4xx errors with sendClientError (utils/clientError);
// this check is the safety net for any that still send error.message.

const {
  GENERIC_CLIENT_MESSAGE,
  looksRaw,
  newErrorId,
} = require("../utils/clientError");

const GENERIC_MESSAGE = "Something went wrong. Please try again.";

const logError = (errorId, req, detail) => {
  console.error(
    `[error ${errorId}] ${req.method} ${req.originalUrl}:`,
    detail instanceof Error ? detail.stack || detail.message : detail
  );
};

// Register BEFORE the routes
const hideServerErrors = (req, res, next) => {
  const originalJson = res.json.bind(res);

  res.json = (body) => {
    if (res.statusCode >= 500) {
      const errorId = newErrorId();
      logError(errorId, req, body?.message || body?.error || body);

      return originalJson({
        success: false,
        message: GENERIC_MESSAGE,
        errorId,
      });
    }

    // #41: a 4xx that still carries a raw library or runtime message
    if (res.statusCode >= 400 && body && looksRaw(body.message)) {
      const errorId = newErrorId();
      logError(errorId, req, body.message);

      return originalJson({
        success: false,
        message: GENERIC_CLIENT_MESSAGE,
        errorId,
      });
    }

    return originalJson(body);
  };

  next();
};

// Register AFTER the routes: unknown /api paths get JSON, not Express's HTML page
const apiNotFound = (req, res) => {
  res.status(404).json({
    success: false,
    message: "Route not found.",
  });
};

// Register LAST: errors thrown or passed to next(), including bad JSON bodies.
// Express's default handler would send an HTML page with the stack trace.
// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);

  if (err.type === "entity.parse.failed") {
    return res.status(400).json({
      success: false,
      message: "Request body is not valid JSON.",
    });
  }

  if (err.type === "entity.too.large") {
    return res.status(413).json({
      success: false,
      message: "Request body is too large.",
    });
  }

  const status = err.status || err.statusCode || 500;

  if (status < 500) {
    return res.status(status).json({
      success: false,
      message: err.expose ? err.message : "Bad request.",
    });
  }

  // 500s are masked and logged by hideServerErrors
  return res.status(500).json({ success: false, message: err.message });
};

module.exports = { hideServerErrors, apiNotFound, errorHandler };