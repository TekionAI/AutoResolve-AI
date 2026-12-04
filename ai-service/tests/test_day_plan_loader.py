"""#36: AgentTools.load_day_plan_data sorts the day's work into jobs the
planner may move and bookings it must leave alone. Runs against a tiny
in-memory stand-in for MongoDB (needs pymongo/bson, as in CI)."""

import importlib.util
import unittest
from datetime import date, datetime, timedelta, timezone

HAS_DB_LIBS = importlib.util.find_spec("bson") is not None and importlib.util.find_spec("pymongo") is not None


def _match(doc, query):
    for key, cond in query.items():
        value = doc.get(key)
        if isinstance(cond, dict):
            for op, arg in cond.items():
                if op == "$in" and value not in arg:
                    return False
                if op == "$ne" and value == arg:
                    return False
                if op == "$lt" and not (value is not None and value < arg):
                    return False
                if op == "$gt" and not (value is not None and value > arg):
                    return False
        elif value != cond:
            return False
    return True


class FakeCollection:
    def __init__(self, docs):
        self.docs = docs

    def find(self, query=None, projection=None):
        return [d for d in self.docs if _match(d, query or {})]

    def find_one(self, query):
        found = self.find(query)
        return found[0] if found else None


class FakeDB:
    def __init__(self, **collections):
        for name, docs in collections.items():
            setattr(self, name, FakeCollection(docs))


@unittest.skipUnless(HAS_DB_LIBS, "pymongo/bson not installed here (runs in CI)")
class LoadDayPlanData(unittest.TestCase):
    def setUp(self):
        from bson import ObjectId
        from agent.tools import AgentTools

        oid = lambda: ObjectId()  # noqa: E731
        self.D, self.T, self.B = oid(), oid(), oid()
        day = date(2026, 12, 1)
        ist = lambda h, m=0: datetime(2026, 12, 1, h, m, tzinfo=timezone.utc) - timedelta(hours=5, minutes=30)  # noqa: E731
        self.day = day

        def ro(n, status="Ready for Service", blocked=False, mins=60):
            return {"_id": oid(), "roNumber": n, "dealership": self.D, "status": status, "isBlocked": blocked,
                    "priority": "High", "operations": [{"name": "Brakes", "estimatedDuration": mins}]}

        self.booked_today = ro("RO-BOOKED", mins=90)
        self.unbooked = ro("RO-UNBOOKED")
        self.in_progress = ro("RO-RUNNING", status="In Progress")
        self.waiting = ro("RO-WAITING", status="Waiting for Parts", blocked=True)
        self.tomorrow = ro("RO-TOMORROW")
        self.other_store = dict(ro("RO-OTHER"), dealership=oid())

        def sch(r, status, start, end):
            return {"_id": oid(), "dealership": r["dealership"], "repairOrder": r["_id"], "technician": self.T,
                    "serviceBay": self.B, "status": status, "scheduledStart": start, "scheduledEnd": end}

        db = FakeDB(
            dealerships=[{"_id": self.D, "name": "Pune", "timeZone": "Asia/Kolkata", "weeklyOffs": []}],
            technicians=[{"_id": self.T, "dealership": self.D, "name": "Ravi", "skills": ["Brakes"],
                          "shiftStart": "09:00", "shiftEnd": "18:00", "availabilityStatus": "Available"}],
            servicebays=[{"_id": self.B, "dealership": self.D, "bayNumber": "B1", "supportedServices": ["Brakes"],
                          "status": "Available"}],
            repairorders=[self.booked_today, self.unbooked, self.in_progress, self.waiting, self.tomorrow, self.other_store],
            schedules=[
                sch(self.booked_today, "Scheduled", ist(14), ist(15, 30)),
                sch(self.in_progress, "In Progress", ist(9), ist(11)),
                sch(self.waiting, "Scheduled", ist(16), ist(17)),          # return slot: fixed
                sch(self.tomorrow, "Scheduled", ist(14) + timedelta(days=1), ist(15) + timedelta(days=1)),
            ],
        )
        self.tools = AgentTools(db)
        self.data = self.tools.load_day_plan_data(str(self.D), day, ist(8))

    def ids(self, items):
        return {i["repairOrderId"] for i in items}

    def test_movable_jobs(self):
        jobs = {j["roNumber"]: j for j in self.data["jobs"]}
        self.assertEqual(set(jobs), {"RO-BOOKED", "RO-UNBOOKED"})
        self.assertIsNotNone(jobs["RO-BOOKED"]["current"])
        self.assertIsNone(jobs["RO-UNBOOKED"]["current"])
        self.assertEqual(jobs["RO-BOOKED"]["durationMinutes"], 90)
        self.assertEqual(jobs["RO-BOOKED"]["requiredServices"], ["Brakes"])

    def test_fixed_bookings(self):
        self.assertEqual(self.ids(self.data["fixed"]), {str(self.in_progress["_id"]), str(self.waiting["_id"])})

    def test_other_days_and_stores_left_out(self):
        everything = self.ids(self.data["jobs"]) | self.ids(self.data["fixed"])
        self.assertNotIn(str(self.tomorrow["_id"]), everything)    # booked another day: not moved today
        self.assertNotIn(str(self.other_store["_id"]), everything)

    def test_empty_weekly_offs_means_open_every_day(self):
        self.assertEqual(self.data["dealership"]["weeklyOffs"], [])

    def test_end_to_end_plan_respects_fixed_bookings(self):
        from agent.day_solver import solve_day, validate_plan
        d = self.data
        plan = solve_day(d["jobs"], d["technicians"], d["bays"], d["fixed"], "Asia/Kolkata", [],
                         datetime(2026, 12, 1, 2, 30, tzinfo=timezone.utc), day=self.day)
        self.assertEqual(plan["after"]["jobsScheduled"], 2)
        self.assertEqual(validate_plan(plan["assignments"], d["fixed"], d["technicians"], d["bays"],
                                       d["jobs"], self.day, "Asia/Kolkata"), [])


if __name__ == "__main__":
    unittest.main()
