const jwt = require("jsonwebtoken");
const User = require("../models/User");
const RevokedToken = require("../models/RevokedToken");
const {
  tokenFromRequest,
  passesCsrfCheck,
  allowedOriginsFromEnv,
} = require("../utils/authSession");

class SessionError extends Error {}

// #38: checks signature and expiry, that the user is still active, that the
// token's tokenVersion is current, and that this token wasn't logged out.
const verifySession = async (token) => {
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    throw new SessionError("Invalid or expired token.");
  }

  // A socket ticket is only for the live-updates connection
  if (decoded.purpose) throw new SessionError("Invalid or expired token.");

  const user = await User.findById(decoded.id).select("-password");
  if (!user || !user.isActive) {
    throw new SessionError("User not found or inactive.");
  }

  if ((decoded.tv || 0) !== (user.tokenVersion || 0)) {
    throw new SessionError("Your session has ended. Please log in again.");
  }

  if (decoded.jti && (await RevokedToken.exists({ jti: decoded.jti }))) {
    throw new SessionError("Your session has ended. Please log in again.");
  }

  return { user, decoded };
};

const protect = async (req, res, next) => {
  const { token, source } = tokenFromRequest(req);

  if (!token) {
    return res.status(401).json({
      success: false,
      message: "Not authorized. Token missing.",
    });
  }

  // CSRF: cookie sessions only accept changes from our own frontends
  if (source === "cookie" && !passesCsrfCheck(req, allowedOriginsFromEnv())) {
    return res.status(403).json({
      success: false,
      message: "Request blocked: unknown origin.",
    });
  }

  try {
    const { user, decoded } = await verifySession(token);
    req.user = user;
    req.session = { token, decoded, source };
    return next();
  } catch (error) {
    if (error instanceof SessionError) {
      return res.status(401).json({ success: false, message: error.message });
    }
    return next(error);
  }
};

module.exports = protect;
module.exports.verifySession = verifySession;
module.exports.SessionError = SessionError;
