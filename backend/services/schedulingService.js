
const Schedule = require("../models/Schedule");
const Technician = require("../models/Technician");
const ServiceBay = require("../models/ServiceBay");
const Dealership = require("../models/Dealership");
const { DateTime } = require("luxon");

const matchesCapability = (capabilities, requiredServices) => {
  return requiredServices.some((service) =>
    capabilities.some(
      (capability) =>
        capability.toLowerCase() === service.toLowerCase()
    )
  );
};

const countMatchingSkills = (skills, requiredServices) => {
  return requiredServices.filter((service) =>
    skills.some(
      (skill) =>
        skill.toLowerCase() === service.toLowerCase()
    )
  ).length;
};

const getRequiredServices = (repairOrder) => {
  const services = [
    ...repairOrder.operations.map((operation) => operation.name),
    ...repairOrder.requiredParts.map((item) => item.part.category),
  ];

  return [...new Set(services.filter(Boolean))];
};

const hasOverlap = (start, end, bookings) => {
  return bookings.some(
    (booking) =>
      start < new Date(booking.scheduledEnd) &&
      end > new Date(booking.scheduledStart)
  );
};

const DEFAULT_TIME_ZONE = "Asia/Kolkata";
const SEARCH_DAYS = 14; // how far ahead the slot finder looks
const ACTIVE_BOOKING_STATUSES = ["Scheduled", "In Progress", "Delayed"];
const DEFAULT_WEEKLY_OFFS = [7]; // luxon weekday: 7 = Sunday

const parseTime = (time) => {
  const [hour, minute] = String(time).split(":").map(Number);
  return { hour, minute: minute || 0 };
};

const toMinutesOfDay = ({ hour, minute }) => hour * 60 + minute;

// Reads the time zone and weekly offs from a populated dealership,
// or loads them when only an id is passed. Falls back to the defaults
// for dealerships created before these fields existed.
const getDealershipSettings = async (dealership, session = null) => {
  let doc = dealership;

  if (!doc || doc.timeZone === undefined) {
    const id = dealership?._id || dealership;
    doc = id
      ? await Dealership.findById(id)
          .select("timeZone weeklyOffs")
          .session(session)
          .lean()
      : null;
  }

  return {
    timeZone: doc?.timeZone || DEFAULT_TIME_ZONE,
    // An empty list is a real setting (open every day); only a missing
    // field (older dealerships) falls back to the default.
    weeklyOffs: Array.isArray(doc?.weeklyOffs)
      ? [...doc.weeklyOffs]
      : DEFAULT_WEEKLY_OFFS,
  };
};

// True when start-end falls on one working day, inside the shift,
// in the dealership's local time.
const isWithinShift = (start, end, shiftStart, shiftEnd, settings) => {
  const { timeZone, weeklyOffs } = settings;
  const localStart = DateTime.fromJSDate(new Date(start), { zone: timeZone });
  const localEnd = DateTime.fromJSDate(new Date(end), { zone: timeZone });

  if (!localStart.isValid || !localEnd.isValid) {
    return { ok: false, reason: "invalid" };
  }

  if (localStart.toISODate() !== localEnd.toISODate()) {
    return { ok: false, reason: "multi-day" };
  }

  if (weeklyOffs.includes(localStart.weekday)) {
    return { ok: false, reason: "weekly-off" };
  }

  const startMinutes = localStart.hour * 60 + localStart.minute;
  const endMinutes = localEnd.hour * 60 + localEnd.minute;

  if (
    startMinutes < toMinutesOfDay(parseTime(shiftStart)) ||
    endMinutes > toMinutesOfDay(parseTime(shiftEnd))
  ) {
    return { ok: false, reason: "outside-shift" };
  }

  return { ok: true };
};

