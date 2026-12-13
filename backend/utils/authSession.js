// #38: login sessions in an httpOnly cookie, with token revocation.
//
// - Browsers get the JWT in an httpOnly cookie, so page scripts (and any XSS)
//   can never read it. The token is no longer kept in localStorage.
// - API clients (CI smoke test, curl) can still ask for the token in the body
//   with the header "X-Auth-Mode: bearer" and send it as "Authorization: Bearer".
// - Every token carries a jti (its id) and tv (the user's tokenVersion).
//   Logout revokes that one jti; "log out everywhere", deactivation and role
//   changes bump tokenVersion, which ends every older token at once.
// - Socket.IO gets a separate 2-minute "socket ticket", so live updates work
//   even when the browser blocks cross-site cookies on the socket.

const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const COOKIE_NAME = "ar_session";
const SOCKET_TICKET_SECONDS = 120;
const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const isProduction = () => process.env.NODE_ENV === "production";

// COOKIE_SAMESITE: "lax" when the frontend reaches the API on its own domain
// (Render rewrite /api/* -> backend), "none" when it calls the backend's
// onrender.com address directly. Default: none in production, lax locally.
const sameSiteSetting = () => {
  const wanted = String(process.env.COOKIE_SAMESITE || "").trim().toLowerCase();
  if (["lax", "strict", "none"].includes(wanted)) return wanted;
  return isProduction() ? "none" : "lax";
};

const cookieOptions = (expiresAt) => {
  const sameSite = sameSiteSetting();
  return {
    httpOnly: true,
    // SameSite=None is only accepted with Secure; localhost http stays usable
    secure: sameSite === "none" || isProduction(),
    sameSite,
    path: "/",
    ...(expiresAt ? { expires: expiresAt } : {}),
  };
};

const signSession = (user) =>
  jwt.sign(
    {
      id: user._id,
      role: user.role,
      dealership: user.dealership,
      tv: user.tokenVersion || 0,
      jti: crypto.randomUUID(),
    },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || "1d" }
  );

const expiryOf = (token) => {
  const decoded = jwt.decode(token);
  return decoded?.exp ? new Date(decoded.exp * 1000) : null;
};

const setSessionCookie = (res, token) => {
  res.cookie(COOKIE_NAME, token, cookieOptions(expiryOf(token)));
};

const clearSessionCookie = (res) => {
  const { expires, ...options } = cookieOptions();
  res.clearCookie(COOKIE_NAME, options);
};

// Small cookie-header parser (avoids adding cookie-parser as a dependency)
const readCookie = (cookieHeader, name) => {
  if (!cookieHeader) return null;
  for (const part of String(cookieHeader).split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
};

// Bearer header first (explicit API clients), then the browser cookie
const tokenFromRequest = (req) => {
  const header = req.headers?.authorization;
  if (header && header.startsWith("Bearer ")) {
    return { token: header.slice(7).trim(), source: "bearer" };
  }
  const cookie = readCookie(req.headers?.cookie, COOKIE_NAME);
  if (cookie) return { token: cookie, source: "cookie" };
  return { token: null, source: null };
};

const wantsBearerToken = (req) =>
  String(req.get?.("X-Auth-Mode") || req.headers?.["x-auth-mode"] || "")
    .trim()
    .toLowerCase() === "bearer";

// CSRF guard for cookie sessions: a state-changing request must come from one
// of our own frontends. Bearer requests can't be forged by another site.
const originOf = (req) => {
  const origin = req.headers?.origin;
  if (origin) return origin.replace(/\/$/, "");
  const referer = req.headers?.referer;
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
};

const passesCsrfCheck = (req, allowedOrigins) => {
  if (!UNSAFE_METHODS.has(String(req.method).toUpperCase())) return true;
  const origin = originOf(req);
  if (origin) return allowedOrigins.includes(origin);
  // No Origin/Referer (some privacy setups): accept only our XHR header,
  // which a cross-site form or image can't add without a CORS preflight.
  return req.headers?.["x-requested-with"] === "XMLHttpRequest";
};

// Same list server.js uses for CORS
const allowedOriginsFromEnv = () =>
  [
    process.env.FRONTEND_URL,
    ...(process.env.CORS_ORIGINS || "").split(","),
    "http://localhost:5173",
    "http://127.0.0.1:5173",
  ]
    .map((origin) => (origin || "").trim().replace(/\/$/, ""))
    .filter(Boolean);

const signSocketTicket = (user) =>
  jwt.sign(
    { id: user._id, tv: user.tokenVersion || 0, purpose: "socket" },
    process.env.JWT_SECRET,
    { expiresIn: SOCKET_TICKET_SECONDS }
  );

module.exports = {
  COOKIE_NAME,
  SOCKET_TICKET_SECONDS,
  cookieOptions,
  sameSiteSetting,
  signSession,
  setSessionCookie,
  clearSessionCookie,
  readCookie,
  tokenFromRequest,
  wantsBearerToken,
  passesCsrfCheck,
  allowedOriginsFromEnv,
  signSocketTicket,
};
