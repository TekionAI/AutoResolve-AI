// Tekion ARC webhook helpers (task #32, mock integration).
//
// ARC would call POST /api/webhooks/arc/repair-order whenever a repair
// order is created or updated. Each request is signed with HMAC-SHA256 of
// the raw body, using a secret shared with ARC (ARC_WEBHOOK_SECRET):
//   X-ARC-Signature: sha256=<hex digest>
//
// Example payload:
// {
//   "eventId": "evt_01HZX...",
//   "eventType": "repair_order.created",       // or repair_order.updated
//   "occurredAt": "2026-12-01T05:30:00Z",
//   "dealer": { "dealerCode": "DEMO-PNQ-C" },
//   "repairOrder": {
//     "roNumber": "ARC-2026-0042",
//     "priority": "URGENT",                     // LOW | MEDIUM | HIGH | URGENT
//     "customer": { "firstName": "Rakesh", "lastName": "Gupta", "phone": "98220..." },
//     "vehicle": { "make": "Mahindra", "model": "XUV700",
//                  "registrationNumber": "MH12AB2042", "odometer": 51000 },
//     "jobs": [{ "operationName": "Brake Service", "estimatedMinutes": 120 }],
//     "parts": [{ "partNumber": "DEMO-BRK-PAD", "quantity": 4 }]
//   }
// }
const crypto = require("crypto");

const SUPPORTED_EVENTS = ["repair_order.created", "repair_order.updated"];
const PRIORITIES = { LOW: "Low", MEDIUM: "Medium", HIGH: "High", URGENT: "Urgent" };

const signBody = (rawBody, secret) =>
  `sha256=${crypto.createHmac("sha256", secret).update(rawBody).digest("hex")}`;

// Constant-time check of the X-ARC-Signature header.
const verifySignature = (rawBody, header, secret) => {
  if (!secret || !header || typeof header !== "string") return false;

  const expected = Buffer.from(signBody(rawBody, secret));
  const given = Buffer.from(header.trim());

  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
};

const text = (value) =>
  value === undefined || value === null ? undefined : String(value).trim();

const mapPriority = (value) =>
  PRIORITIES[String(value || "").trim().toUpperCase()] || "Medium";

// Turns ARC's repair order into AutoResolve's create-order body.
// partIdByNumber: Map(partNumber -> Part _id). Returns { body, errors }.
const mapArcRepairOrder = (arcOrder = {}, partIdByNumber = new Map()) => {
  const errors = [];
  const customer = arcOrder.customer || {};
  const vehicle = arcOrder.vehicle || {};
  const jobs = Array.isArray(arcOrder.jobs) ? arcOrder.jobs : [];
  const parts = Array.isArray(arcOrder.parts) ? arcOrder.parts : [];

  const roNumber = text(arcOrder.roNumber);
  if (!roNumber) errors.push("repairOrder.roNumber is required");
  if (jobs.length === 0) errors.push("repairOrder.jobs must list at least one job");
  if (parts.length === 0) errors.push("repairOrder.parts must list at least one part");

  const unknownParts = parts
    .map((item) => text(item?.partNumber))
    .filter((partNumber) => !partNumber || !partIdByNumber.has(partNumber));
  if (unknownParts.length) {
    errors.push(`Unknown part number(s): ${unknownParts.map((p) => p || "(blank)").join(", ")}`);
  }

  const name = [text(customer.firstName), text(customer.lastName)]
    .filter(Boolean)
    .join(" ") || text(customer.name);

  const body = {
    roNumber,
    customer: { name, phone: text(customer.phone) },
    vehicle: {
      make: text(vehicle.make),
      model: text(vehicle.model),
      registrationNumber: text(vehicle.registrationNumber),
      mileage: vehicle.odometer === undefined ? undefined : Number(vehicle.odometer),
    },
    operations: jobs.map((job) => ({
      name: text(job?.operationName),
      estimatedDuration: Number(job?.estimatedMinutes),
    })),
    requiredParts: parts.map((item) => ({
      part: partIdByNumber.get(text(item?.partNumber)),
      requiredQuantity: Number(item?.quantity),
    })),
    priority: mapPriority(arcOrder.priority),
  };

  return { body, errors };
};

module.exports = {
  SUPPORTED_EVENTS,
  signBody,
  verifySignature,
  mapPriority,
  mapArcRepairOrder,
};
