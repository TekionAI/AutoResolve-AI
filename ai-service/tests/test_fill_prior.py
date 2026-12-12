"""#151: phantom-stock cold start. A source with no delivery record starts
from the average fill rate of known sources, and its own deliveries take
over gradually instead of switching on at the 3rd order.

Run from the ai-service folder:
    python -m unittest tests.test_fill_prior -v
"""
import unittest
from unittest import mock

from agent import graph, planner
from agent.graph import run_agent
from tests.agent_fakes import NOW, PART_ID, FakeTools, request, vendor

KNOWN = vendor("v1", "Bosch Authorised Distributor Pune", qty=20, price=2400, eta=6, reliability=92)
NEW_VENDOR = vendor("v9", "Brand-new Spares", qty=5, price=2000, eta=3, reliability=80)


def option(key="Vendor:v9", qty=5):
    source_type, source_id = key.split(":")
    return {"sourceType": source_type, "sourceId": source_id, "availableQuantity": qty}


class Prior(unittest.TestCase):
    def test_no_delivery_data_anywhere_means_no_prior(self):
        self.assertIsNone(planner.fill_rate_prior({}))
        self.assertIsNone(planner.fill_rate_prior({"Vendor:v1": {"rate": 0.5, "orders": 2}}))

    def test_prior_is_weighted_by_orders(self):
        rates = {
            "Vendor:v1": {"rate": 1.0, "orders": 9},
            "Vendor:v2": {"rate": 0.6, "orders": 1},
        }
        self.assertEqual(planner.fill_rate_prior(rates), 0.96)

    def test_blend_moves_from_prior_to_own_record(self):
        prior = 0.9
        self.assertEqual(planner.blended_fill_rate(None, 0, prior), 0.9)
        self.assertEqual(planner.blended_fill_rate(0.5, 1, prior), 0.8)    # (0.5 + 2.7) / 4
        self.assertEqual(planner.blended_fill_rate(0.5, 3, prior), 0.7)    # (1.5 + 2.7) / 6
        self.assertEqual(planner.blended_fill_rate(0.5, 20, prior), 0.55)  # (10 + 2.7) / 23

    def test_no_cliff_at_the_third_order(self):
        prior = 0.9
        steps = [planner.blended_fill_rate(0.5, n, prior) for n in range(0, 6)]
        jumps = [round(a - b, 2) for a, b in zip(steps, steps[1:])]
        self.assertTrue(all(0 < j <= 0.1 for j in jumps), steps)


class ApplyFillRates(unittest.TestCase):
    RATES = {"Vendor:v1": {"rate": 0.9, "orders": 10}}

    def test_new_source_counts_expected_units_from_the_prior(self):
        [o] = planner.apply_fill_rates([option(qty=5)], self.RATES)
        self.assertEqual(o["fillRateBasis"], "prior")
        self.assertEqual(o["fillRate"], 0.9)
        self.assertEqual(o["listedQuantity"], 5)
        self.assertEqual(o["availableQuantity"], 4)  # 5 x 0.9, rounded down

    def test_a_single_listed_unit_is_not_wiped_out_by_a_guess(self):
        [o] = planner.apply_fill_rates([option(qty=1)], self.RATES)
        self.assertEqual(o["availableQuantity"], 1)

    def test_source_with_few_orders_is_blended(self):
        rates = {**self.RATES, "Vendor:v9": {"rate": 0.5, "orders": 1}}
        [o] = planner.apply_fill_rates([option(qty=10)], rates)
        self.assertEqual(o["fillRateBasis"], "blended")
        self.assertEqual(o["fillOrders"], 1)
        self.assertEqual(o["fillRateObserved"], 0.5)

    def test_source_with_its_own_record_uses_history(self):
        [o] = planner.apply_fill_rates([option("Vendor:v1", qty=10)], self.RATES)
        self.assertEqual(o["fillRateBasis"], "history")
        self.assertEqual(o["availableQuantity"], 9)

    def test_no_data_anywhere_keeps_listed_stock(self):
        [o] = planner.apply_fill_rates([option(qty=5)], {})
        self.assertIsNone(o["fillRateBasis"])
        self.assertIsNone(o["fillRate"])
        self.assertEqual(o["availableQuantity"], 5)


class AgentCase(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(graph, "llm_provider", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_three_listed_by_a_new_vendor_count_as_two(self):
        tools = FakeTools(
            vendors={PART_ID: [{**NEW_VENDOR, "availableQuantity": 3}]},
            fill_rates={"Vendor:v1": {"rate": 0.8, "orders": 10}},
        )
        plan = run_agent(request(), tools, now=NOW)["plan"]
        self.assertEqual(plan["totals"]["fulfilledQuantity"], 2)  # 3 x 0.8, rounded down
        self.assertEqual(plan["totals"]["shortfall"], 1)

    def test_new_vendor_is_counted_cautiously_and_not_called_a_bad_supplier(self):
        tools = FakeTools(
            vendors={PART_ID: [NEW_VENDOR]},
            fill_rates={"Vendor:v1": {"rate": 0.8, "orders": 10}},
        )
        result = run_agent(request(), tools, now=NOW)  # the job needs 3
        plan = result["plan"]

        # 5 listed x 0.8 (the average of known sources) = 4 expected, enough for 3
        self.assertEqual(plan["totals"]["fulfilledQuantity"], 3)
        self.assertEqual(plan["totals"]["shortfall"], 0)
        self.assertEqual(plan["sources"][0]["fillRateBasis"], "prior")
        # a prior is not a delivery record: no "delivered only x%" warning
        self.assertFalse(any("delivered only" in w for w in plan["warnings"]))


if __name__ == "__main__":
    unittest.main()
