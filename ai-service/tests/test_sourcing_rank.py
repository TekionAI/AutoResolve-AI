"""Unit tests for the sourcing ranking service.

The fixture matches backend/tests/sourcingScoring.test.js, so the FastAPI
service and the backend's JavaScript fallback must agree on every number.

Run from the ai-service folder:
    python -m unittest discover -s tests -t . -v
"""
import unittest

from fastapi import HTTPException

import main
from main import SourceOption, SourcingRequest, rank_sourcing_options

PART_UNIT_PRICE = 1000


def make_options():
    # score = delivery * 0.5 + cost * 0.2 + reliability * 0.3
    #   delivery = max(0, 100 - hours * 5)
    #   cost     = max(0, 100 - (price / partPrice) * 20)
    return [
        # delivery 90, cost 80, reliability 90 -> 88
        SourceOption(
            sourceType="Sister Dealership",
            sourceId="s1",
            sourceName="Pune East",
            location="Pune, Maharashtra",
            availableQuantity=4,
            unitPrice=1000,
            estimatedDeliveryHours=2,
            reliabilityScore=90,
        ),
        # delivery 0 (capped), cost 84, reliability 70 -> 37.8
        SourceOption(
            sourceType="Vendor",
            sourceId="v1",
            sourceName="Slow Parts Co",
            location="Mumbai, Maharashtra",
            availableQuantity=10,
            unitPrice=800,
            estimatedDeliveryHours=24,
            reliabilityScore=70,
        ),
        # delivery 70, cost 76, reliability 95 -> 78.7
        SourceOption(
            sourceType="Vendor",
            sourceId="v2",
            sourceName="Fast Parts Co",
            location="Pune, Maharashtra",
            availableQuantity=3,
            unitPrice=1200,
            estimatedDeliveryHours=6,
            reliabilityScore=95,
        ),
    ]


def rank(required_quantity):
    return rank_sourcing_options(
        SourcingRequest(
            partUnitPrice=PART_UNIT_PRICE,
            requiredQuantity=required_quantity,
            options=make_options(),
        )
    )


class RankingTests(unittest.TestCase):
    def test_scores_match_the_weights(self):
        result = rank(10)
        scores = {o["sourceName"]: o["score"] for o in result["options"]}

        self.assertEqual(
            scores,
            {"Pune East": 88, "Fast Parts Co": 78.7, "Slow Parts Co": 37.8},
        )

    def test_ranks_highest_score_first(self):
        result = rank(10)

        self.assertEqual(
            [o["sourceName"] for o in result["options"]],
            ["Pune East", "Fast Parts Co", "Slow Parts Co"],
        )
        self.assertEqual(result["totalOptions"], 3)

    def test_flags_options_that_cover_everything_alone(self):
        result = rank(10)
        flags = {
            o["sourceName"]: o["canFulfilEntireQuantity"]
            for o in result["options"]
        }

        self.assertEqual(
            flags,
            {"Pune East": False, "Fast Parts Co": False, "Slow Parts Co": True},
        )


class CombinedPlanTests(unittest.TestCase):
    def test_splits_quantity_across_sources_in_rank_order(self):
        plan = rank(10)["combinedPlan"]

        self.assertEqual(
            [(s["sourceName"], s["allocatedQuantity"]) for s in plan["sources"]],
            [("Pune East", 4), ("Fast Parts Co", 3), ("Slow Parts Co", 3)],
        )
        self.assertEqual(plan["totalAllocatedQuantity"], 10)
        self.assertEqual(plan["remainingQuantity"], 0)
        self.assertTrue(plan["isFulfilled"])
        self.assertEqual(plan["totalCost"], 10000)
        self.assertEqual(plan["estimatedDeliveryHours"], 24)
        self.assertEqual(plan["totalAvailableQuantity"], 17)

    def test_stops_once_quantity_is_covered(self):
        plan = rank(3)["combinedPlan"]

        self.assertEqual(
            [(s["sourceName"], s["allocatedQuantity"]) for s in plan["sources"]],
            [("Pune East", 3)],
        )
        self.assertEqual(plan["estimatedDeliveryHours"], 2)

    def test_reports_shortfall_when_stock_runs_out(self):
        plan = rank(20)["combinedPlan"]

        self.assertEqual(plan["totalAllocatedQuantity"], 17)
        self.assertEqual(plan["remainingQuantity"], 3)
        self.assertFalse(plan["isFulfilled"])


class ServiceKeyTests(unittest.TestCase):
    def setUp(self):
        self.original_key = main.SERVICE_KEY

    def tearDown(self):
        main.SERVICE_KEY = self.original_key

    def test_missing_key_is_rejected(self):
        main.SERVICE_KEY = "test-secret"

        with self.assertRaises(HTTPException) as caught:
            main.verify_service_key(None)

        self.assertEqual(caught.exception.status_code, 401)

    def test_wrong_key_is_rejected(self):
        main.SERVICE_KEY = "test-secret"

        with self.assertRaises(HTTPException) as caught:
            main.verify_service_key("wrong")

        self.assertEqual(caught.exception.status_code, 401)

    def test_correct_key_is_accepted(self):
        main.SERVICE_KEY = "test-secret"

        self.assertIsNone(main.verify_service_key("test-secret"))

    def test_no_key_configured_leaves_routes_open(self):
        main.SERVICE_KEY = ""

        self.assertIsNone(main.verify_service_key(None))


if __name__ == "__main__":
    unittest.main()
