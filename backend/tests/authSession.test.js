// #38: httpOnly cookie sessions, CSRF guard and token revocation
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-secret-38";

const jwt = require("jsonwebtoken");
const User = require("../models/User");
const RevokedToken = require("../models/RevokedToken");
const session = require("../utils/authSession");
const protect = require("../middleware/authMiddleware");
const { verifySession } = protect;
const { authenticate } = require("../services/realtimeService");

const USER_ID = "64b000000000000000000001";
const DEALER_ID = "64b0000000000000000000d1";

// Stub the two model calls the session check makes
const useDb = ({ tokenVersion = 0, isActive = true, revoked = [] } = {}) => {
  const user = {
    _id: USER_ID,
    role: "Manager",
    dealership: DEALER_ID,
    isActive,
    tokenVersion,
  };
  User.findById = () => {
    const result = Promise.resolve(user);
    result.select = () => {
      const selected = Promise.resolve(user);
      selected.lean = () => Promise.resolve(user);
      return selected;
    };
    return result;
  };
  RevokedToken.exists = async ({ jti }) => (revoked.includes(jti) ? { _id: 1 } : null);
  return user;
};

const withEnv = (vars, fn) => {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  const restore = () => {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
  let result;
  try {
    result = fn();
  } catch (error) {
    restore();
    throw error;
  }
  // async callers: restore only once their promise settles
  if (result && typeof result.then === "function") return result.finally(restore);
  restore();
  return result;
};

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

const runProtect = async (req) => {
  const res = fakeRes();
  let passed = false;
  await protect({ method: "GET", headers: {}, ...req }, res, () => {
    passed = true;
  });
  return { passed, res };
};

test("cookie options: httpOnly always; SameSite=None forces Secure", () => {
  withEnv({ NODE_ENV: "production", COOKIE_SAMESITE: undefined }, () => {
    const o = session.cookieOptions();
    assert.equal(o.httpOnly, true);
    assert.equal(o.sameSite, "none");
    assert.equal(o.secure, true);
  });
  withEnv({ NODE_ENV: "production", COOKIE_SAMESITE: "lax" }, () => {
    assert.equal(session.cookieOptions().sameSite, "lax");
    assert.equal(session.cookieOptions().secure, true);
  });
  withEnv({ NODE_ENV: "development", COOKIE_SAMESITE: undefined }, () => {
    const o = session.cookieOptions();
    assert.equal(o.sameSite, "lax");
    assert.equal(o.secure, false); // http://localhost keeps working
  });
  withEnv({ NODE_ENV: "development", COOKIE_SAMESITE: "nonsense" }, () => {
    assert.equal(session.cookieOptions().sameSite, "lax");
  });
});

test("readCookie finds our cookie among others and survives junk", () => {
  const header = "theme=dark; ar_session=abc.def.ghi; other=1";
  assert.equal(session.readCookie(header, "ar_session"), "abc.def.ghi");
  assert.equal(session.readCookie("x_ar_session=nope", "ar_session"), null);
  assert.equal(session.readCookie("ar_session=%E0%A4%A", "ar_session"), null);
  assert.equal(session.readCookie(undefined, "ar_session"), null);
});

test("tokenFromRequest prefers an explicit Bearer header over the cookie", () => {
  assert.deepEqual(
    session.tokenFromRequest({ headers: { authorization: "Bearer B", cookie: "ar_session=C" } }),
    { token: "B", source: "bearer" }
  );
  assert.deepEqual(session.tokenFromRequest({ headers: { cookie: "ar_session=C" } }), {
    token: "C",
    source: "cookie",
  });
  assert.deepEqual(session.tokenFromRequest({ headers: {} }), { token: null, source: null });
});

test("CSRF check: unsafe methods need one of our origins", () => {
  const allowed = ["https://app.example"];
  const check = (method, headers) => session.passesCsrfCheck({ method, headers }, allowed);
  assert.equal(check("GET", { origin: "https://evil.example" }), true); // reads change nothing
  assert.equal(check("POST", { origin: "https://app.example" }), true);
  assert.equal(check("POST", { origin: "https://app.example/" }), true);
  assert.equal(check("POST", { origin: "https://evil.example" }), false);
  assert.equal(check("PATCH", { referer: "https://app.example/decision" }), true);
  assert.equal(check("DELETE", { referer: "https://evil.example/x" }), false);
  assert.equal(check("POST", {}), false);
  assert.equal(check("POST", { "x-requested-with": "XMLHttpRequest" }), true);
});

test("session tokens carry a unique jti and the user's tokenVersion", () => {
  const user = { _id: USER_ID, role: "Manager", dealership: DEALER_ID, tokenVersion: 3 };
  const a = jwt.decode(session.signSession(user));
  const b = jwt.decode(session.signSession(user));
  assert.equal(a.tv, 3);
  assert.ok(a.jti && b.jti && a.jti !== b.jti);
  assert.ok(a.exp > a.iat);
});

test("verifySession accepts a current token", async () => {
  useDb({ tokenVersion: 2 });
  const token = session.signSession({ _id: USER_ID, dealership: DEALER_ID, tokenVersion: 2 });
  const { user } = await verifySession(token);
  assert.equal(String(user._id), USER_ID);
});

test("verifySession rejects tokens ended by log out everywhere", async () => {
  useDb({ tokenVersion: 1 });
  const old = session.signSession({ _id: USER_ID, dealership: DEALER_ID, tokenVersion: 0 });
  await assert.rejects(verifySession(old), /session has ended/);
});

test("verifySession rejects a logged-out (revoked) token", async () => {
  const token = session.signSession({ _id: USER_ID, dealership: DEALER_ID });
  useDb({ revoked: [jwt.decode(token).jti] });
  await assert.rejects(verifySession(token), /session has ended/);
});

test("verifySession rejects inactive users, bad signatures and socket tickets", async () => {
  useDb({ isActive: false });
  const token = session.signSession({ _id: USER_ID, dealership: DEALER_ID });
  await assert.rejects(verifySession(token), /inactive/);

  useDb();
  const forged = jwt.sign({ id: USER_ID }, "someone-elses-secret", { expiresIn: "1h" });
  await assert.rejects(verifySession(forged), /Invalid or expired/);

  const ticket = session.signSocketTicket({ _id: USER_ID });
  await assert.rejects(verifySession(ticket), /Invalid or expired/);
});

test("tokens issued before #38 (no tv) still work until they expire", async () => {
  useDb({ tokenVersion: 0 });
  const legacy = jwt.sign({ id: USER_ID, role: "Manager" }, process.env.JWT_SECRET, {
    expiresIn: "1d",
  });
  const { user } = await verifySession(legacy);
  assert.equal(String(user._id), USER_ID);
});

test("protect: cookie session works, and a cross-site change is blocked", async () => {
  useDb();
  const token = session.signSession({ _id: USER_ID, dealership: DEALER_ID });
  await withEnv({ FRONTEND_URL: "https://app.example" }, async () => {
    const ok = await runProtect({ headers: { cookie: `ar_session=${token}` } });
    assert.equal(ok.passed, true);

    const forged = await runProtect({
      method: "POST",
      headers: { cookie: `ar_session=${token}`, origin: "https://evil.example" },
    });
    assert.equal(forged.passed, false);
    assert.equal(forged.res.statusCode, 403);

    const ours = await runProtect({
      method: "POST",
      headers: { cookie: `ar_session=${token}`, origin: "https://app.example" },
    });
    assert.equal(ours.passed, true);

    // Bearer requests can't be forged cross-site, so no origin check
    const bearer = await runProtect({
      method: "POST",
      headers: { authorization: `Bearer ${token}`, origin: "https://evil.example" },
    });
    assert.equal(bearer.passed, true);
  });
});

test("protect: missing or ended sessions get 401", async () => {
  useDb({ tokenVersion: 5 });
  const missing = await runProtect({});
  assert.equal(missing.res.statusCode, 401);

  const old = session.signSession({ _id: USER_ID, dealership: DEALER_ID, tokenVersion: 4 });
  const ended = await runProtect({ headers: { cookie: `ar_session=${old}` } });
  assert.equal(ended.passed, false);
  assert.equal(ended.res.statusCode, 401);
});

test("socket: only a current socket ticket joins the dealership room", async () => {
  const connect = async (auth) => {
    const joined = [];
    let error = null;
    await authenticate({ handshake: { auth }, join: (r) => joined.push(r) }, (e) => {
      error = e || null;
    });
    return { joined, error };
  };

  useDb({ tokenVersion: 1 });
  const ticket = session.signSocketTicket({ _id: USER_ID, tokenVersion: 1 });
  const ok = await connect({ ticket });
  assert.equal(ok.error, null);
  assert.equal(ok.joined.length, 1);
  assert.ok(ok.joined[0].includes(DEALER_ID));

  const sessionToken = session.signSession({ _id: USER_ID, dealership: DEALER_ID, tokenVersion: 1 });
  assert.equal((await connect({ ticket: sessionToken })).error?.message, "unauthorized");
  assert.equal((await connect({ token: sessionToken })).error?.message, "unauthorized");

  const stale = session.signSocketTicket({ _id: USER_ID, tokenVersion: 0 });
  assert.equal((await connect({ ticket: stale })).error?.message, "unauthorized");
});
