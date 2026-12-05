// #70: a manager can't list another dealership's technicians (IDOR guard)
const test = require("node:test");
const assert = require("node:assert/strict");

const Technician = require("../models/Technician");
const { getTechniciansByDealership } = require("../controllers/technicianController");

const OWN = "64b0000000000000000000d1";
const OTHER = "64b0000000000000000000d2";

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

let lastQuery = null;
Technician.find = async (query) => {
  lastQuery = query;
  return [{ name: "Ravi", dealership: query.dealership }];
};

const call = async (paramId) => {
  lastQuery = null;
  const res = fakeRes();
  await getTechniciansByDealership(
    { params: { dealershipId: paramId }, user: { dealership: OWN } },
    res
  );
  return res;
};

test("own dealership: technicians are listed", async () => {
  const res = await call(OWN);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.count, 1);
  assert.equal(String(lastQuery.dealership), OWN);
});

test("another dealership's id is refused before any query", async () => {
  const res = await call(OTHER);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.success, false);
  assert.equal(lastQuery, null);
});

test("junk ids are refused too", async () => {
  for (const junk of ["abc", "", "undefined", `${OWN} `]) {
    const res = await call(junk);
    assert.equal(res.statusCode, 403, `id ${JSON.stringify(junk)}`);
    assert.equal(lastQuery, null);
  }
});
