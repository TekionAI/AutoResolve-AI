"""#152: pooled fill-rate history. A source is judged by this store's own
orders first, then the same source at other stores of the group, then the
part category's average, then the average of all sources.

Run from the ai-service folder:
    python -m unittest tests.test_pooled_history -v
"""
import unittest
from unittest import mock

from agent import graph, planner
from agent.graph import run_agent
from tests.agent_fakes import NOW, PART_ID, FakeTools, request, vendor

NEW_HERE = vendor("v9", "Spares Hub", qty=10, price=2000, eta=3, reliability=80)


def option(qty=10, key="Vendor:v9"):
    source_type, source_id = key.split(":")
    return {"sourceType": source_type, "sourceId": source_id, "availableQuantity": qty}


def entry(group_rate, group_orders, store_rate=None, store_orders=0):
    return {"rate": group_rate, "orders": group_orders,
            "store": {"rate": store_rate, "orders": store_orders}}


OTHER = {"Vendor:v1": entry(0.9, 20)}  # some other source, so an overall average exists


class LookupOrder(unittest.TestCase):
    def test_own_store_record_wins_when_it_has_enough_orders(self):
        rates = {**OTHER, "Vendor:v9": entry(0.6, 12, store_rate=1.0, store_orders=5)}
        [o] = planner.apply_fill_rates([option()], rates, "Brakes", {"Brakes": {"rate": 0.7, "orders": 30}})
        self.assertEqual(o["fillRateBasis"], "history")
        self.assertEqual(o["fillOrders"], 5)
        self.assertIn("this store's 5 orders", o["fillRateSource"])

    def test_new_to_this_store_uses_the_same_vendor_at_other_stores(self):
        rates = {**OTHER, "Vendor:v9": entry(0.6, 8)}
        [o] = planner.apply_fill_rates([option()], rates, "Brakes", {"Brakes": {"rate": 0.95, "orders": 30}})
        self.assertEqual(o["fillRateBasis"], "group")
        self.assertEqual(o["fillRate"], 0.6)
        self.assertEqual(o["availableQuantity"], 6)  # 10 x 0.6
        self.assertIn("other stores (8 orders)", o["fillRateSource"])

    def test_a_few_orders_here_are_blended_with_the_group_record(self):
        rates = {**OTHER, "Vendor:v9": entry(0.6, 9, store_rate=1.0, store_orders=1)}
        [o] = planner.apply_fill_rates([option()], rates)
        self.assertEqual(o["fillRateBasis"], "blended")
        self.assertEqual(o["fillPriorBasis"], "group")
        self.assertEqual(o["fillRate"], 0.7)  # (1.0 x 1 + 0.6 x 3) / 4

    def test_unknown_everywhere_falls_back_to_the_part_category(self):
        rates = {**OTHER}
        [o] = planner.apply_fill_rates([option()], rates, "Brakes", {"Brakes": {"rate": 0.7, "orders": 30}})
        self.assertEqual(o["fillRateBasis"], "category")
        self.assertEqual(o["fillRate"], 0.7)
        self.assertIn("Brakes parts average", o["fillRateSource"])

    def test_thin_category_falls_back_to_the_overall_average(self):
        [o] = planner.apply_fill_rates([option()], OTHER, "Brakes", {"Brakes": {"rate": 0.2, "orders": 2}})
        self.assertEqual(o["fillRateBasis"], "prior")
        self.assertEqual(o["fillRate"], 0.9)

    def test_group_record_needs_enough_orders(self):
        rates = {**OTHER, "Vendor:v9": entry(0.3, 2)}
        [o] = planner.apply_fill_rates([option()], rates, "Brakes", {"Brakes": {"rate": 0.8, "orders": 30}})
        self.assertEqual(o["fillRateBasis"], "category")

    def test_older_tools_without_store_records_behave_as_before(self):
        [o] = planner.apply_fill_rates([option(5, "Vendor:v2")], {"Vendor:v2": {"rate": 0.6, "orders": 5}})
        self.assertEqual(o["fillRateBasis"], "history")
        self.assertEqual(o["availableQuantity"], 3)


class AgentWithPooledHistory(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(graph, "llm_provider", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_vendor_new_here_but_poor_elsewhere_is_counted_low_and_warned(self):
        tools = FakeTools(
            vendors={PART_ID: [{**NEW_HERE, "availableQuantity": 4}]},
            fill_rates={**OTHER, "Vendor:v9": entry(0.5, 10)},
        )
        result = run_agent(request(), tools, now=NOW)
        plan = result["plan"]

        self.assertEqual(plan["totals"]["fulfilledQuantity"], 2)  # 4 x 0.5
        self.assertEqual(plan["sources"][0]["fillRateBasis"], "group")
        self.assertTrue(any("new to this store" in w for w in plan["warnings"]), plan["warnings"])
        self.assertIn("get_category_fill_rates", tools.calls)

    def test_trace_mentions_category_averages(self):
        tools = FakeTools(
            vendors={PART_ID: [NEW_HERE]},
            fill_rates=OTHER,
            category_rates={"Brakes": {"rate": 0.8, "orders": 12}},
        )
        result = run_agent(request(), tools, now=NOW)
        step = next(s for s in result["trace"] if s["tool"] == "check_fill_history")
        self.assertIn("category averages for 1 part type", step["summary"])
        self.assertEqual(result["plan"]["sources"][0]["fillRateBasis"], "category")


if __name__ == "__main__":
    unittest.main()
