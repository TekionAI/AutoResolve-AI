// #148: every API route must say who may call it.
//
// Reads the route files (no server, no database) and reports any route that:
//   1. has no `protect` (login check) and is not on the PUBLIC list below,
//   2. is logged-in but has no `authorize(...)` role check and is not on the
//      ANY_LOGGED_IN list below,
//   3. takes a :dealershipId in its path but whose controller never compares
//      it with the caller's own dealership (cross-tenant guard, like #70).
//
// New routes are caught automatically: add a route without these and the
// test in tests/routeGuards.test.js fails until it is guarded or listed here
// with a reason.
//
// Run by hand: node scripts/checkRouteGuards.js
const fs = require("fs");
const path = require("path");

// Routes that are public on purpose. Key: "<file> <METHOD> <path>".
const PUBLIC = {
  "authRoutes.js POST /register": "sign-up; rate limited, account waits for manager approval",
  "authRoutes.js POST /login": "login; rate limited",
  "authRoutes.js GET /dealerships": "sign-up dropdown; names only",
  "authRoutes.js POST /verify-email": "email link; rate limited",
  "authRoutes.js POST /resend-verification": "rate limited",
  "authRoutes.js POST /logout": "must clear even an expired cookie",
  "publicStatusRoutes.js GET /status/:token": "customer link; secret token, rate limited",
  "publicStatusRoutes.js POST /status/:token/loaner": "customer answers the loaner offer (#144); secret token, rate limited",
  "webhookRoutes.js POST /arc/repair-order": "Tekion ARC; HMAC signature checked on the raw body",
  "webhookRoutes.js POST /arc/events-receiver": "stand-in ARC receiver; HMAC signature checked",
};

// Routes any logged-in user may call (the controller limits data to the caller).
const ANY_LOGGED_IN = {
  "authRoutes.js GET /me": "own profile",
  "authRoutes.js POST /logout-all": "own sessions",
  "authRoutes.js GET /socket-ticket": "own live-update ticket",
  "dealershipRoutes.js GET /": "dealership names for pickers",
  "dealershipRoutes.js GET /:id": "dealership details for pickers",
  "demoRoutes.js GET /status": "demo banner",
  "notificationRoutes.js GET /": "own notifications",
  "notificationRoutes.js GET /unread-count": "own notifications",
  "notificationRoutes.js PATCH /read-all": "own notifications",
  "notificationRoutes.js PATCH /:id/read": "own notifications",
};

const METHODS = ["get", "post", "put", "patch", "delete"];

// Text of the call starting at `open` (an opening parenthesis), skipping
// strings and comments, up to its matching close.
const readCall = (src, open) => {
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < src.length && src[i] !== quote) i += src[i] === "\\" ? 2 : 1;
    } else if (ch === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
    } else if (ch === "/" && src[i + 1] === "*") {
      i = src.indexOf("*/", i + 2) + 1;
    } else if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return src.slice(open + 1);
};

// Split call arguments on top-level commas.
const splitArgs = (args) => {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < args.length; i += 1) {
    const ch = args[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < args.length && args[i] !== quote) i += args[i] === "\\" ? 2 : 1;
    } else if ("([{".includes(ch)) depth += 1;
    else if (")]}".includes(ch)) depth -= 1;
    else if (ch === "," && depth === 0) {
      out.push(args.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = args.slice(start).trim();
  if (last) out.push(last);
  return out;
};

const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

// All routes in one router file.
const parseRouteFile = (file) => {
  const src = fs.readFileSync(file, "utf8");
  const code = stripComments(src);
  const fileProtected = /router\.use\(\s*protect\b/.test(code);
  const fileAuthorized = /router\.use\([^)]*authorize\(/.test(code);
  const routes = [];
  const re = new RegExp(`router\\.(${METHODS.join("|")})\\s*\\(`, "g");
  let match;
  while ((match = re.exec(src))) {
    const args = splitArgs(readCall(src, match.index + match[0].length - 1));
    const routePath = (args[0] || "").replace(/^["'`]|["'`]$/g, "");
    routes.push({
      file: path.basename(file),
      method: match[1].toUpperCase(),
      path: routePath,
      handler: args[args.length - 1],
      hasProtect: fileProtected || args.some((a) => /^protect$/.test(a)),
      hasAuthorize: fileAuthorized || args.some((a) => /^authorize\(/.test(a)),
    });
  }
  return { routes, src };
};

// Which controller file a handler name was required from in a route file.
const controllerFor = (routeSrc, handler, routesDir) => {
  const re = /const\s*\{([^}]*)\}\s*=\s*require\(\s*["'](\.\.\/controllers\/[^"']+)["']\s*\)/g;
  let match;
  while ((match = re.exec(routeSrc))) {
    const names = match[1].split(",").map((n) => n.split(":").pop().trim());
    if (names.includes(handler)) {
      const file = path.resolve(routesDir, `${match[2]}.js`);
      return fs.existsSync(file) ? file : null;
    }
  }
  return null;
};

// Does the handler compare the :dealershipId param with the caller's dealership?
const checksDealership = (controllerFile, handler) => {
  const src = fs.readFileSync(controllerFile, "utf8");
  const start = src.search(new RegExp(`(const|function)\\s+${handler}\\b`));
  if (start === -1) return false;
  const next = src.slice(start + 1).search(/\n(const|function|exports|module\.exports)\s/);
  const body = src.slice(start, next === -1 ? undefined : start + 1 + next);
  return /req\.user\.dealership/.test(body) && /dealershipId/.test(body);
};

const findUnguardedRoutes = (routesDir = path.join(__dirname, "..", "routes")) => {
  const problems = [];
  const files = fs.readdirSync(routesDir).filter((f) => f.endsWith(".js")).sort();
  for (const name of files) {
    const file = path.join(routesDir, name);
    const { routes, src } = parseRouteFile(file);
    for (const r of routes) {
      const key = `${r.file} ${r.method} ${r.path}`;
      if (!r.hasProtect) {
        if (!PUBLIC[key]) problems.push({ key, problem: "no login check (protect) and not on the PUBLIC list" });
        continue;
      }
      if (!r.hasAuthorize && !ANY_LOGGED_IN[key]) {
        problems.push({ key, problem: "no role check (authorize) and not on the ANY_LOGGED_IN list" });
      }
      if (r.path.includes(":dealershipId")) {
        const controller = controllerFor(src, r.handler, routesDir);
        if (!controller || !checksDealership(controller, r.handler)) {
          problems.push({ key, problem: "takes :dealershipId but the controller never checks it against req.user.dealership" });
        }
      }
    }
  }
  return problems;
};

const listRoutes = (routesDir = path.join(__dirname, "..", "routes")) =>
  fs.readdirSync(routesDir).filter((f) => f.endsWith(".js")).sort()
    .flatMap((name) => parseRouteFile(path.join(routesDir, name)).routes);

module.exports = { findUnguardedRoutes, listRoutes, PUBLIC, ANY_LOGGED_IN };

if (require.main === module) {
  const problems = findUnguardedRoutes();
  const total = listRoutes().length;
  if (problems.length === 0) {
    console.log(`All ${total} routes have a login check, a role check (or a listed reason) and a dealership guard where needed.`);
  } else {
    for (const p of problems) console.log(`${p.key}: ${p.problem}`);
    process.exitCode = 1;
  }
}
