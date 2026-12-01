"""#44: each guardrail on its own. A clean plan passes; each broken plan
fails exactly the check that should catch it."""
import copy
import unittest
from datetime import timedelta

from agent import guardrails
from tests.agent_fakes import NOW, PART_ID, default_ro

SHORTAGES = [{
    "partId": PART_ID,
    "name": "Front brake pad set",
    "unitPrice": 2500.0,
    "shortfall": 3,
    "options": [
        {"sourceType": "Sister Dealership", "sourceId": "s1", "sourceName": "AutoResolve Pune East",
         "availableQuantity": 10, "unitPrice": 2500.0, "etaHours": 1.5, "reliabilityScore": 96},
        {"sourceType": "Vendor", "sourceId": "v1", "sourceName": "Bosch Pune",
         "availableQuantity": 2, "unitPrice": 2400.0, "etaHours": 6, "reliabilityScore": 92},
    ],
    "alternates": [
        {"partId": "p2", "partNumber": "ALT-2", "name": "Superseded pads", "unitPrice": 2300.0,
         "relation": "Superseded", "warrantySafe": True, "localAvailable": 5},
        {"partId": "p3", "partNumber": "ALT-3", "name": "Aftermarket pads", "unitPrice": 1500.0,
         "relation": "Aftermarket", "warrantySafe": False, "localAvailable": 5},
    ],
}]


def source(source_id="s1", name="AutoResolve Pune East", qty=3, price=2500.0, eta=1.5, kind="Sister Dealership"):
    return {"sourceType": kind, "sourceId": source_id, "sourceName": name, "partId": PART_ID,
            "quantity": qty, "unitPrice": price, "etaHours": eta, "estimatedCost": round(price * qty, 2)}


def clean_plan():
    start = NOW + timedelta(hours=3)
    return {
        "action": "source_parts",
        "sources": [source()],
        "alternatePart": None,
        "reschedule": {"returnSlotStart": start.isoformat(),
                       "returnSlotEnd": (start + timedelta(hours=3)).isoformat()},
        "pullForward": {"repairOrderId": "ro2", "roNumber": "RO-2"},
        "costComparison": None,
        "warnings": [],
        "totals": {"cost": 7500.0, "etaHours": 1.5, "fulfilledQuantity": 3, "shortfall": 0},
    }


def check(plan, sms="Hi Rakesh, a part for your Swift is on its way.", explanation="Total ₹7,500.", shortages=SHORTAGES):
    return guardrails.check_plan(plan=plan, shortages=shortages, ro=default_ro(), now=NOW,
                                 sms=sms, explanation=explanation, labour_rate=1500)


def failed(report):
    return sorted({v["check"] for v in report["violations"] if v["severity"] == guardrails.BLOCK})


