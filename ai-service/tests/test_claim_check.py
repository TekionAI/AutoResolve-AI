"""#82 + #83 + #87: warranty claim check.

#82  every issue comes back with the policy clause it rests on (and its text).
#83  guardrails: the hard checks alone decide; the LLM only interprets policy
     text and must cite retrieved clauses; no rules or no source -> "can't
     confirm"; an issue citing an unknown clause is a violation.
#87  coverage answers cite the right section; an unknown model refuses.

Run from the ai-service folder:
    python -m unittest tests.test_claim_check -v
"""
import shutil
import tempfile
import unittest
from datetime import date
from pathlib import Path

from agent import claim_rules, rag
from agent.claim_check import check_claim

TODAY = date(2026, 12, 12)
ALL_EVIDENCE = ["odometer reading", "diagnosis notes", "photo of the failed part",
                "disc thickness measurement", "photo showing the crack or warp"]


def claim(**overrides):
    base = {
        "brand": "Hyundai", "model": "Creta", "repairType": "Brake Service",
        "repairDate": "2026-12-01", "filingDate": "2026-12-10",
        "saleDate": "2025-06-01", "odometerKm": 18000, "labourHours": 1.5,
        "evidence": list(ALL_EVIDENCE),
        "parts": [{"name": "Brake Disc Rotor", "genuine": True}],
        "description": "Front disc warped at 18,000 km; vibration when braking.",
    }
    base.update(overrides)
    return base


def check(c, **kwargs):
    return check_claim(c, today=TODAY, **kwargs)


def by_id(report, check_id):
    return [c for c in report["checks"] if c["id"] == check_id]


class NoLLM:
    """An LLM that must never be called."""
    def __call__(self, question, hits):
        raise AssertionError("the LLM was asked although the guardrail should have stopped it")


# ----------------------------------------------------------------- #82
class ReadinessReport(unittest.TestCase):
    def test_clean_claim_is_ready_with_only_the_defect_warning(self):
        r = check(claim())
        self.assertTrue(r["ready"], r["summary"])
        self.assertEqual({c["status"] for c in by_id(r, "labour") + by_id(r, "evidence") + by_id(r, "deadline")}, {"pass"})

    def test_every_issue_carries_an_existing_clause_and_its_text(self):
        r = check(claim(labourHours=3, evidence=["odometer reading"], repairDate="2026-10-01"))
        self.assertFalse(r["ready"])
        for issue in r["issues"]:
            self.assertTrue(issue["clauses"], issue)
            for cid in issue["clauses"]:
                self.assertIn(cid, r["clauses"])
                self.assertTrue(r["clauses"][cid]["text"])

    def test_labour_over_the_model_limit_fails(self):
        [labour] = by_id(check(claim(labourHours=2.0)), "labour")
        self.assertEqual(labour["status"], "fail")
        self.assertEqual((labour["claimed"], labour["allowed"]), (2.0, 1.6))

    def test_missing_evidence_is_listed_item_by_item(self):
        [ev] = by_id(check(claim(evidence=["Odometer reading", "failed part photo", "diagnosis notes"])), "evidence")
        self.assertEqual(ev["status"], "fail")
        self.assertEqual(ev["missing"], ["disc thickness measurement", "photo showing the crack or warp"])

    def test_late_filing_fails_against_the_30_day_limit(self):
        [d] = by_id(check(claim(repairDate="2026-10-01", filingDate="2026-11-15")), "deadline")
        self.assertEqual(d["status"], "fail")
        self.assertIn("45 days", d["message"])
        self.assertEqual(d["clauses"], ["NVW-6.1"])

    def test_wear_item_fails_with_the_wear_clause(self):
        r = check(claim(parts=[{"name": "Front Brake Pad Set"}], odometerKm=40000))
        [part] = by_id(r, "part")
        self.assertEqual(part["status"], "fail")
        self.assertIn("NVW-4.2", part["clauses"])

    def test_aftermarket_part_fails(self):
        r = check(claim(parts=[{"name": "Brake Disc Rotor", "genuine": False}]))
        [g] = by_id(r, "genuine")
        self.assertEqual((g["status"], g["clauses"]), ("fail", ["PAW-2.3"]))

    def test_out_of_warranty_fails(self):
        [p] = by_id(check(claim(saleDate="2021-01-01", odometerKm=140000)), "period")
        self.assertEqual(p["status"], "fail")

    def test_battery_goes_to_the_maker(self):
        r = check(claim(repairType="Battery Replacement", parts=[{"name": "Battery 12V 45Ah"}],
                        evidence=["odometer reading", "diagnosis notes", "photo of the failed part"]))
        [c] = by_id(r, "claimable")
        self.assertEqual((c["status"], c["clauses"]), ("fail", ["NVW-3.3"]))
        self.assertFalse(r["ready"])