const findAvailableSlot = (
  durationMinutes,
  shiftStart,
  shiftEnd,
  technicianBookings,
  bayBookings,
  {
    timeZone = DEFAULT_TIME_ZONE,
    weeklyOffs = DEFAULT_WEEKLY_OFFS,
    now = new Date(),
  } = {}
) => {
  const nowMs = now.getTime();
  const start = parseTime(shiftStart);
  const end = parseTime(shiftEnd);

  // "Today" means today at the dealership, not on the server.
  const today = DateTime.fromJSDate(now, { zone: timeZone }).startOf("day");

  for (let dayOffset = 0; dayOffset < SEARCH_DAYS; dayOffset++) {
    const day = today.plus({ days: dayOffset });

    if (weeklyOffs.includes(day.weekday)) {
      continue;
    }

    const shiftStartTime = day.set({
      hour: start.hour,
      minute: start.minute,
      second: 0,
      millisecond: 0,
    });

    const shiftEndTime = day
      .set({
        hour: end.hour,
        minute: end.minute,
        second: 0,
        millisecond: 0,
      })
      .toJSDate();

    let local = DateTime.fromMillis(
      Math.max(nowMs, shiftStartTime.toMillis()),
      { zone: timeZone }
    );

    // Round up to the next local quarter hour.
    const remainder = local.minute % 15;

    if (remainder !== 0 || local.second !== 0 || local.millisecond !== 0) {
      local = local
        .set({ second: 0, millisecond: 0 })
        .plus({ minutes: 15 - remainder });
    }

    let candidateStart = local.toJSDate();

    while (true) {
      const candidateEnd = new Date(
        candidateStart.getTime() + durationMinutes * 60000
      );

      if (candidateEnd > shiftEndTime) {
        break;
      }

      const technicianConflict = hasOverlap(
        candidateStart,
        candidateEnd,
        technicianBookings
      );

      const bayConflict = hasOverlap(
        candidateStart,
        candidateEnd,
        bayBookings
      );

      if (!technicianConflict && !bayConflict) {
        return {
          scheduledStart: candidateStart,
          scheduledEnd: candidateEnd,
        };
      }

      candidateStart = new Date(
        candidateStart.getTime() + 15 * 60000
      );
    }
  }

  return null;
};