class Guardrails(unittest.TestCase):
    def test_a_clean_plan_passes_every_check(self):
        report = check(clean_plan())
        self.assertTrue(report["passed"])
        self.assertEqual(report["violations"], [])
        self.assertEqual(report["checks"], len(guardrails.CHECKS))

    def test_unknown_source(self):
        plan = clean_plan()
        plan["sources"] = [source(source_id="ghost", name="Ghost Motors")]
        self.assertEqual(failed(check(plan)), ["known_source"])

    def test_more_than_the_source_has(self):
        plan = clean_plan()
        plan["sources"] = [source("v1", "Bosch Pune", qty=3, price=2400.0, eta=6, kind="Vendor")]
        plan["totals"].update(cost=7200.0, etaHours=6)
        plan["reschedule"] = None
        self.assertEqual(failed(check(plan, explanation="")), ["within_source_stock"])

    def test_more_than_is_short(self):
        plan = clean_plan()
        plan["sources"] = [source(qty=4)]
        plan["totals"]["cost"] = 10000.0
        self.assertEqual(failed(check(plan, explanation="")), ["within_shortfall"])

    def test_zero_or_fractional_quantity(self):
        for qty in (0, -1, 1.5):
            plan = clean_plan()
            plan["sources"] = [source(qty=qty)]
            self.assertIn("positive_quantity", failed(check(plan, explanation="")), qty)

    def test_price_must_match_the_tools(self):
        plan = clean_plan()
        plan["sources"] = [source(price=1999.0)]
        self.assertIn("price_matches_tools", failed(check(plan, explanation="")))

    def test_line_costs_and_eta_must_add_up(self):
        plan = clean_plan()
        plan["sources"][0]["estimatedCost"] = 100.0
        self.assertIn("totals_add_up", failed(check(plan, explanation="")))

        plan = clean_plan()
        plan["totals"]["etaHours"] = 0.5
        self.assertIn("totals_add_up", failed(check(plan, explanation="")))

    def test_manager_rejection_is_respected_while_others_have_stock(self):
        shortages = copy.deepcopy(SHORTAGES)
        shortages[0]["options"][0]["rejectedHere"] = True
        self.assertEqual(failed(check(clean_plan(), shortages=shortages)), ["respects_manager_rejection"])

    def test_alternate_must_be_approved_in_stock_and_warranty_safe(self):
        plan = clean_plan()
        plan.update(sources=[], reschedule=None, action="use_alternate_part",
                    alternatePart={"forPartId": PART_ID, "partId": "p9", "name": "Unknown", "quantity": 3})
        plan["totals"].update(cost=0, etaHours=0)
        self.assertEqual(failed(check(plan, explanation="")), ["alternate_known"])

        plan["alternatePart"].update(partId="p3", name="Aftermarket pads")
        self.assertEqual(failed(check(plan, explanation="")), ["alternate_warranty_safe"])

        shortages = copy.deepcopy(SHORTAGES)
        shortages[0]["alternates"][0]["localAvailable"] = 1
        plan["alternatePart"].update(partId="p2", name="Superseded pads")
        self.assertEqual(failed(check(plan, explanation="", shortages=shortages)), ["alternate_in_stock"])

    def test_non_warranty_alternate_is_only_a_warning_when_nothing_else_exists(self):
        shortages = copy.deepcopy(SHORTAGES)
        for option in shortages[0]["options"]:
            option["availableQuantity"] = 0
        plan = clean_plan()
        plan.update(sources=[], reschedule=None, action="use_alternate_part",
                    alternatePart={"forPartId": PART_ID, "partId": "p3", "name": "Aftermarket pads", "quantity": 3})
        report = check(plan, explanation="", shortages=shortages)
        self.assertTrue(report["passed"])
        self.assertEqual(report["violations"][0]["severity"], guardrails.WARN)

    def test_return_slot_rules(self):
        plan = clean_plan()
        plan["reschedule"]["returnSlotStart"] = (NOW - timedelta(hours=1)).isoformat()
        self.assertIn("slot_in_future", failed(check(plan)))

        plan = clean_plan()
        plan["reschedule"]["returnSlotStart"] = (NOW + timedelta(minutes=30)).isoformat()
        self.assertEqual(failed(check(plan)), ["slot_after_parts"])

        plan = clean_plan()
        plan["totals"]["shortfall"] = 1
        self.assertEqual(failed(check(plan)), ["rebook_only_when_covered"])

    def test_pull_forward_must_be_another_job(self):
        plan = clean_plan()
        plan["pullForward"] = {"repairOrderId": "ro1", "roNumber": "RO-TEST-1009"}
        self.assertEqual(failed(check(plan)), ["pull_forward_other_job"])

    def test_sms_rules(self):
        self.assertEqual(failed(check(clean_plan(), sms="x" * 400)), ["sms_length"])
        self.assertEqual(failed(check(clean_plan(), sms="Parts cost Rs. 7,500 in total.")), ["sms_no_internal_details"])
        self.assertEqual(failed(check(clean_plan(), sms="Coming from AutoResolve Pune East today.")), ["sms_no_internal_details"])
        self.assertTrue(check(clean_plan(), sms=None)["passed"])

    def test_explanation_may_only_quote_known_amounts(self):
        self.assertTrue(check(clean_plan(), explanation="3 at ₹2,500 each, total ₹7,500, idle bay ₹1,500/h.")["passed"])
        self.assertEqual(failed(check(clean_plan(), explanation="Saves ₹12,345.")), ["explanation_figures_known"])
        # words ending in "rs" followed by a comma are not rupee amounts
        self.assertTrue(check(clean_plan(), explanation="Over 5 recent orders, so we count 3.")["passed"])


if __name__ == "__main__":
    unittest.main()