# ----------------------------------------------------------------- #83
class Guardrails(unittest.TestCase):
    def test_llm_saying_covered_cannot_rescue_a_failed_claim(self):
        def eager_llm(question, hits):
            return "Yes, this is fully covered [NVW-3.2]."
        r = check(claim(labourHours=4), provider="fake", llm=eager_llm)
        self.assertEqual(r["coverageOpinion"]["mode"], "llm")
        self.assertFalse(r["ready"])
        self.assertIn("Advice only", r["coverageOpinion"]["note"])

    def test_llm_citing_a_clause_it_was_not_given_falls_back_to_policy_text(self):
        def inventive_llm(question, hits):
            return "Covered under the special brake promise [NVW-9.9]."
        op = check(claim(), provider="fake", llm=inventive_llm)["coverageOpinion"]
        self.assertEqual(op["mode"], "extractive")
        self.assertIn("NVW-9.9", op["note"])

    def test_llm_answer_without_any_citation_is_not_used(self):
        op = check(claim(), provider="fake", llm=lambda q, h: "Probably fine.")["coverageOpinion"]
        self.assertEqual(op["mode"], "extractive")

    def test_unknown_brand_cant_confirm_and_llm_is_not_asked(self):
        r = check(claim(brand="Tata", model="Nexon"), provider="fake", llm=NoLLM())
        self.assertEqual(r["coverageOpinion"]["status"], "cant_confirm")
        self.assertFalse(r["ready"])
        self.assertEqual(r["checks"][0]["id"], "rules")

    def test_unknown_repair_type_cant_confirm(self):
        r = check(claim(repairType="Sunroof Repair"), provider="fake", llm=NoLLM())
        self.assertEqual(r["coverageOpinion"]["status"], "cant_confirm")
        self.assertEqual(by_id(r, "repair_type")[0]["status"], "warn")

    def test_issue_citing_an_unknown_clause_is_a_violation(self):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        text = (claim_rules.RULES_DIR / "hyundai.yaml").read_text(encoding="utf-8")
        (tmp / "hyundai.yaml").write_text(text.replace("clauses: [NVW-3.2, NVW-4.2]", "clauses: [NVW-9.9]"), encoding="utf-8")
        r = check(claim(), rules_dir=str(tmp))
        self.assertFalse(r["guardrails"]["passed"])
        self.assertTrue(any("NVW-9.9" in v for v in r["guardrails"]["violations"]))
        self.assertFalse(r["ready"])


# ----------------------------------------------------------------- #87
class CoverageAnswers(unittest.TestCase):
    def cited(self, **overrides):
        op = check(claim(**overrides))["coverageOpinion"]
        self.assertEqual(op["status"], "advice")
        return {c["id"] for c in op["citations"]}

    def test_brake_disc_answer_cites_the_disc_clause(self):
        self.assertIn("NVW-3.2", self.cited())

    def test_clutch_answer_cites_the_wear_items_clause(self):
        ids = self.cited(repairType="Clutch Repair", parts=[{"name": "Clutch Kit"}],
                         description="clutch slipping, disc worn")
        self.assertTrue(ids & {"NVW-4.2", "NVW-3.1"}, ids)

    def test_ac_compressor_answer_cites_a_coverage_clause(self):
        ids = self.cited(repairType="AC Compressor Replacement", parts=[{"name": "AC Compressor"}],
                         description="compressor seized")
        self.assertTrue(ids & {"NVW-3.1", "PAW-2.4"}, ids)

    def test_unknown_model_refuses_to_confirm(self):
        r = check(claim(model="Ioniq 5"), provider="fake", llm=NoLLM())
        self.assertEqual(r["coverageOpinion"]["status"], "cant_confirm")
        self.assertIn("model", r["coverageOpinion"]["answer"])
        self.assertEqual(by_id(r, "labour")[0]["allowed"], 1.5)  # brand rules still checked

    def test_every_citation_comes_from_the_policies(self):
        known = {c.id for c in rag.get_index().chunks}
        r = check(claim())
        self.assertTrue(set(r["clauses"]) <= known)


if __name__ == "__main__":
    unittest.main()
