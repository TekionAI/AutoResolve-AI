"""#36: day planner. The OR-Tools tests run where it is installed (CI, Docker);
the fallback and the safety check run everywhere."""

import importlib.util
import time
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest import mock

from agent import day_solver
from agent.day_solver import solve_day, validate_plan

HAS_ORTOOLS = importlib.util.find_spec("ortools") is not None
TZ = "Asia/Kolkata"
DAY = date(2026, 12, 1)                                    # a Tuesday
NOW = datetime(2026, 12, 1, 3, 30, tzinfo=timezone.utc)    # 09:00 in Pune


def at(hh, mm=0):
    """Local Pune time on DAY -> UTC."""
    return datetime(2026, 12, 1, hh, mm, tzinfo=timezone.utc) - timedelta(hours=5, minutes=30)


def tech(tid, skills, start="09:00", end="18:00"):
    return {"id": tid, "name": tid.title(), "skills": skills, "shiftStart": start, "shiftEnd": end}


def bay(bid, services):
    return {"id": bid, "bayNumber": bid.upper(), "supportedServices": services}


def job(rid, minutes, priority="Medium", services=("Brakes",), current=None):
    return {"repairOrderId": rid, "roNumber": rid.upper(), "priority": priority,
            "durationMinutes": minutes, "requiredServices": list(services), "current": current}


TECHS = [tech("ravi", ["Brakes"]), tech("asha", ["Engine", "Brakes"])]
BAYS = [bay("b1", ["Brakes"]), bay("b2", ["Engine", "Brakes"])]


def plan(jobs, techs=TECHS, bays=BAYS, fixed=(), **kw):
    kw.setdefault("now_utc", NOW)
    kw.setdefault("day", DAY)
    return solve_day(jobs, techs, bays, list(fixed), TZ, [7], **kw)


def assert_valid(test, result, jobs, techs=TECHS, bays=BAYS, fixed=()):
    problems = validate_plan(result["assignments"], list(fixed), techs, bays, jobs, DAY, TZ, at(9))
    test.assertEqual(problems, [], problems)


def weighted_completion(result, jobs):
    w = {j["repairOrderId"]: day_solver.PRIORITY_WEIGHT[j["priority"]] for j in jobs}
    return sum(w[a["repairOrderId"]] * (a["end"] - at(9)).total_seconds() / 60 for a in result["assignments"])


class FallbackAndSafety(unittest.TestCase):
    """Run everywhere: the greedy path and the independent check."""

    def test_greedy_plan_is_valid_and_priority_first(self):
        jobs = [job("low", 120, "Low"), job("urgent", 60, "Urgent"), job("eng", 90, "Medium", ["Engine"])]
        result = plan(jobs, force_greedy=True)
        self.assertEqual(result["method"], "greedy")
        self.assertEqual(len(result["assignments"]), 3)
        assert_valid(self, result, jobs)
        starts = {a["repairOrderId"]: a["start"] for a in result["assignments"]}
        self.assertLessEqual(starts["urgent"], starts["low"])

    def test_fixed_bookings_are_never_overlapped(self):
        fixed = [{"repairOrderId": "inprog", "technicianId": "ravi", "serviceBayId": "b1",
                  "start": at(8, 30), "end": at(11)}]
        jobs = [job("a", 60), job("b", 60)]
        result = plan(jobs, fixed=fixed, force_greedy=True)
        assert_valid(self, result, jobs, fixed=fixed)
        for a in result["assignments"]:
            if a["technicianId"] == "ravi" or a["serviceBayId"] == "b1":
                self.assertGreaterEqual(a["start"], at(11))

    def test_more_work_than_time_leaves_low_priority_unscheduled(self):
        jobs = [job(f"low{i}", 240, "Low") for i in range(4)] + [job("urgent", 240, "Urgent")]
        result = plan(jobs, force_greedy=True)
        assert_valid(self, result, jobs)
        self.assertIn("urgent", {a["repairOrderId"] for a in result["assignments"]})
        self.assertTrue(result["unscheduled"])

    def test_weekly_off_or_day_over_means_nothing_to_plan(self):
        sunday = plan([job("a", 60)], day=date(2026, 12, 6), now_utc=NOW)
        self.assertEqual(sunday["method"], "none")
        late = plan([job("a", 60)], now_utc=at(18, 30))
        self.assertEqual(late["method"], "none")
        self.assertEqual(late["unscheduled"][0]["repairOrderId"], "a")

    def test_never_starts_in_the_past(self):
        result = plan([job("a", 60)], now_utc=at(13, 7), force_greedy=True)
        self.assertEqual(result["assignments"][0]["start"], at(13, 15))

    def test_solver_failure_falls_back_to_greedy(self):
        with mock.patch.object(day_solver, "cp_sat_plan", return_value=([], [], None)):
            result = plan([job("a", 60)])
        self.assertEqual(result["method"], "greedy")
        self.assertIn("no plan within", result["fallbackReason"])
        self.assertEqual(len(result["assignments"]), 1)

    def test_invalid_solver_answer_is_rejected(self):
        bad = [{"repairOrderId": "a", "roNumber": "A", "start": at(7), "end": at(8),
                "technicianId": "ravi", "serviceBayId": "b1"}]  # before the shift
        with mock.patch.object(day_solver, "cp_sat_plan", return_value=(bad, [], "optimal")):
            result = plan([job("a", 60)])
        self.assertEqual(result["method"], "greedy")
        self.assertIn("safety check", result["fallbackReason"])

    def test_missing_ortools_falls_back(self):
        with mock.patch.object(day_solver, "cp_sat_plan", side_effect=ImportError):
            result = plan([job("a", 60)])
        self.assertEqual(result["method"], "greedy")
        self.assertEqual(result["fallbackReason"], "OR-Tools is not installed")

    def test_validate_catches_double_booking_across_non_neighbours(self):
        long_job = {"repairOrderId": "x", "start": at(9), "end": at(13), "technicianId": "ravi", "serviceBayId": "b1"}
        short1 = {"repairOrderId": "y", "start": at(10), "end": at(10, 30), "technicianId": "asha", "serviceBayId": "b2"}
        short2 = {"repairOrderId": "z", "start": at(11), "end": at(12), "technicianId": "ravi", "serviceBayId": "b2"}
        jobs = [job("x", 240), job("y", 30), job("z", 60)]
        problems = validate_plan([long_job, short1, short2], [], TECHS, BAYS, jobs, DAY, TZ)
        self.assertTrue(any("technician" in p for p in problems))

    def test_greedy_big_day_is_fast(self):
        techs = [tech(f"t{i}", ["Brakes", "Engine"] if i % 2 else ["Brakes"]) for i in range(10)]
        bays = [bay(f"b{i}", ["Brakes", "Engine"]) for i in range(8)]
        prios = ["Urgent", "High", "Medium", "Low"]
        jobs = [job(f"j{i}", 30 + 15 * (i % 8), prios[i % 4], ["Engine"] if i % 3 == 0 else ["Brakes"])
                for i in range(40)]
        started = time.perf_counter()
        result = plan(jobs, techs=techs, bays=bays, force_greedy=True)
        self.assertLess(time.perf_counter() - started, 2.0)
        problems = validate_plan(result["assignments"], [], techs, bays, jobs, DAY, TZ, at(9))
        self.assertEqual(problems, [], problems)
        self.assertEqual(len(result["assignments"]) + len(result["unscheduled"]), 40)

    def test_job_longer_than_the_day_is_unscheduled(self):
        result = plan([job("huge", 11 * 60), job("ok", 60)], force_greedy=True)
        self.assertEqual([u["repairOrderId"] for u in result["unscheduled"]], ["huge"])
        self.assertEqual(len(result["assignments"]), 1)

    def test_before_and_after_summaries(self):
        current = {"technicianId": "ravi", "serviceBayId": "b1", "start": at(15), "end": at(17)}
        result = plan([job("a", 120, current=current), job("b", 60)], force_greedy=True)
        self.assertEqual(result["before"]["jobsScheduled"], 1)
        self.assertEqual(result["after"]["jobsScheduled"], 2)


