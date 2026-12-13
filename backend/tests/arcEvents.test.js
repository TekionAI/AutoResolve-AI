const test = require("node:test");
const assert = require("node:assert/strict");

const {
  OUTBOUND_EVENTS,
  readConfig,
  buildEnvelope,
  maskPhone,
  deliverArcEvent,
  emitArcEvent,
} = require("../services/arcEventService");
const { signBody, verifySignature } = require("../services/arcWebhookService");
const { receiveArcEvent } = require("../controllers/arcEventController");

const SECRET = "test-secret";

const envelope = () =>
  buildEnvelope({
    eventType: "parts.eta_changed",
    eventId: "evt_1",
    occurredAt: "2026-12-04T10:00:00Z",
    dealerCode: "PUN-01",
    data: { roNumber: "RO-1001", newEta: "2026-12-05T09:00:00.000Z" },
  });

const fakeEvent = (body = envelope()) => ({
  eventId: "evt_1",
  eventType: "parts.eta_changed",
  body,
  signature: signBody(body, SECRET),
  attempts: 0,
  status: "logged",
  saved: 0,
  async save() {
    this.saved += 1;
  },
});

const fakeRes = () => ({
  code: null,
  body: null,
  status(c) {
    this.code = c;
    return this;
  },
  json(b) {
    this.body = b;
    return this;
  },
});

test("the outbound event types are the ones ARC expects", () => {
  assert.deepEqual(OUTBOUND_EVENTS, [
    "parts.eta_changed",
    "schedule.resequenced",
    "customer.update_drafted",
    "recall.vehicle_identified", // #133
  ]);
});

test("envelope carries id, type, time, source and dealer code", () => {
  const parsed = JSON.parse(envelope());
  assert.equal(parsed.eventId, "evt_1");
  assert.equal(parsed.eventType, "parts.eta_changed");
  assert.equal(parsed.occurredAt, "2026-12-04T10:00:00.000Z");
  assert.equal(parsed.source, "autoresolve-ai");
  assert.deepEqual(parsed.dealer, { dealerCode: "PUN-01" });
  assert.equal(parsed.data.roNumber, "RO-1001");
});

test("the signature verifies on the exact bytes and fails if one byte changes", () => {
  const body = envelope();
  const signature = signBody(body, SECRET);
  assert.match(signature, /^sha256=[0-9a-f]{64}$/);
  assert.equal(verifySignature(Buffer.from(body), signature, SECRET), true);
  assert.equal(verifySignature(Buffer.from(body.replace("RO-1001", "RO-1002")), signature, SECRET), false);
  assert.equal(verifySignature(Buffer.from(body), signature, "other-secret"), false);
});

test("outbound secret falls back to the inbound webhook secret", () => {
  assert.equal(readConfig({ ARC_WEBHOOK_SECRET: "a" }).secret, "a");
  assert.equal(readConfig({ ARC_WEBHOOK_SECRET: "a", ARC_OUTBOUND_SECRET: "b" }).secret, "b");
  assert.equal(readConfig({}).url, null);
  assert.equal(readConfig({ ARC_OUTBOUND_URL: " http://x/y " }).url, "http://x/y");
});

test("only the last four digits of a phone number leave AutoResolve", () => {
  assert.equal(maskPhone("+91 98765 43210"), "******3210");
  assert.equal(maskPhone(null), null);
  assert.equal(maskPhone("12"), null);
});

test("delivery sends the signed body and headers; 2xx is delivered", async () => {
  const event = fakeEvent();
  let sent;
  await deliverArcEvent(event, {
    config: { url: "http://arc.test/events", secret: SECRET },
    send: async (url, body, options) => {
      sent = { url, body, headers: options.headers };
      return { status: 200 };
    },
  });
  assert.equal(sent.url, "http://arc.test/events");
  assert.equal(sent.body, event.body);
  assert.equal(sent.headers["X-ARC-Signature"], event.signature);
  assert.equal(sent.headers["X-ARC-Event"], "parts.eta_changed");
  assert.equal(sent.headers["X-ARC-Event-Id"], "evt_1");
  assert.equal(event.status, "delivered");
  assert.equal(event.responseStatus, 200);
  assert.equal(event.attempts, 1);
  assert.ok(event.deliveredAt);
  assert.equal(event.saved, 1);
});

test("an HTTP error or no answer is recorded as failed, never thrown", async () => {
  const config = { url: "http://arc.test/events", secret: SECRET };
  const rejected = fakeEvent();
  await deliverArcEvent(rejected, { config, send: async () => ({ status: 401 }) });
  assert.equal(rejected.status, "failed");
  assert.match(rejected.lastError, /401/);

  const down = fakeEvent();
  await deliverArcEvent(down, {
    config,
    send: async () => {
      const error = new Error("connect ECONNREFUSED");
      error.code = "ECONNREFUSED";
      throw error;
    },
  });
  assert.equal(down.status, "failed");
  assert.equal(down.lastError, "ECONNREFUSED");
  assert.equal(down.attempts, 1);
});

test("with no ARC URL nothing is sent", async () => {
  const event = fakeEvent();
  let called = false;
  await deliverArcEvent(event, {
    config: { url: null, secret: SECRET },
    send: async () => {
      called = true;
      return { status: 200 };
    },
  });
  assert.equal(called, false);
  assert.equal(event.status, "logged");
});

test("emitting an unknown event type returns null instead of throwing", async () => {
  const result = await emitArcEvent("ro.deleted", { dealershipId: "d1" }, { config: { url: null, secret: null } });
  assert.equal(result, null);
});

test("the stand-in ARC receiver accepts only correctly signed events", () => {
  const previous = { ...process.env };
  process.env.ARC_WEBHOOK_SECRET = SECRET;
  delete process.env.ARC_OUTBOUND_SECRET;
  try {
    const body = envelope();
    const req = (signature, raw = body) => ({
      body: Buffer.from(raw),
      get: (name) => (name === "X-ARC-Signature" ? signature : undefined),
    });

    const ok = fakeRes();
    receiveArcEvent(req(signBody(body, SECRET)), ok);
    assert.equal(ok.code, 200);
    assert.equal(ok.body.eventId, "evt_1");

    const forged = fakeRes();
    receiveArcEvent(req(signBody(body, "wrong")), forged);
    assert.equal(forged.code, 401);

    const unsigned = fakeRes();
    receiveArcEvent(req(undefined), unsigned);
    assert.equal(unsigned.code, 401);
  } finally {
    process.env = previous;
  }
});
