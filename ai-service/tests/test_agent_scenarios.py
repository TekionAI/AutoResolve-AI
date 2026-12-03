"""#44: the agent test suite. Fixed scenarios run through the whole agent
(graph, planner, scheduling, guardrails) with fake tools and no LLM, and
pin down what the agent must decide. A few tests swap in a fake LLM answer
to prove the guardrails catch what a model could get wrong.

Run from the ai-service folder:
    python -m unittest discover -s tests -t . -v
"""
import copy
import unittest
from datetime import datetime, timedelta
from unittest import mock

from agent import graph, guardrails
from agent.graph import AgentInputError, run_agent
from tests.agent_fakes import (
    NOW, PART_ID, PART_PRICE, FakeTools, alternate, default_ro, request, sister, vendor,
)

PUNE_EAST = sister("s1", "AutoResolve Pune East", qty=10, eta=1.5, reliability=96)
MUMBAI = sister("s2", "AutoResolve Mumbai West", qty=4, eta=4, reliability=94)
BOSCH = vendor("v1", "Bosch Authorised Distributor Pune", qty=20, price=2400, eta=6, reliability=92)
QUICKPARTS = vendor("v2", "QuickParts Express", qty=8, price=2100, eta=4, reliability=65)
SLOW_VENDOR = vendor("v3", "Spareways Mumbai", qty=15, price=2200, eta=48, reliability=78)


def run(tools, **req):
    return run_agent(request(**req), tools, now=NOW)


def without_timings(result):
    result = copy.deepcopy(result)
    for step in result["trace"]:
        step.pop("ms", None)
    return result


class NoLLM(unittest.TestCase):
    """Every scenario runs in rules mode unless a test says otherwise, even
    if a developer's .env holds a real LLM key."""

    def setUp(self):
        patcher = mock.patch.object(graph, "llm_provider", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)