// options (task #25, all optional; defaults keep the normal behaviour):
//   notBefore      earliest allowed start, e.g. when a missing part arrives
//   extraBookings  proposed-but-not-saved bookings to avoid
//                  [{ technician, serviceBay, scheduledStart, scheduledEnd }]
//   ignoreScheduleIds  bookings to leave out (e.g. the job's own paused one)
const findBestSchedule = async (
  repairOrder,
  session = null,
  { notBefore = null, extraBookings = [], ignoreScheduleIds = [] } = {}
) => {
  const dealershipId =
    repairOrder.dealership?._id || repairOrder.dealership;

  if (!dealershipId) {
    throw new Error("Repair order dealership is missing");
  }

  const dealershipSettings = await getDealershipSettings(
    repairOrder.dealership,
    session
  );

  const requiredServices = getRequiredServices(repairOrder);

  const durationMinutes = repairOrder.operations.reduce(
    (total, operation) => total + operation.estimatedDuration,
    0
  );

  if (durationMinutes <= 0) {
    throw new Error("Repair order has no valid operation duration");
  }

  // "Busy" only means the technician is on a job right now; future slots
  // are checked against their bookings below. Only "On Leave" is skipped.
  const technicians = await Technician.find({
    dealership: dealershipId,
    availabilityStatus: { $ne: "On Leave" },
    isActive: true,
  }).session(session);

  // "Occupied" only means a job is running right now; future slots are
  // checked against bookings below. Only bays under maintenance are skipped.
  const serviceBays = await ServiceBay.find({
    dealership: dealershipId,
    status: { $ne: "Maintenance" },
    isActive: true,
  }).session(session);

  // Work out who and what can do this job first; skills and bay services
  // are already in memory, so this costs no queries.
  const eligibleTechnicians = technicians
    .map((technician) => ({
      technician,
      skillMatchCount: countMatchingSkills(
        technician.skills || [],
        requiredServices
      ),
    }))
    .filter((item) => item.skillMatchCount > 0);

  const eligibleBays = serviceBays.filter((bay) =>
    matchesCapability(bay.supportedServices || [], requiredServices)
  );

  if (eligibleTechnicians.length === 0 || eligibleBays.length === 0) {
    return null;
  }

  // ONE query for every booking that could clash, instead of two queries
  // per technician x bay pair. A new slot starts at or after "now" and
  // within the 14-day search window, so bookings that already ended or
  // start after the window can never overlap and are not loaded.
  const realNow = new Date();
  const now =
    notBefore && new Date(notBefore) > realNow ? new Date(notBefore) : realNow;
  const windowEnd = new Date(now.getTime() + (SEARCH_DAYS + 1) * 24 * 3600000);

  const bookings = await Schedule.find({
    dealership: dealershipId,
    status: { $in: ACTIVE_BOOKING_STATUSES },
    scheduledEnd: { $gt: now },
    scheduledStart: { $lt: windowEnd },
    ...(ignoreScheduleIds.length ? { _id: { $nin: ignoreScheduleIds } } : {}),
    $or: [
      { technician: { $in: eligibleTechnicians.map((t) => t.technician._id) } },
      { serviceBay: { $in: eligibleBays.map((bay) => bay._id) } },
    ],
  })
    .select("technician serviceBay scheduledStart scheduledEnd")
    .lean()
    .session(session);

  // Group in memory: one list per technician and one per bay.
  const bookingsByTechnician = new Map();
  const bookingsByBay = new Map();

  for (const booking of [...bookings, ...extraBookings]) {
    const technicianKey = String(booking.technician?._id || booking.technician);
    const bayKey = String(booking.serviceBay?._id || booking.serviceBay);

    if (!bookingsByTechnician.has(technicianKey)) {
      bookingsByTechnician.set(technicianKey, []);
    }
    bookingsByTechnician.get(technicianKey).push(booking);

    if (!bookingsByBay.has(bayKey)) bookingsByBay.set(bayKey, []);
    bookingsByBay.get(bayKey).push(booking);
  }

  const slotSettings = { ...dealershipSettings, now };
  const candidates = [];

  for (const { technician, skillMatchCount } of eligibleTechnicians) {
    const technicianBookings =
      bookingsByTechnician.get(String(technician._id)) || [];

    for (const bay of eligibleBays) {
      const slot = findAvailableSlot(
        durationMinutes,
        technician.shiftStart,
        technician.shiftEnd,
        technicianBookings,
        bookingsByBay.get(String(bay._id)) || [],
        slotSettings
      );

      if (slot) {
        candidates.push({
          technician,
          bay,
          skillMatchCount,
          ...slot,
        });
      }
    }
  }

  candidates.sort((a, b) => {
    if (b.skillMatchCount !== a.skillMatchCount) {
      return b.skillMatchCount - a.skillMatchCount;
    }

    return (
      a.scheduledStart.getTime() -
      b.scheduledStart.getTime()
    );
  });

  return candidates[0] || null;
};

// Call inside a booking transaction, BEFORE creating the schedule.
// Concurrent bookings of the same technician or bay collide here with a
// write conflict; withTransaction retries the loser, which then sees the
// winner's booking and picks another slot (or fails cleanly).
const claimBookingLocks = async ({ technicianId, serviceBayId, session }) => {
  if (!session) {
    throw new Error("claimBookingLocks must run inside a transaction");
  }

  // Sequential on purpose: one transaction must not run operations in
  // parallel. Always technician first, then bay, in the same order.
  const technician = await Technician.updateOne(
    { _id: technicianId },
    { $inc: { bookingVersion: 1 } },
    { session }
  );
  const bay = await ServiceBay.updateOne(
    { _id: serviceBayId },
    { $inc: { bookingVersion: 1 } },
    { session }
  );

  if (technician.matchedCount === 0 || bay.matchedCount === 0) {
    const error = new Error("Technician or service bay no longer exists");
    error.statusCode = 409;
    throw error;
  }
};

module.exports = {
  claimBookingLocks,
  findBestSchedule,
  findAvailableSlot,
  getDealershipSettings,
  isWithinShift,
};
