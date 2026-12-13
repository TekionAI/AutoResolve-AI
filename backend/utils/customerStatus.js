// #53: pure helpers for the customer live status page and the customer
// messages sent when a part's ETA changes. No database access here, so the
// rules can be unit-tested on their own.
//
// The page is public (the link is the only key), so it shows only what the
// customer already knows or needs: no prices, no supplier names, no staff
// names, no internal notes, and a masked registration number.

const crypto = require("crypto");
const { publicLoaner } = require("./loaner");

const STAGES = [
  "Checked in",
  "Waiting for parts",
  "Scheduled",
  "In service",
  "Ready for pickup",
];

const DEFAULT_TIME_ZONE = "Asia/Kolkata";
const HOUR_MS = 60 * 60 * 1000;

// Changes smaller than this are not worth a message to the customer.
const MIN_CHANGE_MINUTES = 30;

// A finished job's link stops working after this many days.
const LINK_DAYS_AFTER_COMPLETION = 14;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

// 16 random bytes -> 22 URL-safe characters: not guessable, short enough for an SMS.
const newStatusToken = () => crypto.randomBytes(16).toString("base64url");

const isValidStatusToken = (token) =>
  typeof token === "string" && TOKEN_PATTERN.test(token);

const statusLink = (token, frontendUrl = process.env.FRONTEND_URL) => {
  const base = String(frontendUrl || "http://localhost:5173")
    .split(",")[0]
    .trim()
    .replace(/\/$/, "");
  return `${base}/status/${token}`;
};

// Where the job is, as the customer would describe it.
const stageFor = (repairOrder = {}) => {
  const status = repairOrder.status;
  if (status === "Cancelled") return { index: -1, label: "Cancelled", cancelled: true };

  let index = 0;
  if (status === "Completed") index = 4;
  else if (status === "In Progress") index = 3;
  else if (status === "Waiting for Parts") index = 1;
  else if (status === "Ready for Service") index = 2;
  else if (repairOrder.scheduledStart) index = 2;

  return { index, label: STAGES[index], cancelled: false };
};

// "MH12AB4321" -> "MH12 •• 4321". Enough for the customer to recognise
// their car, not enough to identify it from the page.
const maskRegistration = (registration = "") => {
  const plain = String(registration).replace(/[\s-]/g, "").toUpperCase();
  if (plain.length < 6) return plain ? "••••" : "";
  return `${plain.slice(0, 4)} •• ${plain.slice(-4)}`;
};

const firstName = (name = "") => String(name).trim().split(/\s+/)[0] || "there";

const workMinutes = (repairOrder = {}) =>
  (repairOrder.operations || []).reduce(
    (sum, operation) => sum + (Number(operation.estimatedDuration) || 0),
    0
  );

const toDate = (value) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

// When the car should be ready. The later of the schedule's own estimate and
// "last part arrives + the work still to do". Null when there is nothing to go on.
const estimateReadyBy = ({ repairOrder = {}, deliveries = [], now = new Date() }) => {
  const status = repairOrder.status;
  if (status === "Completed" || status === "Cancelled") return null;

  const candidates = [];
  const scheduled = toDate(repairOrder.estimatedCompletion);
  if (scheduled) candidates.push(scheduled);

  const lastPart = deliveries
    .map((delivery) => toDate(delivery.expectedAt))
    .filter(Boolean)
    .sort((a, b) => b - a)[0];

  if (lastPart && status !== "In Progress") {
    const start = lastPart > now ? lastPart : now;
    candidates.push(new Date(start.getTime() + workMinutes(repairOrder) * 60 * 1000));
  }

  if (!candidates.length) return null;
  return new Date(Math.max(...candidates.map((date) => date.getTime())));
};