class SourcingScenarios(NoLLM):
    def test_sister_store_covers_everything_and_job_is_rebooked(self):
        result = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}, vendors={PART_ID: [BOSCH]}))
        plan = result["plan"]

        self.assertEqual(plan["action"], "source_parts")
        self.assertEqual(plan["totals"]["shortfall"], 0)
        self.assertEqual(sum(s["quantity"] for s in plan["sources"]), 3)
        self.assertEqual(plan["sources"][0]["sourceName"], "AutoResolve Pune East")
        start = datetime.fromisoformat(plan["reschedule"]["returnSlotStart"])
        self.assertGreaterEqual(start, NOW + timedelta(hours=plan["totals"]["etaHours"]))
        self.assertIn(plan["reschedule"]["returnSlotLocal"], result["customerMessage"]["text"])
        self.assertTrue(result["guardrails"]["passed"])
        self.assertEqual(result["guardrails"]["fixes"], [])
        self.assertEqual(result["mode"], "rules")

    def test_splits_across_sources_when_none_has_enough(self):
        small_east = {**PUNE_EAST, "availableQuantity": 2}
        small_mumbai = {**MUMBAI, "availableQuantity": 1}
        result = run(FakeTools(sisters={PART_ID: [small_east, small_mumbai]}))
        sources = result["plan"]["sources"]

        self.assertEqual(sum(s["quantity"] for s in sources), 3)
        self.assertEqual(len(sources), 2)
        self.assertEqual(result["plan"]["totals"]["etaHours"], max(s["etaHours"] for s in sources))
        self.assertTrue(result["guardrails"]["passed"])

    def test_nothing_anywhere_means_wait_and_no_booking(self):
        result = run(FakeTools())
        plan = result["plan"]

        self.assertEqual(plan["action"], "wait")
        self.assertIsNone(plan["reschedule"])
        self.assertEqual(result["confidence"], 0.3)
        self.assertIn("out of stock", result["customerMessage"]["text"])
        self.assertTrue(result["guardrails"]["passed"])

    def test_partial_cover_never_rebooks(self):
        one_left = {**PUNE_EAST, "availableQuantity": 1}
        result = run(FakeTools(sisters={PART_ID: [one_left]}))
        plan = result["plan"]

        self.assertEqual(plan["totals"]["fulfilledQuantity"], 1)
        self.assertEqual(plan["totals"]["shortfall"], 2)
        self.assertIsNone(plan["reschedule"])
        self.assertNotIn("complete the work by", result["customerMessage"]["text"])

    def test_warranty_safe_alternate_beats_a_two_day_delivery(self):
        tools = FakeTools(
            vendors={PART_ID: [SLOW_VENDOR]},
            alternates={PART_ID: [alternate("p2", "Front brake pad set (superseded)", qty_on_shelf=5)]},
        )
        result = run(tools)
        plan = result["plan"]

        self.assertEqual(plan["action"], "use_alternate_part")
        self.assertEqual(plan["alternatePart"]["partId"], "p2")
        self.assertEqual(plan["sources"], [])
        self.assertTrue(result["guardrails"]["passed"])

    def test_never_picks_an_alternate_that_voids_the_warranty(self):
        tools = FakeTools(
            vendors={PART_ID: [SLOW_VENDOR]},
            alternates={PART_ID: [alternate("p3", "Aftermarket pads", qty_on_shelf=5, warranty_safe=False)]},
        )
        plan = run(tools)["plan"]

        self.assertIsNone(plan["alternatePart"])
        self.assertEqual(plan["sources"][0]["sourceName"], "Spareways Mumbai")

    def test_low_fill_rate_counts_fewer_units_and_warns(self):
        tools = FakeTools(
            vendors={PART_ID: [{**QUICKPARTS, "availableQuantity": 5}]},
            fill_rates={"Vendor:v2": {"rate": 0.6, "orders": 5}},
        )
        result = run(tools)
        plan = result["plan"]

        self.assertEqual(plan["totals"]["fulfilledQuantity"], 3)  # 5 listed x 0.6
        self.assertTrue(any("60%" in w for w in plan["warnings"]))

    def test_parts_already_on_order_mean_nothing_to_do(self):
        tools = FakeTools(sisters={PART_ID: [PUNE_EAST]})
        result = run(tools, shortages=[{"partId": PART_ID, "shortfall": 0, "onOrder": 3}])

        self.assertEqual(result["plan"]["action"], "none")
        self.assertNotIn("check_sister_stores", tools.calls)

    def test_pulls_a_ready_job_into_the_free_bay(self):
        ready = [
            {"id": "ro2", "roNumber": "RO-TEST-2001", "priority": "Medium", "createdAt": "2026-12-01"},
            {"id": "ro3", "roNumber": "RO-TEST-2002", "priority": "Urgent", "createdAt": "2026-12-01"},
        ]
        result = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}, ready=ready))

        self.assertEqual(result["plan"]["pullForward"]["roNumber"], "RO-TEST-2002")
        self.assertNotEqual(result["plan"]["pullForward"]["repairOrderId"], "ro1")

    def test_no_free_technician_means_no_slot_but_still_a_plan(self):
        result = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}, technicians=[]))

        self.assertEqual(result["plan"]["action"], "source_parts")
        self.assertIsNone(result["plan"]["reschedule"])

    def test_same_input_gives_the_same_plan(self):
        make = lambda: FakeTools(sisters={PART_ID: [PUNE_EAST, MUMBAI]}, vendors={PART_ID: [BOSCH, QUICKPARTS]})
        self.assertEqual(without_timings(run(make())), without_timings(run(make())))

    def test_unknown_repair_order_is_an_input_error(self):
        with self.assertRaises(AgentInputError):
            run(FakeTools(), repairOrderId="nope")

    def test_every_step_is_traced(self):
        result = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}))
        tools = [step["tool"] for step in result["trace"]]

        for expected in ("load_repair_order", "check_local_stock", "check_sister_stores",
                         "check_vendors", "check_source_history", "rules_decide",
                         "find_return_slot", "draft_customer_sms", "guardrail_check"):
            self.assertIn(expected, tools)
        self.assertEqual(tools[-1], "guardrail_check")


