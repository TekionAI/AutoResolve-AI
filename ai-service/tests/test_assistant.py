"""#48: Ask AutoResolve. Intent routing, answers from fake data, and the
guardrail that throws away an LLM answer naming a repair order no tool
returned."""
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock
from zoneinfo import ZoneInfo

from agent import assistant

NOW = datetime(2026, 12, 1, 5, 30, tzinfo=timezone.utc)  # 11:00 in Pune


class FakeAssistantTools:
    def __init__(self):
        self.now = NOW
        self.tz = ZoneInfo("Asia/Kolkata")
        self.dealership = {"name": "AutoResolve Pune Central", "timeZone": "Asia/Kolkata"}
        self.calls = []

    def overview(self):
        self.calls.append("overview")
        return {"openByStatus": {"Created": 2, "Waiting for Parts": 3, "Ready for Service": 4, "In Progress": 5},
                "open": 14, "blocked": 3, "lateDeliveries": 1, "arrivingToday": 2,
                "pendingApprovals": 2, "approvedNotApplied": 1, "bookingsToday": 9}

    def blocked_repair_orders(self):
        self.calls.append("blocked")
        return [
            {"roNumber": "RO-DEMO-1009", "status": "Waiting for Parts", "priority": "Urgent", "customer": "Rakesh",
             "vehicle": "XUV700", "reason": "Short 2 parts", "waitingHours": 3.5, "partsOnOrder": 1,
             "partsEta": NOW + timedelta(hours=2)},
            {"roNumber": "RO-DEMO-1011", "status": "Waiting for Parts", "priority": "Medium", "customer": "Anita",
             "vehicle": "Ertiga", "reason": "Short clutch", "waitingHours": 1, "partsOnOrder": 0, "partsEta": None},
        ]

    def repair_order(self, ro_number):
        self.calls.append("repair_order")
        if ro_number != "RO-DEMO-1009":
            return None
        return {"roNumber": "RO-DEMO-1009", "status": "Waiting for Parts", "priority": "Urgent", "isBlocked": True,
                "blockedReason": "Insufficient stock", "customer": "Rakesh", "vehicle": "Mahindra XUV700",
                "work": ["Brake service"], "parts": [{"name": "Front brake pad set", "required": 3, "heldForThisJob": 0}],
                "technician": "Suresh", "bay": "B2", "scheduledStart": NOW + timedelta(hours=4),
                "estimatedCompletion": None,
                "deliveries": [{"part": "Front brake pad set", "quantity": 3, "source": "AutoResolve Pune East",
                                "roNumber": "RO-DEMO-1009", "status": "In Transit",
                                "expectedAt": NOW + timedelta(hours=1.5), "hoursLate": 0, "etaChanges": 0}],
                "pendingPlans": 1}

    def part_stock(self, query):
        self.calls.append(("part_stock", query))
        if "brake pad" not in query:
            return []
        return [{"name": "Front brake pad set", "partNumber": "DEMO-BRK-PAD", "unitPrice": 2500, "freeHere": 0,
                 "reservedHere": 2, "sisterStores": [{"name": "AutoResolve Pune East", "free": 10, "etaHours": 1.5}],
                 "vendors": [{"name": "QuickParts Express", "available": 8, "unitPrice": 2100, "etaHours": 4}]}]

    def deliveries(self, kind):
        self.calls.append(("deliveries", kind))
        if kind != "late":
            return []
        return [{"part": "Brake disc", "quantity": 2, "source": "Spareways Mumbai", "roNumber": "RO-DEMO-1004",
                 "status": "Ordered", "expectedAt": NOW - timedelta(hours=5), "hoursLate": 5, "etaChanges": 1}]

    def pending_approvals(self):
        self.calls.append("pending")
        return [{"roNumber": "RO-DEMO-1009", "status": "Pending", "part": "Front brake pad set", "shortBy": 3,
                 "plan": "3 from AutoResolve Pune East", "cost": 7500, "etaHours": 1.5, "byAgent": True}]

    def schedule_today(self):
        self.calls.append("schedule")
        return {"bookings": [{"roNumber": "RO-DEMO-1002", "technician": "Suresh", "bay": "B1",
                              "start": NOW + timedelta(hours=1), "end": NOW + timedelta(hours=3), "status": "Scheduled"}],
                "freeNow": ["Imran", "Kavita"]}


class Intents(unittest.TestCase):
    CASES = {
        "What needs my attention today?": ("overview", None),
        "Which jobs are blocked?": ("blocked", None),
        "what's stuck waiting on parts": ("blocked", None),
        "What's happening with ro-demo-1009?": ("repair_order", "RO-DEMO-1009"),
        "Do we have front brake pads?": ("part_stock", "front brake pad"),
        "how many DEMO-BRK-PAD in stock": ("part_stock", "demo-brk-pad"),
        "Which deliveries are late?": ("deliveries", "late"),
        "What arrives today?": ("deliveries", "today"),
        "What is waiting for approval?": ("pending_approvals", None),
        "Who is free right now?": ("schedule_today", None),
        "hello": ("help", None),
    }

    def test_questions_route_to_the_right_tool(self):
        for question, expected in self.CASES.items():
            self.assertEqual(assistant.detect_intent(question), expected, question)


