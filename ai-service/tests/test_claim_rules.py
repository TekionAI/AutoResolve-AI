"""#76: warranty claim rules, queryable by brand, model and repair type.

Run from the ai-service folder:
    python -m unittest tests.test_claim_rules -v
"""
import re
import unittest

from agent import claim_rules, rag


class ClaimRules(unittest.TestCase):
    def test_one_brand_is_loaded(self):
        brands = claim_rules.list_brands()
        self.assertEqual([b["brand"] for b in brands], ["Hyundai"])
        self.assertIn("Creta", brands[0]["models"])
        self.assertIn("Brake Service", brands[0]["repairTypes"])

    def test_brand_defaults_follow_the_warranty_policy(self):
        r = claim_rules.get_claim_rules("Hyundai")
        self.assertEqual(r["coverage"]["months"], 36)
        self.assertEqual(r["coverage"]["km"], 100000)
        self.assertEqual(r["filingDeadlineDays"], 30)
        self.assertEqual(r["keepReplacedPartDays"], 90)
        self.assertIn("odometer reading", r["requiredEvidence"])

    def test_model_override_wins_over_the_repair_type(self):
        self.assertEqual(claim_rules.get_claim_rules("Hyundai", "Creta", "Brake Service")["allowedLabourHours"], 1.6)
        self.assertEqual(claim_rules.get_claim_rules("Hyundai", "Verna", "Brake Service")["allowedLabourHours"], 1.4)

    def test_unknown_model_falls_back_to_brand_rules_and_says_so(self):
        r = claim_rules.get_claim_rules("Hyundai", "i20", "Brake Service")
        self.assertEqual(r["allowedLabourHours"], 1.5)
        self.assertFalse(r["modelMatched"])
        self.assertTrue(any("No model rules for i20" in n for n in r["notes"]))

    def test_lookup_ignores_case_and_accepts_aliases(self):
        r = claim_rules.get_claim_rules("HYUNDAI", "creta", "brake job")
        self.assertEqual(r["repairType"], "Brake Service")
        self.assertTrue(r["repairTypeMatched"])

    def test_repair_type_adds_its_own_evidence_and_clauses(self):
        r = claim_rules.get_claim_rules("Hyundai", "Creta", "Brake Service")
        self.assertIn("disc thickness measurement", r["requiredEvidence"])
        self.assertEqual(r["claimable"], "defect_only")
        self.assertIn("NVW-3.2", r["clauses"])

    def test_unknown_repair_type_has_no_labour_limit_and_says_so(self):
        r = claim_rules.get_claim_rules("Hyundai", "Creta", "Sunroof Repair")
        self.assertIsNone(r["allowedLabourHours"])
        self.assertFalse(r["repairTypeMatched"])
        self.assertTrue(any("labour limit unknown" in n for n in r["notes"]))

    def test_battery_goes_to_the_maker_and_oil_change_is_not_claimable(self):
        self.assertEqual(claim_rules.get_claim_rules("Hyundai", None, "Battery Replacement")["claimable"], "maker_warranty")
        self.assertEqual(claim_rules.get_claim_rules("Hyundai", None, "Oil Change")["claimable"], "no")

    def test_unknown_brand_returns_none(self):
        self.assertIsNone(claim_rules.get_claim_rules("Tata", "Nexon", "Clutch Repair"))

    def test_every_cited_clause_exists_in_the_policies(self):
        known = {c.id for c in rag.get_index().chunks}
        text = (claim_rules.RULES_DIR / "hyundai.yaml").read_text(encoding="utf-8")
        cited = set(re.findall(r"NVW-\d+\.\d+", text))
        self.assertTrue(cited)
        self.assertEqual(cited - known, set())


if __name__ == "__main__":
    unittest.main()
