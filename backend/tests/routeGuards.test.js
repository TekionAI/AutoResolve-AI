// #148: every route has a login check, a role check and, where it takes a
// :dealershipId, a cross-tenant guard. New routes are checked automatically.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { findUnguardedRoutes, listRoutes } = require("../scripts/checkRouteGuards");

test("every real route is guarded or listed with a reason", () => {
  const problems = findUnguardedRoutes();
  assert.deepEqual(problems, [], problems.map((p) => `${p.key}: ${p.problem}`).join("\n"));
});

test("the checker sees every router file and the routes that take a dealership id", () => {
  const routes = listRoutes();
  assert.ok(routes.length > 50, `only ${routes.length} routes found`);
  const tenantRoutes = routes.filter((r) => r.path.includes(":dealershipId"));
  assert.ok(tenantRoutes.length >= 4, "expected the four dealership-id routes");
});

// A throwaway routes/ + controllers/ pair to prove the checker catches mistakes.
const makeFixture = (routeSrc, controllerSrc) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "route-guards-"));
  fs.mkdirSync(path.join(root, "routes"));
  fs.mkdirSync(path.join(root, "controllers"));
  fs.writeFileSync(path.join(root, "routes", "claimRoutes.js"), routeSrc);
  fs.writeFileSync(path.join(root, "controllers", "claimController.js"), controllerSrc);
  return path.join(root, "routes");
};

const HEADER = `
const express = require("express");
const router = express.Router();
const { listClaims } = require("../controllers/claimController");
const protect = require("../middleware/authMiddleware");
const authorize = require("../middleware/roleMiddleware");
`;
const GUARDED_CONTROLLER = `
const listClaims = async (req, res) => {
  if (String(req.params.dealershipId) !== String(req.user.dealership)) {
    return res.status(403).json({ success: false });
  }
  res.json([]);
};
module.exports = { listClaims };
`;

test("a new route with no login check is reported", () => {
  const dir = makeFixture(`${HEADER}router.get("/", listClaims);`, GUARDED_CONTROLLER);
  const problems = findUnguardedRoutes(dir);
  assert.equal(problems.length, 1);
  assert.match(problems[0].problem, /no login check/);
});

test("a new route with login but no role check is reported", () => {
  const dir = makeFixture(`${HEADER}router.get("/", protect, listClaims);`, GUARDED_CONTROLLER);
  const problems = findUnguardedRoutes(dir);
  assert.equal(problems.length, 1);
  assert.match(problems[0].problem, /no role check/);
});

test("a dealership-id route whose controller skips the tenant check is reported", () => {
  const dir = makeFixture(
    `${HEADER}router.get("/dealership/:dealershipId", protect, authorize("Manager"), listClaims);`,
    `const listClaims = async (req, res) => res.json([]);\nmodule.exports = { listClaims };\n`
  );
  const problems = findUnguardedRoutes(dir);
  assert.equal(problems.length, 1);
  assert.match(problems[0].problem, /never checks it against req\.user\.dealership/);
});

test("a fully guarded dealership-id route passes", () => {
  const dir = makeFixture(
    `${HEADER}router.get(\n  "/dealership/:dealershipId",\n  protect,\n  authorize("Manager", "Service Advisor"),\n  listClaims\n);`,
    GUARDED_CONTROLLER
  );
  assert.deepEqual(findUnguardedRoutes(dir), []);
});
