"""#71: several alternates in one plan + one receiving buffer.
#72: a pulled-forward job must really fit the freed bay now."""

import unittest
from datetime import datetime, timedelta, timezone

from agent import guardrails, planner
from agent.graph import _bay_free_until
from tests.agent_fakes import NOW, PART_ID, FakeTools, alternate, default_ro, sister
from tests.test_agent_scenarios import PUNE_EAST, NoLLM, run

PART_2 = "p9"
SLOW = sister("s9", "AutoResolve Nashik", qty=10, eta=48, reliability=90)


def two_part_ro():
    ro = default_ro()
    ro["requiredParts"].append({
        "partId": PART_2,
        "partNumber": "BRK-DISC-F",
        "name": "Front brake disc",
        "unitPrice": 4000.0,
        "requiredQuantity": 2,
    })
    return ro


def ready_job(ro_id, number, priority, minutes=60, service="Brake service", tech=None):
    return {
        "id": ro_id,
        "roNumber": number,
        "priority": priority,
        "createdAt": "2026-12-01",
        "operations": [{"name": service, "estimatedDuration": minutes}],
        "assignedTechnicianId": tech,
    }


class SeveralAlternates(NoLLM):
    def test_both_parts_keep_their_alternate(self):
        # Before #71 only the last alternate survived; part 1 was left uncovered
        tools = FakeTools(
            ro=two_part_ro(),
            sisters={PART_ID: [SLOW], PART_2: [SLOW]},
            alternates={
                PART_ID: [alternate("a1", "Brake pads (superseded)", qty_on_shelf=5)],
                PART_2: [alternate("a2", "Brake disc (superseded)", qty_on_shelf=4)],
            },
            ready=[ready_job("ro2", "RO-TEST-2001", "High")],
        )
        result = run(tools)
        plan = result["plan"]

        self.assertEqual(plan["action"], "use_alternate_part")
        self.assertEqual(sorted(a["forPartId"] for a in plan["alternateParts"]), [PART_ID, PART_2])
        self.assertEqual(plan["alternatePart"]["forPartId"], plan["alternateParts"][0]["forPartId"])
        self.assertEqual(plan["totals"]["fulfilledQuantity"], 5)
        self.assertEqual(plan["totals"]["shortfall"], 0)
        self.assertIn("Brake pads (superseded)", result["explanation"])
        self.assertIn("Brake disc (superseded)", result["explanation"])
        self.assertTrue(result["guardrails"]["passed"], result["guardrails"]["violations"])
        # Everything is on the shelf: the job carries on, so no pull-forward
        self.assertIsNone(plan["pullForward"])

    def test_mixed_plan_still_frees_the_bay(self):
        # Part 1 from the shelf, part 2 still has to be delivered: the job waits
        tools = FakeTools(
            ro=two_part_ro(),
            sisters={PART_ID: [SLOW], PART_2: [PUNE_EAST]},
            alternates={PART_ID: [alternate("a1", "Brake pads (superseded)", qty_on_shelf=5)]},
            ready=[ready_job("ro2", "RO-TEST-2001", "High")],
        )
        plan = run(tools)["plan"]

        self.assertEqual([a["forPartId"] for a in plan["alternateParts"]], [PART_ID])
        self.assertEqual({s["partId"] for s in plan["sources"]}, {PART_2})
        self.assertEqual(plan["pullForward"]["roNumber"], "RO-TEST-2001")

    def test_guardrail_checks_every_alternate(self):
        tools = FakeTools(
            ro=two_part_ro(),
            sisters={PART_ID: [SLOW], PART_2: [SLOW]},
            alternates={
                PART_ID: [alternate("a1", "Brake pads (superseded)", qty_on_shelf=5)],
                PART_2: [alternate("a2", "Brake disc (superseded)", qty_on_shelf=4)],
            },
        )
        result = run(tools)
        plan = result["plan"]
        shortages = [
            {**s, "alternates": [alternate("a1", "Brake pads (superseded)", qty_on_shelf=5)]}
            if s["partId"] == PART_ID
            else {**s, "alternates": [alternate("a2", "Brake disc (superseded)", qty_on_shelf=1)]}
            for s in [
                {"partId": PART_ID, "name": "pads", "shortfall": 3, "options": []},
                {"partId": PART_2, "name": "disc", "shortfall": 2, "options": []},
            ]
        ]
        # The SECOND alternate is now short on the shelf: it must be caught
        found = guardrails.check_alternate(plan, shortages)
        self.assertTrue(any(v["check"] == "alternate_in_stock" for v in found), found)

    def test_plans_made_before_the_list_still_read(self):
        old = {"alternatePart": {"forPartId": PART_ID, "partId": "a1"}}
        self.assertEqual(planner.plan_alternates(old), [old["alternatePart"]])
        self.assertEqual(planner.plan_alternates({"alternatePart": None}), [])


