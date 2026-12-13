"""#153: an urgent job doesn't rely on an unproven source alone. Split the
order with a proven source, or order one buffer unit.

Run from the ai-service folder:
    python -m unittest tests.test_hedge -v
"""
import copy
import unittest
from unittest import mock

from agent import graph, guardrails, planner
from agent.graph import run_agent
from tests.agent_fakes import NOW, PART_ID, FakeTools, default_ro, request, sister, vendor


def opt(source_id, name, qty, eta, basis, listed=None, fill=0.9, source_type="Vendor", price=2000.0, score=70):
    return {
        "sourceType": source_type,
        "sourceId": source_id,
        "sourceName": name,
        "availableQuantity": qty,
        "listedQuantity": listed if listed is not None else qty,
        "unitPrice": price,
        "etaHours": eta,
        "fillRate": fill,
        "fillRateBasis": basis,
        "fillRateSource": "Brakes parts average (30 orders)" if basis in planner.UNPROVEN_BASES else None,
        "score": score,
        "reliabilityScore": 80,
    }


NEW = opt("v9", "Spares Hub", qty=6, eta=4, basis="category", listed=8)
PROVEN = opt("s1", "Pune East", qty=3, eta=2, basis="history", source_type="Sister Dealership", price=2500.0)


def shortage(options, shortfall=4):
    return [{"partId": "p1", "name": "Front brake pad set", "shortfall": shortfall,
             "options": copy.deepcopy(options), "alternates": []}]


def decision(*allocations):
    return {"parts": [{"partId": "p1", "alternatePartId": None,
                       "allocations": [{"key": k, "quantity": q} for k, q in allocations]}],
            "strategy": "balanced"}


class Hedge(unittest.TestCase):
    def test_only_urgent_jobs_are_hedged(self):
        d = decision(("Vendor:v9", 4))
        for priority in ("High", "Medium", "Low", None):
            out, notes = planner.hedge_unproven(shortage([NEW, PROVEN]), d, priority)
            self.assertIs(out, d)
            self.assertEqual(notes, [])

    def test_split_half_to_a_proven_source(self):
        out, notes = planner.hedge_unproven(shortage([NEW, PROVEN]), decision(("Vendor:v9", 4)), "Urgent")
        allocs = {a["key"]: a for a in out["parts"][0]["allocations"]}
        self.assertEqual(allocs["Vendor:v9"]["quantity"], 2)
        self.assertEqual(allocs["Sister Dealership:s1"]["quantity"], 2)
        self.assertEqual({a["hedge"] for a in allocs.values()}, {"split"})
        self.assertIn("2 of the 4 × Front brake pad set now come from Pune East", notes[0])
        self.assertIn("Brakes parts average", notes[0])

    def test_split_adds_to_an_existing_proven_line(self):
        out, _ = planner.hedge_unproven(
            shortage([NEW, {**PROVEN, "availableQuantity": 5}], shortfall=5),
            decision(("Vendor:v9", 4), ("Sister Dealership:s1", 1)),
            "Urgent",
        )
        allocs = out["parts"][0]["allocations"]
        self.assertEqual(len({a["key"] for a in allocs}), len(allocs))  # no duplicate source lines
        self.assertEqual({a["key"]: a["quantity"] for a in allocs}, {"Vendor:v9": 2, "Sister Dealership:s1": 3})

    def test_split_is_limited_by_the_proven_source_stock(self):
        out, _ = planner.hedge_unproven(
            shortage([NEW, {**PROVEN, "availableQuantity": 1}], shortfall=6), decision(("Vendor:v9", 6)), "Urgent"
        )
        allocs = {a["key"]: a["quantity"] for a in out["parts"][0]["allocations"]}
        self.assertEqual(allocs, {"Vendor:v9": 5, "Sister Dealership:s1": 1})

    def test_one_unit_gets_a_buffer(self):
        out, notes = planner.hedge_unproven(shortage([NEW, PROVEN], 1), decision(("Vendor:v9", 1)), "Urgent")
        [a] = out["parts"][0]["allocations"]
        self.assertEqual((a["quantity"], a["buffer"], a["hedge"]), (1, 1, "buffer"))
        self.assertIn("1 extra Front brake pad set ordered from Spares Hub as a buffer", notes[0])

    def test_proven_source_much_slower_means_buffer_not_split(self):
        slow = {**PROVEN, "etaHours": NEW["etaHours"] + planner.HEDGE_MAX_EXTRA_HOURS + 1}
        out, _ = planner.hedge_unproven(shortage([NEW, slow]), decision(("Vendor:v9", 4)), "Urgent")
        [a] = out["parts"][0]["allocations"]
        self.assertEqual((a["quantity"], a.get("buffer")), (4, 1))

    def test_a_poor_record_is_not_a_backup(self):
        poor = {**PROVEN, "fillRate": 0.5}
        out, _ = planner.hedge_unproven(shortage([NEW, poor]), decision(("Vendor:v9", 4)), "Urgent")
        self.assertEqual(out["parts"][0]["allocations"][0].get("hedge"), "buffer")

    def test_no_spare_unit_listed_only_warns(self):
        tight = {**NEW, "listedQuantity": 4, "availableQuantity": 4}
        d = decision(("Vendor:v9", 4))
        out, notes = planner.hedge_unproven(shortage([tight]), d, "Urgent")
        self.assertEqual(out["parts"][0]["allocations"], [{"key": "Vendor:v9", "quantity": 4}])
        self.assertIn("check its stock by phone", notes[0])

    def test_proven_sources_are_left_alone(self):
        out, notes = planner.hedge_unproven(shortage([PROVEN]), decision(("Sister Dealership:s1", 3)), "Urgent")
        self.assertEqual(notes, [])
        self.assertEqual(out["parts"][0]["allocations"], [{"key": "Sister Dealership:s1", "quantity": 3}])


