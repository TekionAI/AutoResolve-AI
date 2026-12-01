"""#46: what the agent learns from past deliveries and manager decisions."""
import unittest
from datetime import datetime, timedelta, timezone

from agent import history, planner

T0 = datetime(2026, 11, 20, 6, 0, tzinfo=timezone.utc)


def delivery(source_id, late_by_hours, kind="Vendor", slipped_from=None):
    promised = T0
    row = {
        "sourceType": kind,
        "vendor": source_id if kind == "Vendor" else None,
        "sourceDealership": source_id if kind != "Vendor" else None,
        "expectedAt": promised + timedelta(hours=3) if slipped_from else promised,
        "receipts": [{"receivedAt": promised + timedelta(hours=late_by_hours)}],
    }
    if slipped_from:
        row["etaChanges"] = [{"from": promised, "to": promised + timedelta(hours=3)}]
    return row


def decision(status, sources, reason=None, ro="ro9"):
    return {
        "repairOrder": ro,
        "status": status,
        "review": {"reason": reason} if reason else {},
        "proposedSources": [{"sourceType": "Vendor", "vendor": s} for s in sources],
    }


class History(unittest.TestCase):
    def test_lateness_is_measured_against_the_first_promise(self):
        # Supplier moved the ETA by 3h, then delivered 4h after the ORIGINAL time
        row = delivery("v1", 4, slipped_from=True)
        self.assertAlmostEqual(history.late_hours(row), 4)

    def test_early_deliveries_count_as_zero_late(self):
        self.assertEqual(history.late_hours(delivery("v1", -2)), 0)

    def test_summary_per_source(self):
        rows = [delivery("v1", 0), delivery("v1", 6), delivery("v1", 4), delivery("v1", 0.25)]
        summary = history.summarize(rows, [])
        v1 = summary["sources"]["Vendor:v1"]

        self.assertEqual(v1["deliveries"], 4)
        self.assertEqual(v1["late"], 2)  # 0.25h is within the grace
        self.assertEqual(v1["avgLateHours"], 2.5)  # (6 + 4) / 4 deliveries
        self.assertEqual(v1["onTimeRate"], 0.5)
        self.assertEqual(summary["deliveries"], 4)

    def test_rows_without_dates_are_skipped(self):
        summary = history.summarize([{"sourceType": "Vendor", "vendor": "v1", "receipts": []}], [])
        self.assertEqual(summary["deliveries"], 0)

    def test_manager_decisions_and_reasons(self):
        recs = [
            decision("Applied", ["v1"]),
            decision("Rejected", ["v1", "v2"], reason="Too slow"),
            decision("Rejected", ["v2"], reason="Supplier unreliable", ro="ro1"),
            decision("Pending", ["v2"]),
        ]
        summary = history.summarize([], recs, repair_order_id="ro1")

        self.assertEqual(summary["decisions"], 3)
        self.assertEqual(summary["sources"]["Vendor:v1"]["accepted"], 1)
        self.assertEqual(summary["sources"]["Vendor:v1"]["rejected"], 1)
        self.assertEqual(summary["sources"]["Vendor:v2"]["reasons"], {"Too slow": 1, "Supplier unreliable": 1})
        self.assertEqual(summary["rejectedHere"], ["Vendor:v2"])


class ApplyHistory(unittest.TestCase):
    OPTION = {"sourceType": "Vendor", "sourceId": "v1", "sourceName": "Bosch", "availableQuantity": 5,
              "unitPrice": 2400.0, "etaHours": 6, "reliabilityScore": 92}

    def test_no_history_keeps_the_quoted_figures(self):
        [o] = planner.apply_history([self.OPTION], {})
        self.assertEqual((o["etaHours"], o["reliabilityScore"], o["preferencePenalty"]), (6, 92, 0))
        self.assertEqual(o["learned"], [])

    def test_late_source_gets_a_longer_eta_and_lower_reliability(self):
        h = {"Vendor:v1": {"deliveries": 5, "late": 4, "avgLateHours": 3.5, "onTimeRate": 0.2,
                           "accepted": 0, "rejected": 0, "reasons": {}}}
        [o] = planner.apply_history([self.OPTION], h)
        self.assertEqual(o["etaHours"], 9.5)
        self.assertEqual(o["quotedEtaHours"], 6)
        self.assertEqual(o["reliabilityScore"], 56.0)  # 0.5 x 92 + 50 x 0.2
        self.assertEqual(len(o["learned"]), 2)

    def test_penalty_scales_with_how_often_managers_say_no(self):
        h = {"Vendor:v1": {"deliveries": 0, "late": 0, "avgLateHours": 0, "onTimeRate": 1,
                           "accepted": 0, "rejected": 4, "reasons": {"Too slow": 4}}}
        [o] = planner.apply_history([self.OPTION], h)
        self.assertEqual(o["preferencePenalty"], 20)
        self.assertIn("too slow", o["learned"][0])

    def test_rejected_here_is_skipped_only_while_alternatives_exist(self):
        other = {**self.OPTION, "sourceId": "v2"}
        options = planner.apply_history([self.OPTION, other], {}, rejected_here=["Vendor:v1"])
        self.assertEqual([o["sourceId"] for o in planner.plannable(options)], ["v2"])

        empty_other = {**other, "availableQuantity": 0}
        options = planner.apply_history([self.OPTION, empty_other], {}, rejected_here=["Vendor:v1"])
        self.assertEqual(len(planner.plannable(options)), 2)


class Effects(unittest.TestCase):
    def test_effects_match_what_the_planner_does(self):
        entry = {"deliveries": 5, "late": 4, "avgLateHours": 3.5, "onTimeRate": 0.2, "accepted": 1, "rejected": 3}
        out = history.effects(entry)
        self.assertEqual(out[0], "Adds 3.5h to its quoted delivery time")
        self.assertIn("20%", out[1])
        self.assertIn("15 points lower", out[2])

    def test_little_history_has_no_effect(self):
        self.assertEqual(history.effects({"deliveries": 2, "avgLateHours": 9, "accepted": 0, "rejected": 2}), [])


if __name__ == "__main__":
    unittest.main()
