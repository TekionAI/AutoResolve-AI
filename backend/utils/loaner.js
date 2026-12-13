// #142 / #143 / #144: loaner cars. Pure logic, no database.
//
// #142 rule: when a customer's car will wait LOANER_AFTER_HOURS or more for
// parts (its expected ready time is that far away, or it has already been
// stuck that long), offer a free loaner car on the customer's status page.
// #143: the loaner's return date follows the part ETA: due back when the car
// is expected ready plus a short handover window, and it moves whenever the
// ETA moves.
// #144: the customer accepts or declines on the status page.
//
//   LOANER_ENABLED       default true; "false" switches offers off
//   LOANER_AFTER_HOURS   default 24

const HOUR_MS = 3600000;
const DEFAULT_AFTER_HOURS = 24;
const HANDOVER_HOURS = 2; // time to collect the own car and hand the loaner back
const MOVE_MIN_MINUTES = 30; // smaller ETA moves leave the return date alone
const WAITING_STATUSES = ["Created", "Waiting for Parts", "Ready for Service"];
const OPEN_OFFER = ["Offered", "Accepted"];

const readLoanerConfig = (env = process.env) => {
  const hours = Number(env.LOANER_AFTER_HOURS);
  return {
    enabled: String(env.LOANER_ENABLED ?? "true").toLowerCase() !== "false",
    afterHours: Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_AFTER_HOURS,
  };
};

const toDate = (value) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const idOf = (value) => (value ? String(value._id || value) : null);

// #143: when the loaner must come back.
const loanerDueBack = (readyBy) => {
  const ready = toDate(readyBy);
  return ready ? new Date(ready.getTime() + HANDOVER_HOURS * HOUR_MS) : null;
};

// #142: does this wait call for a loaner? Returns { needed, waitHours, reason }.
//   readyBy        when the car is expected ready (null = no ETA yet)
//   stalledSince   when the job started waiting for parts (optional)
const needsLoaner = ({ repairOrder = {}, readyBy, stalledSince = null, now = new Date(), afterHours = DEFAULT_AFTER_HOURS }) => {
  if (!WAITING_STATUSES.includes(repairOrder.status)) {
    return { needed: false, waitHours: null, reason: `repair order is ${repairOrder.status || "not waiting"}` };
  }
  const ready = toDate(readyBy);
  const waitHours = ready ? Math.max(0, (ready.getTime() - now.getTime()) / HOUR_MS) : null;
  const stuck = toDate(stalledSince);
  const stuckHours = stuck ? Math.max(0, (now.getTime() - stuck.getTime()) / HOUR_MS) : 0;

  if (waitHours !== null && waitHours >= afterHours) {
    return { needed: true, waitHours, reason: `parts expected in ${Math.round(waitHours)} h` };
  }
  if (repairOrder.status === "Waiting for Parts" && stuckHours >= afterHours) {
    return { needed: true, waitHours, reason: `waiting for parts for ${Math.round(stuckHours)} h` };
  }
  return { needed: false, waitHours, reason: "wait is short" };
};

// Picks a free car: same make as the customer's first, then by registration.
const pickLoaner = (cars = [], repairOrder = {}, { exclude = [] } = {}) => {
  const make = String(repairOrder.vehicle?.make || "").trim().toLowerCase();
  const skip = new Set(exclude.map(String));
  return (
    [...cars]
      .filter((c) => c && c.isActive !== false && c.status === "Available" && !skip.has(idOf(c)))
      .sort((a, b) => {
        const sameA = String(a.make || "").toLowerCase() === make ? 0 : 1;
        const sameB = String(b.make || "").toLowerCase() === make ? 0 : 1;
        return sameA - sameB || String(a.registrationNumber).localeCompare(String(b.registrationNumber));
      })[0] || null
  );
};

// What to do about one repair order now:
//   { action: "offer", car, dueBack, reason }   offer a loaner (#142)
//   { action: "move",  dueBack, previous }       move the return date (#143)
//   { action: "none",  reason }
const loanerDecision = ({ repairOrder = {}, cars = [], readyBy, stalledSince, now = new Date(), afterHours = DEFAULT_AFTER_HOURS }) => {
  const loaner = repairOrder.loaner || {};
  const dueBack = loanerDueBack(readyBy);

  if (OPEN_OFFER.includes(loaner.status)) {
    const previous = toDate(loaner.dueBack);
    if (!dueBack) return { action: "none", reason: "no new ready time" };
    if (previous && Math.abs(dueBack - previous) < MOVE_MIN_MINUTES * 60000) {
      return { action: "none", reason: "return date unchanged" };
    }
    return { action: "move", dueBack, previous };
  }
  if (["Declined", "Returned"].includes(loaner.status)) {
    return { action: "none", reason: `customer ${loaner.status.toLowerCase()} the loaner` };
  }

  const need = needsLoaner({ repairOrder, readyBy, stalledSince, now, afterHours });
  if (!need.needed) return { action: "none", reason: need.reason };

  const car = pickLoaner(cars, repairOrder);
  if (!car) return { action: "none", reason: "no loaner car is free" };

  // No ETA yet: lend for a day, moved once the parts have a date (#143)
  const due = dueBack || new Date(now.getTime() + (afterHours + HANDOVER_HOURS) * HOUR_MS);
  return { action: "offer", car, dueBack: due, reason: need.reason };
};

// #144: the loaner block of the public status page (no internal ids).
const publicLoaner = (loaner, car) => {
  if (!loaner || !loaner.status || loaner.status === "None") return null;
  const vehicle = car || loaner.vehicle || {};
  return {
    status: loaner.status,
    car: vehicle.model ? [vehicle.make, vehicle.model].filter(Boolean).join(" ") : null,
    dueBack: toDate(loaner.dueBack),
    canRespond: loaner.status === "Offered",
  };
};

// Status-page lines for the customer.
const loanerMessage = (kind, { car, dueBack, formatWhen = (d) => d.toISOString() }) => {
  const carText = car || "a loaner car";
  const until = dueBack ? formatWhen(dueBack) : null;
  switch (kind) {
    case "offer":
      return `Your parts are taking a while, so we can lend you ${carText} free of charge${until ? ` until ${until}` : ""}. Accept it on this page.`;
    case "move":
      return `Your loaner can stay longer: please return it by ${until}.`;
    case "accepted":
      return `${carText} is reserved for you at the service desk${until ? `; please return it by ${until}` : ""}.`;
    case "declined":
      return "No problem, you said you don't need a loaner car.";
    case "unavailable":
      return "Sorry, every loaner car went out just now. The service desk will call you.";
    default:
      return "";
  }
};

module.exports = {
  DEFAULT_AFTER_HOURS,
  HANDOVER_HOURS,
  MOVE_MIN_MINUTES,
  readLoanerConfig,
  loanerDueBack,
  needsLoaner,
  pickLoaner,
  loanerDecision,
  publicLoaner,
  loanerMessage,
};