class LearningScenarios(NoLLM):
    """#46: the agent changes its plan because of what happened before."""

    def test_a_usually_late_vendor_is_planned_at_its_real_delivery_time(self):
        history = {
            "sources": {"Vendor:v1": {"deliveries": 5, "late": 4, "avgLateHours": 4.0, "onTimeRate": 0.2,
                                      "accepted": 0, "rejected": 0, "reasons": {}}},
            "rejectedHere": [], "deliveries": 5, "decisions": 0,
        }
        result = run(FakeTools(vendors={PART_ID: [BOSCH]}, history=history))
        option = result["shortParts"][0]["options"][0]
        source = result["plan"]["sources"][0]

        self.assertEqual(option["quotedEtaHours"], 6)
        self.assertEqual(option["etaHours"], 10)
        self.assertEqual(source["etaHours"], 10)
        self.assertLess(option["reliabilityScore"], BOSCH["reliabilityScore"])
        self.assertTrue(any("4h late" in w for w in result["plan"]["warnings"]))

    def test_lateness_can_flip_the_choice_to_another_source(self):
        # On paper QuickParts (4h) beats Bosch (6h); it averages 5h late though
        history = {
            "sources": {"Vendor:v2": {"deliveries": 6, "late": 5, "avgLateHours": 5.0, "onTimeRate": 0.17,
                                      "accepted": 0, "rejected": 0, "reasons": {}}},
            "rejectedHere": [], "deliveries": 6, "decisions": 0,
        }
        quick = {**QUICKPARTS, "reliabilityScore": 85}
        fresh = run(FakeTools(vendors={PART_ID: [BOSCH, quick]}))
        learned = run(FakeTools(vendors={PART_ID: [BOSCH, quick]}, history=history))

        self.assertNotEqual(fresh["shortParts"][0]["options"][0]["sourceName"],
                            learned["shortParts"][0]["options"][0]["sourceName"])
        self.assertEqual(learned["shortParts"][0]["options"][0]["sourceName"], BOSCH["sourceName"])

    def test_too_little_history_changes_nothing(self):
        history = {
            "sources": {"Vendor:v1": {"deliveries": 2, "late": 2, "avgLateHours": 8.0, "onTimeRate": 0.0,
                                      "accepted": 1, "rejected": 1, "reasons": {}}},
            "rejectedHere": [], "deliveries": 2, "decisions": 2,
        }
        option = run(FakeTools(vendors={PART_ID: [BOSCH]}, history=history))["shortParts"][0]["options"][0]

        self.assertEqual(option["etaHours"], 6)
        self.assertEqual(option["learned"], [])

    def test_sources_managers_keep_rejecting_rank_lower(self):
        history = {
            "sources": {"Sister Dealership:s1": {"deliveries": 0, "late": 0, "avgLateHours": 0, "onTimeRate": 1,
                                                 "accepted": 1, "rejected": 3,
                                                 "reasons": {"Too expensive": 1, "Supplier unreliable": 2}}},
            "rejectedHere": [], "deliveries": 0, "decisions": 4,
        }
        before = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}))["shortParts"][0]["options"][0]
        after = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}, history=history))["shortParts"][0]["options"][0]

        self.assertEqual(after["preferencePenalty"], 15)
        self.assertAlmostEqual(before["score"] - after["score"], 15, places=1)
        self.assertTrue(any("supplier unreliable" in n for n in after["learned"]))

    def test_a_source_rejected_for_this_job_is_not_planned_again(self):
        history = {"sources": {}, "rejectedHere": ["Sister Dealership:s1"], "deliveries": 0, "decisions": 1}
        result = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}, vendors={PART_ID: [BOSCH]}, history=history))

        names = {s["sourceName"] for s in result["plan"]["sources"]}
        self.assertNotIn("AutoResolve Pune East", names)
        self.assertEqual(result["plan"]["totals"]["shortfall"], 0)

    def test_a_rejected_source_is_still_used_if_it_is_the_only_one(self):
        history = {"sources": {}, "rejectedHere": ["Sister Dealership:s1"], "deliveries": 0, "decisions": 1}
        result = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}, history=history))

        self.assertEqual(result["plan"]["sources"][0]["sourceName"], "AutoResolve Pune East")
        self.assertTrue(result["guardrails"]["passed"])

    def test_history_errors_never_break_the_plan(self):
        tools = FakeTools(sisters={PART_ID: [PUNE_EAST]})
        tools.get_source_history = mock.Mock(side_effect=RuntimeError("db down"))
        result = run(tools)

        self.assertEqual(result["plan"]["action"], "source_parts")