class RulesAnswers(unittest.TestCase):
    def setUp(self):
        self.tools = FakeAssistantTools()

    def ask(self, question):
        return assistant.ask(question, self.tools)

    def test_overview_lists_what_needs_attention(self):
        result = self.ask("What needs my attention today?")
        self.assertEqual(result["mode"], "rules")
        self.assertIn("3 jobs blocked on parts", result["answer"])
        self.assertIn("1 delivery past their ETA", result["answer"])

    def test_blocked_jobs_link_their_repair_orders(self):
        result = self.ask("Which jobs are blocked?")
        self.assertIn("RO-DEMO-1009 (Urgent)", result["answer"])
        self.assertIn("Nothing is on order for RO-DEMO-1011", result["answer"])
        self.assertEqual([r["roNumber"] for r in result["records"]], ["RO-DEMO-1009", "RO-DEMO-1011"])

    def test_repair_order_details(self):
        answer = self.ask("status of RO-DEMO-1009")["answer"]
        self.assertIn("Front brake pad set x 3: 0 of 3 held", answer)
        self.assertIn("On order: 3 x Front brake pad set from AutoResolve Pune East", answer)
        self.assertIn("1 plan waiting for approval", answer)

    def test_unknown_repair_order(self):
        self.assertIn("can't find RO-NOPE-1", self.ask("what about RO-NOPE-1")["answer"])

    def test_part_stock_shows_here_sisters_and_vendors(self):
        answer = self.ask("Do we have front brake pads?")["answer"]
        self.assertIn("0 free here, 2 reserved", answer)
        self.assertIn("AutoResolve Pune East 10 (~1.5h)", answer)
        self.assertIn("QuickParts Express 8 at ₹2,100", answer)

    def test_no_matching_part(self):
        self.assertIn("No part matches", self.ask("do we have flux capacitors")["answer"])

    def test_late_deliveries(self):
        answer = self.ask("Which deliveries are late?")["answer"]
        self.assertIn("5h late", answer)
        self.assertIn("ETA moved 1 time", answer)

    def test_pending_and_schedule(self):
        self.assertIn("RO-DEMO-1009: Front brake pad set short 3", self.ask("What is waiting for approval?")["answer"])
        answer = self.ask("Who is free right now?")["answer"]
        self.assertIn("Free right now: Imran, Kavita.", answer)
        self.assertIn("12:00 pm: RO-DEMO-1002 with Suresh", answer)

    def test_help(self):
        result = self.ask("hi")
        self.assertIn("I only read data", result["answer"])
        self.assertEqual(result["records"], [])
        self.assertTrue(result["suggestions"])


class LLMMode(unittest.TestCase):
    def setUp(self):
        self.tools = FakeAssistantTools()

    def test_llm_answer_is_used_when_it_only_names_known_jobs(self):
        fake = {"answer": "RO-DEMO-1009 is blocked; pads arrive in 2h.", "toolCalls": ["blocked_repair_orders"],
                "seen": [self.tools.blocked_repair_orders()]}
        with mock.patch.object(assistant, "answer_with_llm", return_value=fake):
            result = assistant.ask("anything blocked?", self.tools, provider="gemini")
        self.assertEqual(result["mode"], "llm")
        self.assertEqual(result["records"][0]["roNumber"], "RO-DEMO-1009")

    def test_llm_answer_inventing_a_repair_order_is_replaced(self):
        fake = {"answer": "RO-DEMO-9999 is the most urgent job.", "toolCalls": ["blocked_repair_orders"],
                "seen": [self.tools.blocked_repair_orders()]}
        with mock.patch.object(assistant, "answer_with_llm", return_value=fake):
            result = assistant.ask("Which jobs are blocked?", self.tools, provider="gemini")
        self.assertEqual(result["mode"], "rules")
        self.assertIn("RO-DEMO-9999", result["note"])
        self.assertNotIn("RO-DEMO-9999", result["answer"])

    def test_llm_failure_falls_back_to_rules(self):
        with mock.patch.object(assistant, "answer_with_llm", side_effect=TimeoutError("504")):
            result = assistant.ask("Which jobs are blocked?", self.tools, provider="gemini")
        self.assertEqual(result["mode"], "rules")
        self.assertIn("unavailable", result["note"])
        self.assertIn("RO-DEMO-1009", result["answer"])


if __name__ == "__main__":
    unittest.main()
