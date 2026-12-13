"""#57 manager priority (Fastest / Cheapest / Balanced) and #59 CO2
estimate per sourcing option."""
import unittest
from unittest import mock

from agent import emissions, graph, guardrails, planner
from agent.graph import run_agent
from tests.agent_fakes import NOW, PART_ID, FakeTools, request, sister, vendor

EAST = {**sister("s1", "AutoResolve Pune East", qty=10, eta=1.5, reliability=96), "distanceKm": 18}
CHEAP = {**vendor("v1", "Budget Parts Pune", qty=10, price=1800, eta=30, reliability=85), "distanceKm": 15}
MID = {**vendor("v2", "Bosch Pune", qty=10, price=2300, eta=6, reliability=92), "distanceKm": 15}

PUNE = {"city": "Pune", "state": "Maharashtra", "coordinates": {"lat": 18.5204, "lng": 73.8567}}
MUMBAI = {"city": "Mumbai", "state": "Maharashtra", "coordinates": {"lat": 19.0760, "lng": 72.8777}}


def run(tools, **req):
    with mock.patch.object(graph, "llm_provider", return_value=None):
        return run_agent(request(**req), tools, now=NOW)


def tools_for(priority="balanced", **extra):
    return FakeTools(sisters={PART_ID: [EAST]}, vendors={PART_ID: [CHEAP, MID]}, priority=priority, **extra)


class Emissions(unittest.TestCase):
    def test_road_distance_from_coordinates(self):
        km, estimated = emissions.road_km(PUNE, MUMBAI)
        self.assertFalse(estimated)
        self.assertTrue(150 < km < 170, km)  # ~120 km straight x 1.3

    def test_fallback_distances(self):
        self.assertEqual(emissions.road_km({"city": "Pune"}, {"city": "pune"}), (15.0, True))
        self.assertEqual(emissions.road_km({"city": "Pune", "state": "MH"}, {"city": "Nashik", "state": "MH"}), (150.0, True))
        self.assertEqual(emissions.road_km({}, {}), (800.0, True))

    def test_one_round_trip_per_source(self):
        self.assertEqual(emissions.trip_co2_kg(18), 9.0)  # 18 km x 2 x 0.25
        self.assertIsNone(emissions.trip_co2_kg(None))
        sources = [{"sourceType": "Vendor", "sourceId": "v2"}, {"sourceType": "Vendor", "sourceId": "v2"},
                   {"sourceType": "Sister Dealership", "sourceId": "s1"}]
        co2 = {"Vendor:v2": 7.5, "Sister Dealership:s1": 9.0}
        self.assertEqual(emissions.plan_co2_kg(sources, co2), 16.5)  # Bosch counted once
        self.assertIsNone(emissions.plan_co2_kg(sources, {"Vendor:v2": 7.5}))

    def test_every_option_and_the_plan_carry_co2(self):
        result = run(tools_for())
        for option in result["shortParts"][0]["options"]:
            self.assertEqual(option["co2Kg"], emissions.trip_co2_kg(option["distanceKm"]))
        plan = result["plan"]
        self.assertEqual(plan["totals"]["co2Kg"], sum(
            {(s["sourceType"], s["sourceId"]): s["co2Kg"] for s in plan["sources"]}.values()
        ))
        self.assertIn("kg CO₂", result["explanation"])

    def test_unknown_distance_means_no_co2_claim(self):
        no_distance = {k: v for k, v in EAST.items() if k != "distanceKm"}
        result = run(FakeTools(sisters={PART_ID: [no_distance]}))
        self.assertIsNone(result["plan"]["totals"]["co2Kg"])
        self.assertNotIn("CO₂", result["explanation"])
        self.assertTrue(result["guardrails"]["passed"])