class BufferInThePlan(unittest.TestCase):
    def plan(self):
        shortages = shortage([NEW, PROVEN], 1)
        hedged, _ = planner.hedge_unproven(shortages, decision(("Vendor:v9", 1)), "Urgent")
        return planner.assemble_plan(shortages, hedged), shortages

    def test_buffer_is_ordered_and_paid_for_but_not_counted_for_the_job(self):
        plan, _ = self.plan()
        [src] = plan["sources"]
        self.assertEqual((src["quantity"], src["bufferQuantity"], src["hedge"]), (2, 1, "buffer"))
        self.assertEqual(src["estimatedCost"], 4000.0)
        self.assertEqual(plan["totals"]["fulfilledQuantity"], 1)
        self.assertEqual(plan["totals"]["shortfall"], 0)

    def test_guardrails_accept_the_buffer(self):
        plan, shortages = self.plan()
        self.assertEqual(guardrails.check_sources(plan, shortages), [])
        self.assertEqual(guardrails.check_totals(plan), [])

    def test_guardrails_still_block_a_hidden_extra_unit(self):
        plan, shortages = self.plan()
        plan["sources"][0]["hedge"] = None  # an extra unit without saying why
        checks = {v["check"] for v in guardrails.check_sources(plan, shortages)}
        self.assertIn("positive_quantity", checks)

    def test_guardrails_block_more_than_the_source_lists(self):
        plan, shortages = self.plan()
        shortages[0]["options"][0]["listedQuantity"] = 1
        checks = {v["check"] for v in guardrails.check_sources(plan, shortages)}
        self.assertIn("within_source_stock", checks)


class AgentHedgesUrgentJobs(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(graph, "llm_provider", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def tools(self, priority):
        return FakeTools(
            ro=default_ro(required=4, priority=priority),
            sisters={PART_ID: [sister("s1", "Pune East", 3, eta=2)]},
            vendors={PART_ID: [vendor("v9", "Spares Hub", qty=8, price=1500, eta=1.5, reliability=95)]},
            fill_rates={"Sister Dealership:s1": {"rate": 1.0, "orders": 10}},
            category_rates={"Brakes": {"rate": 0.9, "orders": 30}},
        )

    def test_urgent_job_gets_a_hedged_plan(self):
        result = run_agent(request(), self.tools("Urgent"), now=NOW)
        plan = result["plan"]
        self.assertTrue(plan["hedged"], plan)
        self.assertTrue(any(s.get("hedge") for s in plan["sources"]))
        self.assertTrue(any(w.startswith("Urgent job:") for w in plan["warnings"]))
        self.assertTrue(any(s["tool"] == "hedge_unproven" for s in result["trace"]))
        self.assertEqual(plan["totals"]["fulfilledQuantity"], 4)

    def test_high_priority_job_is_not_hedged(self):
        plan = run_agent(request(), self.tools("High"), now=NOW)["plan"]
        self.assertFalse(plan["hedged"])
        self.assertFalse(any(s.get("hedge") for s in plan["sources"]))


if __name__ == "__main__":
    unittest.main()