class LLMGuardrailScenarios(unittest.TestCase):
    """A fake LLM gives answers a real model could give. The guardrails and
    validation must stop every bad one reaching a manager."""

    def run_with_llm(self, decision, tools=None):
        tools = tools or FakeTools(sisters={PART_ID: [PUNE_EAST]}, vendors={PART_ID: [BOSCH]})
        with mock.patch.object(graph, "llm_provider", return_value="gemini"), \
             mock.patch.object(graph, "llm_decide", return_value=decision):
            return run(tools)

    def decision(self, allocations, **extra):
        base = {
            "parts": [{"partId": PART_ID, "alternatePartId": None, "allocations": allocations}],
            "explanation": "Pune East has the pads in stock and can deliver in 1.5h at ₹2,500 each.",
            "customerMessage": "Hi Rakesh, your parts are on the way.",
            "confidence": 0.85,
        }
        base.update(extra)
        return base

    def test_a_good_llm_plan_is_used_as_is(self):
        result = self.run_with_llm(self.decision([{"key": "Sister Dealership:s1", "quantity": 3}]))

        self.assertEqual(result["mode"], "llm")
        self.assertTrue(result["guardrails"]["passed"])
        self.assertEqual(result["guardrails"]["fixes"], [])

    def test_over_ordering_is_rejected_and_rules_take_over(self):
        result = self.run_with_llm(self.decision([{"key": "Sister Dealership:s1", "quantity": 7}]))

        self.assertEqual(result["mode"], "rules")
        self.assertIn("LLM answer rejected", result["note"])
        self.assertEqual(sum(s["quantity"] for s in result["plan"]["sources"]), 3)

    def test_an_invented_supplier_is_rejected(self):
        result = self.run_with_llm(self.decision([{"key": "Vendor:made-up", "quantity": 3}]))

        self.assertEqual(result["mode"], "rules")
        self.assertNotIn("made-up", str(result["plan"]["sources"]))

    def test_sms_with_prices_or_supplier_names_is_replaced(self):
        leaky = "Hi Rakesh, we are buying your pads from AutoResolve Pune East for ₹7,500."
        # No free technician, so no return slot: the model's own SMS would be used
        tools = FakeTools(sisters={PART_ID: [PUNE_EAST]}, technicians=[])
        result = self.run_with_llm(
            self.decision([{"key": "Sister Dealership:s1", "quantity": 3}], customerMessage=leaky), tools
        )
        # The template may decide no SMS is needed at all; either way, no leak
        sms = (result["customerMessage"] or {}).get("text") or ""

        self.assertIn("used_template_sms", result["guardrails"]["fixes"])
        self.assertNotIn("₹", sms)
        self.assertNotIn("Pune East", sms)
        self.assertTrue(result["guardrails"]["passed"])

    def test_invented_figures_in_the_explanation_are_replaced(self):
        result = self.run_with_llm(self.decision(
            [{"key": "Sister Dealership:s1", "quantity": 3}],
            explanation="This saves the workshop ₹48,000 compared with waiting.",
        ))

        self.assertIn("used_template_explanation", result["guardrails"]["fixes"])
        self.assertNotIn("48,000", result["explanation"])

    def test_llm_ignoring_a_managers_rejection_is_replanned(self):
        history = {"sources": {}, "rejectedHere": ["Sister Dealership:s1"], "deliveries": 0, "decisions": 1}
        tools = FakeTools(sisters={PART_ID: [PUNE_EAST]}, vendors={PART_ID: [BOSCH]}, history=history)
        result = self.run_with_llm(self.decision([{"key": "Sister Dealership:s1", "quantity": 3}]), tools)

        self.assertIn("replanned_with_rules", result["guardrails"]["fixes"])
        self.assertEqual(result["mode"], "rules")
        self.assertNotIn("Pune East", " ".join(s["sourceName"] for s in result["plan"]["sources"]))
        caught = [v["check"] for v in result["guardrails"]["caught"]]
        self.assertIn("respects_manager_rejection", caught)

    def test_llm_failure_falls_back_to_rules(self):
        tools = FakeTools(sisters={PART_ID: [PUNE_EAST]})
        with mock.patch.object(graph, "llm_provider", return_value="gemini"), \
             mock.patch.object(graph, "llm_decide", side_effect=TimeoutError("504")):
            result = run(tools)

        self.assertEqual(result["mode"], "rules")
        self.assertIn("LLM unavailable", result["note"])
        self.assertEqual(result["plan"]["action"], "source_parts")


class ResultContract(NoLLM):
    """The backend (agentService.js) reads these fields; keep them stable."""

    def test_result_has_every_field_the_backend_reads(self):
        result = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}))
        for key in ("success", "mode", "repairOrderId", "roNumber", "trigger", "plan",
                    "explanation", "customerMessage", "trace", "confidence", "shortParts", "guardrails"):
            self.assertIn(key, result)
        for key in ("action", "sources", "alternatePart", "reschedule", "pullForward",
                    "costComparison", "warnings", "totals"):
            self.assertIn(key, result["plan"])
        for key in ("passed", "checks", "violations", "caught", "fixes"):
            self.assertIn(key, result["guardrails"])
        self.assertEqual(result["guardrails"]["checks"], len(guardrails.CHECKS))

    def test_option_prices_come_from_the_part_for_sister_stores(self):
        option = run(FakeTools(sisters={PART_ID: [PUNE_EAST]}))["shortParts"][0]["options"][0]
        self.assertEqual(option["unitPrice"], PART_PRICE)


if __name__ == "__main__":
    unittest.main()