class ManagerPriority(unittest.TestCase):
    def test_fastest_takes_the_quickest_source(self):
        result = run(tools_for("fastest"))
        self.assertEqual(result["priority"], "fastest")
        self.assertEqual(result["plan"]["sources"][0]["sourceName"], "AutoResolve Pune East")
        self.assertIn("manager's priority is Fastest", result["explanation"])

    def test_cheapest_takes_the_lowest_price_even_if_slow(self):
        result = run(tools_for("cheapest"))
        source = result["plan"]["sources"][0]
        self.assertEqual(source["sourceName"], "Budget Parts Pune")
        self.assertEqual(result["plan"]["totals"]["cost"], 5400)
        self.assertIn("manager's priority is Cheapest", result["explanation"])
        # The cost comparison still shows what that choice costs in bay time
        self.assertGreater(result["plan"]["costComparison"]["idleCostAvoided"], 0)

    def test_balanced_weighs_bay_time_against_price(self):
        result = run(tools_for("balanced"))
        self.assertEqual(result["priority"], "balanced")
        # Budget Parts saves ₹1,500 but the bay waits 28.5h more (₹42,750): not worth it
        self.assertNotEqual(result["plan"]["sources"][0]["sourceName"], "Budget Parts Pune")

    def test_the_request_can_override_the_saved_priority(self):
        result = run(tools_for("cheapest"), priority="fastest")
        self.assertEqual(result["priority"], "fastest")
        self.assertEqual(result["plan"]["sources"][0]["sourceName"], "AutoResolve Pune East")

    def test_unknown_priority_means_balanced(self):
        self.assertEqual(planner.normalize_priority("Greenest"), "balanced")
        self.assertEqual(planner.normalize_priority(None), "balanced")
        self.assertEqual(planner.normalize_priority("Fastest"), "fastest")

    def test_scores_follow_the_priority_weights(self):
        option = {"etaHours": 30, "unitPrice": 1800, "reliabilityScore": 85}
        fast = planner.score_option(option, 2500, "fastest")
        cheap = planner.score_option(option, 2500, "cheapest")
        self.assertGreater(cheap, fast)
        self.assertEqual(planner.score_option(option, 2500), planner.score_option(option, 2500, "balanced"))

    def test_trace_names_the_priority(self):
        result = run(tools_for("cheapest"))
        self.assertIn("manager priority: Cheapest", result["trace"][0]["summary"])

    def test_guardrails_pass_for_every_priority(self):
        for priority in ("balanced", "fastest", "cheapest"):
            result = run(tools_for(priority))
            self.assertTrue(result["guardrails"]["passed"], priority)
            self.assertEqual(result["guardrails"]["fixes"], [], priority)

    def test_llm_ignoring_the_priority_is_replanned(self):
        decision = {
            "parts": [{"partId": PART_ID, "alternatePartId": None,
                       "allocations": [{"key": "Vendor:v1", "quantity": 3}]}],
            "explanation": "Budget Parts is cheapest.",
            "customerMessage": None,
            "confidence": 0.9,
        }
        with mock.patch.object(graph, "llm_provider", return_value="gemini"), \
             mock.patch.object(graph, "llm_decide", return_value=decision) as fake:
            result = run_agent(request(), tools_for("fastest"), now=NOW)

        self.assertEqual(fake.call_args.kwargs.get("priority"), "fastest")
        self.assertIn("replanned_with_rules", result["guardrails"]["fixes"])
        self.assertIn("follows_manager_priority", [v["check"] for v in result["guardrails"]["caught"]])
        self.assertEqual(result["plan"]["sources"][0]["sourceName"], "AutoResolve Pune East")


class SameWeightsEverywhere(unittest.TestCase):
    def test_rank_endpoint_uses_the_planner_weights(self):
        import os
        import re
        main_py = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "main.py")
        with open(main_py, encoding="utf-8") as f:
            text = f.read()
        block = text[text.index("PRIORITY_WEIGHTS = {"):text.index("}", text.index("PRIORITY_WEIGHTS = {"))]
        found = {k: tuple(float(x) for x in v.split(","))
                 for k, v in re.findall(r'"(\w+)": \(([^)]*)\)', block)}
        self.assertEqual(found, planner.PRIORITY_WEIGHTS)


class PriorityGuardrail(unittest.TestCase):
    SHORTAGES = [{
        "partId": PART_ID, "name": "Pads", "unitPrice": 2500.0, "shortfall": 3, "alternates": [],
        "options": [
            {"sourceType": "Sister Dealership", "sourceId": "s1", "sourceName": "East",
             "availableQuantity": 10, "unitPrice": 2500.0, "etaHours": 1.5, "reliabilityScore": 96},
            {"sourceType": "Vendor", "sourceId": "v1", "sourceName": "Budget",
             "availableQuantity": 10, "unitPrice": 1800.0, "etaHours": 30, "reliabilityScore": 85},
        ],
    }]

    def plan(self, source_id, priority):
        o = next(o for o in self.SHORTAGES[0]["options"] if o["sourceId"] == source_id)
        return {"priority": priority, "sources": [{
            "sourceType": o["sourceType"], "sourceId": source_id, "sourceName": o["sourceName"],
            "partId": PART_ID, "quantity": 3, "unitPrice": o["unitPrice"], "etaHours": o["etaHours"],
            "estimatedCost": o["unitPrice"] * 3}],
            "totals": {"shortfall": 0, "etaHours": o["etaHours"], "cost": o["unitPrice"] * 3}}

    def test_slow_plan_breaks_fastest_and_dear_plan_breaks_cheapest(self):
        self.assertEqual(guardrails.check_priority(self.plan("v1", "fastest"), self.SHORTAGES)[0]["check"],
                         "follows_manager_priority")
        self.assertEqual(guardrails.check_priority(self.plan("s1", "cheapest"), self.SHORTAGES)[0]["check"],
                         "follows_manager_priority")

    def test_matching_plans_and_balanced_pass(self):
        self.assertEqual(guardrails.check_priority(self.plan("s1", "fastest"), self.SHORTAGES), [])
        self.assertEqual(guardrails.check_priority(self.plan("v1", "cheapest"), self.SHORTAGES), [])
        self.assertEqual(guardrails.check_priority(self.plan("v1", "balanced"), self.SHORTAGES), [])


if __name__ == "__main__":
    unittest.main()