class ReceivingBuffer(unittest.TestCase):
    def test_one_hour_everywhere(self):
        self.assertEqual(planner.RECEIVING_BUFFER_HOURS, 1.0)

    def test_slot_right_after_arrival_is_flagged(self):
        plan = {
            "sources": [{"partId": PART_ID}],
            "totals": {"etaHours": 2, "shortfall": 0},
            "reschedule": {
                "returnSlotStart": (NOW + timedelta(hours=2, minutes=30)).isoformat(),
                "returnSlotEnd": (NOW + timedelta(hours=5)).isoformat(),
            },
        }
        found = guardrails.check_schedule(plan, {"id": "ro1"}, NOW)
        self.assertTrue(any(v["check"] == "slot_after_parts" for v in found), found)

        plan["reschedule"]["returnSlotStart"] = (NOW + timedelta(hours=3)).isoformat()
        self.assertEqual(guardrails.check_schedule(plan, {"id": "ro1"}, NOW), [])

    def test_agent_books_at_least_an_hour_after_the_parts(self):
        plan = run_plain(FakeTools(sisters={PART_ID: [PUNE_EAST]}))
        start = datetime.fromisoformat(plan["reschedule"]["returnSlotStart"])
        self.assertGreaterEqual(start, NOW + timedelta(hours=plan["totals"]["etaHours"] + 1))


def run_plain(tools):
    from unittest import mock
    from agent import graph

    with mock.patch.object(graph, "llm_provider", return_value=None):
        return run(tools)["plan"]


class PullForwardFits(NoLLM):
    def trace_text(self, result):
        return " ".join(s["summary"] for s in result["trace"] if s.get("tool") == "find_ready_repair_order")

    def test_skips_a_job_the_bay_cannot_do(self):
        ready = [
            ready_job("ro3", "RO-TEST-2002", "Urgent", service="Engine overhaul"),
            ready_job("ro2", "RO-TEST-2001", "Medium"),
        ]
        result = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}, ready=ready))

        self.assertEqual(result["plan"]["pullForward"]["roNumber"], "RO-TEST-2001")
        self.assertIn("RO-TEST-2002", self.trace_text(result))
        self.assertIn("doesn't do Engine overhaul", self.trace_text(result))

    def test_skips_a_job_longer_than_the_free_bay(self):
        # The stalled job had 180 min in the bay
        ready = [
            ready_job("ro3", "RO-TEST-2002", "Urgent", minutes=300),
            ready_job("ro2", "RO-TEST-2001", "Medium", minutes=90),
        ]
        result = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}, ready=ready))
        pull = result["plan"]["pullForward"]

        self.assertEqual(pull["roNumber"], "RO-TEST-2001")
        self.assertEqual(pull["technicianId"], "t1")
        start = datetime.fromisoformat(pull["start"])
        self.assertLessEqual(start, NOW + timedelta(minutes=planner.PULL_FORWARD_START_WITHIN_MINUTES))
        self.assertIn("300 min", self.trace_text(result))

    def test_no_free_technician_means_no_pull_forward(self):
        busy = [{
            "repairOrderId": "ro8", "technicianId": "t1", "serviceBayId": "b7",
            "start": NOW - timedelta(hours=1), "end": NOW + timedelta(hours=6),
        }]
        result = run(FakeTools(
            sisters={PART_ID: [PUNE_EAST]},
            bookings=busy,
            ready=[ready_job("ro2", "RO-TEST-2001", "High")],
        ))
        self.assertIsNone(result["plan"]["pullForward"])
        self.assertIn("No ready job fits", self.trace_text(result))
        self.assertTrue(result["guardrails"]["passed"])

    def test_the_stalled_jobs_own_booking_sets_the_window(self):
        own = [{
            "repairOrderId": "ro1", "technicianId": "t1", "serviceBayId": "b1",
            "start": NOW - timedelta(hours=1), "end": NOW + timedelta(minutes=45),
        }]
        result = run(FakeTools(
            sisters={PART_ID: [PUNE_EAST]},
            bookings=own,
            ready=[
                ready_job("ro3", "RO-TEST-2002", "Urgent", minutes=60),
                ready_job("ro2", "RO-TEST-2001", "Low", minutes=30),
            ],
        ))
        self.assertEqual(result["plan"]["pullForward"]["roNumber"], "RO-TEST-2001")

    def test_window_stops_at_the_stalled_jobs_return_to_the_same_bay(self):
        ro = {"id": "ro1", "assignedBayId": "b1", "operations": [{"estimatedDuration": 600}]}
        back = NOW + timedelta(hours=2)
        plan = {"reschedule": {"serviceBayId": "b1", "returnSlotStart": back.isoformat()}}
        self.assertEqual(_bay_free_until(ro, plan, {"bookings": []}, NOW), back)

        plan["reschedule"]["serviceBayId"] = "b2"
        self.assertEqual(_bay_free_until(ro, plan, {"bookings": []}, NOW), NOW + timedelta(minutes=600))

    def test_ready_rows_without_operations_still_work(self):
        ready = [{"id": "ro2", "roNumber": "RO-TEST-2001", "priority": "Medium", "createdAt": "2026-12-01"}]
        result = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}, ready=ready))
        self.assertEqual(result["plan"]["pullForward"]["roNumber"], "RO-TEST-2001")


if __name__ == "__main__":
    unittest.main()