// "Wed 3 Dec, 2:00 pm"
const formatWhen = (date, timeZone = DEFAULT_TIME_ZONE) => {
  const value = toDate(date);
  if (!value) return null;
  return value
    .toLocaleString("en-IN", {
      timeZone: timeZone || DEFAULT_TIME_ZONE,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
    .replace(/\b(AM|PM)\b/, (m) => m.toLowerCase());
};

const minutesBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 60000);

// Is an ETA change big enough to tell the customer about?
const isWorthTelling = (previousEta, newEta) => {
  if (!toDate(newEta)) return false;
  if (!toDate(previousEta)) return true;
  return Math.abs(minutesBetween(previousEta, newEta)) >= MIN_CHANGE_MINUTES;
};

// The SMS text and the one-line summary shown on the status page.
// kind "parts_ordered": the first ETA, when a plan to get the part is applied.
// kind "eta_change": the supplier moved the ETA.
const etaChangeMessage = ({
  repairOrder = {},
  partName = "a part",
  previousEta = null,
  newEta,
  readyBy = null,
  link = null,
  timeZone = DEFAULT_TIME_ZONE,
  kind = "eta_change",
}) => {
  const later = !previousEta || toDate(newEta) > toDate(previousEta);
  const when = formatWhen(newEta, timeZone);
  const ready = readyBy ? formatWhen(readyBy, timeZone) : null;
  const car = [repairOrder.vehicle?.model, maskRegistration(repairOrder.vehicle?.registrationNumber)]
    .filter(Boolean)
    .join(" ");
  const name = firstName(repairOrder.customer?.name);
  const readyLine = ready ? ` We expect your car to be ready by ${ready}.` : "";
  const track = link ? ` Track it live: ${link}` : "";

  if (kind === "parts_ordered") {
    return {
      text: `Hi ${name}, we have arranged the ${partName} for your ${car || "car"}. It is expected ${when}.${readyLine}${track}`,
      summary: `Part arranged: ${partName} expected ${when}.${ready ? ` Ready-by: ${ready}.` : ""}`,
    };
  }

  const partLine = later
    ? `the ${partName} for your ${car || "car"} is delayed and is now expected ${when}`
    : `good news: the ${partName} for your ${car || "car"} is now arriving earlier, ${when}`;
  const newReadyLine = ready ? ` We now expect your car to be ready by ${ready}.` : "";
  const sorry = later ? " Sorry for the wait." : "";

  const text = `Hi ${name}, ${partLine}.${newReadyLine}${sorry}${track}`;

  const summary = later
    ? `Part delayed: ${partName} now expected ${when}.${ready ? ` New ready-by: ${ready}.` : ""}`
    : `Part arriving earlier: ${partName} now expected ${when}.${ready ? ` New ready-by: ${ready}.` : ""}`;

  return { text, summary };
};

// Has a finished job's link run out?
const linkExpired = (repairOrder = {}, now = new Date()) => {
  if (!["Completed", "Cancelled"].includes(repairOrder.status)) return false;
  const closedAt = toDate(repairOrder.updatedAt);
  if (!closedAt) return false;
  return now.getTime() - closedAt.getTime() > LINK_DAYS_AFTER_COMPLETION * 24 * HOUR_MS;
};

// The whole public view. Everything sent to the browser goes through here.
const buildPublicStatus = ({
  repairOrder = {},
  dealership = {},
  deliveries = [],
  now = new Date(),
}) => {
  const timeZone = dealership.timeZone || DEFAULT_TIME_ZONE;
  const stage = stageFor(repairOrder);
  const readyBy = estimateReadyBy({ repairOrder, deliveries, now });

  const partsOnTheWay =
    repairOrder.status === "Waiting for Parts" || repairOrder.status === "Created"
      ? deliveries.map((delivery) => ({
          name: delivery.part?.name || "Part",
          status: delivery.status === "Ordered" ? "Ordered" : "On the way",
          expectedAt: toDate(delivery.expectedAt),
        }))
      : [];

  const updates = [...(repairOrder.customerUpdates || [])]
    .filter((update) => update.summary)
    .sort((a, b) => toDate(b.createdAt) - toDate(a.createdAt))
    .slice(0, 10)
    .map((update) => ({ at: toDate(update.createdAt), text: update.summary }));

  updates.push({ at: toDate(repairOrder.createdAt), text: "Car checked in." });

  return {
    roNumber: repairOrder.roNumber,
    customerFirstName: firstName(repairOrder.customer?.name),
    vehicle: {
      make: repairOrder.vehicle?.make || null,
      model: repairOrder.vehicle?.model || null,
      registration: maskRegistration(repairOrder.vehicle?.registrationNumber),
    },
    stage,
    stages: STAGES,
    readyBy,
    work: (repairOrder.operations || []).map((operation) => operation.name).filter(Boolean),
    partsOnTheWay,
    updates,
    dealership: {
      name: dealership.name || null,
      phone: dealership.contactNumber || null,
      city: dealership.location?.city || null,
    },
    timeZone,
    // #144: loaner car offer or booking (null when none)
    loaner: publicLoaner(repairOrder.loaner),
    lastUpdated: toDate(repairOrder.updatedAt) || now,
  };
};

module.exports = {
  STAGES,
  MIN_CHANGE_MINUTES,
  LINK_DAYS_AFTER_COMPLETION,
  newStatusToken,
  isValidStatusToken,
  statusLink,
  stageFor,
  maskRegistration,
  firstName,
  workMinutes,
  estimateReadyBy,
  formatWhen,
  isWorthTelling,
  etaChangeMessage,
  linkExpired,
  buildPublicStatus,
};
