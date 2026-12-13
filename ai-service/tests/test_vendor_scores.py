"""#139 + #140: Ask AutoResolve "most reliable vendor", and the vendor
scorecard reaching the agent (#137).

Run from the ai-service folder:
    python -m unittest tests.test_vendor_scores -v
"""
import unittest
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from agent import assistant
from agent.vendor_scores import vendor_score_summary

NOW = datetime(2026, 12, 13, 5, 30, tzinfo=timezone.utc)

ROWS = [
    {"name": "Steady Supply", "score": 92.0, "grade": "A", "basis": "history", "orders": 12,
     "onTimeRate": 0.95, "fillRate": 0.98, "avgDelayHours": 0.5, "month": "2026-12", "part": None},
    {"name": "AutoMart", "score": 78.5, "grade": "B", "basis": "history", "orders": 7,
     "onTimeRate": 0.71, "fillRate": 0.9, "avgDelayHours": 6.0, "month": "2026-12", "part": None},
    {"name": "New Vendor Co", "score": 80.0, "grade": "B", "basis": "prior", "orders": 0,
     "onTimeRate": None, "fillRate": None, "avgDelayHours": None, "month": "2026-12", "part": None},
    {"name": "QuickParts", "score": 45.0, "grade": "D", "basis": "history", "orders": 9,
     "onTimeRate": 0.33, "fillRate": 0.8, "avgDelayHours": 20.0, "month": "2026-12", "part": None},
]


class FakeTools:
    def __init__(self, rows=ROWS):
        self.now = NOW
        self.tz = ZoneInfo("Asia/Kolkata")
        self.dealership = {"name": "AutoResolve Pune Central", "timeZone": "Asia/Kolkata"}
        self.rows = rows
        self.calls = []

    def vendor_scores(self, order="best", part=""):
        self.calls.append((order, part))
        rows = sorted(self.rows, key=lambda r: -r["score"])
        if order == "worst":
            rows = rows[::-1]
        if part:
            rows = [{**r, "part": "Front Brake Pad Set"} for r in rows if r["name"] != "New Vendor Co"]
        return rows


class Intent(unittest.TestCase):
    def test_reliability_questions_go_to_vendor_scores(self):
        for q in ["Which vendor is most reliable?", "best supplier?", "vendor scorecard",
                  "Who is our top vendor", "which vendors perform well"]:
            self.assertEqual(assistant.detect_intent(q)[0], "vendor_scores", q)

    def test_worst_and_late_put_the_weakest_first(self):
        self.assertEqual(assistant.detect_intent("Which vendor is late most often?"), ("vendor_scores", "worst|"))
        self.assertEqual(assistant.detect_intent("least reliable supplier")[1], "worst|")

    def test_a_part_narrows_the_list(self):
        intent, arg = assistant.detect_intent("Most reliable vendor for front brake pads?")
        self.assertEqual(intent, "vendor_scores")
        self.assertEqual(arg, "best|front brake pad")

    def test_delivery_questions_are_unchanged(self):
        self.assertEqual(assistant.detect_intent("Which deliveries are late?")[0], "deliveries")
        self.assertEqual(assistant.detect_intent("What arrives today?")[0], "deliveries")


class Answers(unittest.TestCase):
    def ask(self, q, tools=None):
        tools = tools or FakeTools()
        return assistant.ask(q, tools), tools

    def test_most_reliable_names_the_top_vendor_with_its_record(self):
        out, tools = self.ask("Which vendor is most reliable?")
        self.assertEqual(tools.calls, [("best", "")])
        self.assertTrue(out["answer"].startswith("Most reliable vendor: Steady Supply, score 92 (A)"))
        self.assertIn("95% on time", out["answer"])
        self.assertIn("12 orders", out["answer"])
        self.assertIn("• QuickParts: 45 (D) · 33% on time · 20h late on average · 9 orders", out["answer"])
        self.assertEqual(out["intent"], "vendor_scores")

    def test_a_vendor_with_no_deliveries_says_so(self):
        out, _ = self.ask("vendor scores")
        self.assertIn("• New Vendor Co: 80 (B) · no deliveries yet", out["answer"])

    def test_least_reliable(self):
        out, tools = self.ask("Which supplier is late most often?")
        self.assertEqual(tools.calls, [("worst", "")])
        self.assertTrue(out["answer"].startswith("Least reliable vendor: QuickParts"))

    def test_for_a_part(self):
        out, tools = self.ask("most reliable vendor for front brake pads")
        self.assertEqual(tools.calls, [("best", "front brake pad")])
        self.assertIn("for Front Brake Pad Set", out["answer"])

    def test_no_vendor_for_the_part(self):
        out, _ = self.ask("most reliable vendor for flux capacitor", FakeTools(rows=[]))
        self.assertIn("No vendor lists flux capacitor", out["answer"])

    def test_no_scorecards_yet(self):
        out, _ = self.ask("Which vendor is most reliable?", FakeTools(rows=[]))
        self.assertIn("No vendor has a scorecard yet", out["answer"])

    def test_vendor_scores_is_offered_to_the_llm(self):
        names = [spec[0] for spec in assistant._tool_specs(FakeTools())]
        self.assertIn("vendor_scores", names)


class AgentSeesTheScorecard(unittest.TestCase):
    def test_summary_keeps_what_the_agent_needs(self):
        card = {"score": 61.5, "grade": "C", "basis": "history", "orders": 8, "onTimeRate": 0.5,
                "fillRate": 0.9, "avgDelayHours": 9.0, "month": "2026-12", "observedScore": 61.5}
        self.assertEqual(vendor_score_summary(card), {
            "score": 61.5, "grade": "C", "basis": "history", "orders": 8, "onTimeRate": 0.5,
            "fillRate": 0.9, "avgDelayHours": 9.0, "month": "2026-12",
        })

    def test_no_scorecard(self):
        self.assertIsNone(vendor_score_summary(None))
        self.assertIsNone(vendor_score_summary({"month": "2026-12", "score": None}))


if __name__ == "__main__":
    unittest.main()