@unittest.skipUnless(HAS_ORTOOLS, "OR-Tools not installed here (runs in CI)")
class OrTools(unittest.TestCase):
    def test_uses_ortools_and_is_valid(self):
        jobs = [job("low", 120, "Low"), job("urgent", 60, "Urgent"), job("eng", 90, "Medium", ["Engine"])]
        result = plan(jobs)
        self.assertEqual(result["method"], "ortools", result["fallbackReason"])
        self.assertIn(result["status"], ("optimal", "feasible"))
        assert_valid(self, result, jobs)
        self.assertEqual(len(result["assignments"]), 3)

    def test_at_least_as_good_as_greedy(self):
        jobs = [job(f"j{i}", m, p, s) for i, (m, p, s) in enumerate([
            (120, "Low", ["Brakes"]), (45, "Urgent", ["Brakes"]), (90, "High", ["Engine"]),
            (60, "Medium", ["Brakes"]), (180, "Low", ["Engine"]), (30, "High", ["Brakes"])])]
        smart, greedy = plan(jobs), plan(jobs, force_greedy=True)
        assert_valid(self, smart, jobs)
        self.assertGreaterEqual(len(smart["assignments"]), len(greedy["assignments"]))
        if len(smart["assignments"]) == len(greedy["assignments"]):
            self.assertLessEqual(weighted_completion(smart, jobs), weighted_completion(greedy, jobs) + 1e-6)

    def test_keeps_the_current_technician_without_a_reason_to_move(self):
        current = {"technicianId": "asha", "serviceBayId": "b2", "start": at(9), "end": at(10)}
        result = plan([job("a", 60, current=current)])
        a = result["assignments"][0]
        self.assertEqual((a["technicianId"], a["serviceBayId"]), ("asha", "b2"))
        self.assertFalse(a["changed"])

    def test_job_longer_than_the_day_is_unscheduled(self):
        result = plan([job("huge", 11 * 60), job("ok", 60)])
        self.assertEqual(result["method"], "ortools", result["fallbackReason"])
        self.assertEqual([u["repairOrderId"] for u in result["unscheduled"]], ["huge"])

    def test_big_day_solves_under_two_seconds(self):
        techs = [tech(f"t{i}", ["Brakes", "Engine"] if i % 2 else ["Brakes"]) for i in range(10)]
        bays = [bay(f"b{i}", ["Brakes", "Engine"]) for i in range(8)]
        prios = ["Urgent", "High", "Medium", "Low"]
        jobs = [job(f"j{i}", 30 + 15 * (i % 8), prios[i % 4], ["Engine"] if i % 3 == 0 else ["Brakes"])
                for i in range(40)]
        started = time.perf_counter()
        result = plan(jobs, techs=techs, bays=bays)
        elapsed = time.perf_counter() - started
        self.assertLess(elapsed, 2.0)
        problems = validate_plan(result["assignments"], [], techs, bays, jobs, DAY, TZ, at(9))
        self.assertEqual(problems, [], problems)


if __name__ == "__main__":
    unittest.main()
