"""#37: warranty-policy RAG (retrieval, cited answers, citation guardrail)
and the rule-based warranty check for a repair order."""
import unittest
from datetime import date
from unittest import mock

from agent import assistant, rag, warranty

DOCS, CHUNKS = rag.load_policies()
INDEX = rag.PolicyIndex(DOCS, CHUNKS)
TODAY = date(2026, 12, 4)


class Corpus(unittest.TestCase):
    def test_policies_load_as_numbered_clauses(self):
        self.assertEqual(sorted(DOCS), ["EXW", "GWP", "NVW", "PAW"])
        ids = [c.id for c in CHUNKS]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertIn("NVW-4.2", ids)
        self.assertTrue(all(c.text for c in CHUNKS))

    def test_every_clause_the_rules_cite_exists(self):
        referenced = {
            DOCS["NVW"]["coverage"]["clause"], DOCS["NVW"]["coveredClause"], DOCS["NVW"]["wearItemsClause"],
            DOCS["NVW"]["excludedClause"], DOCS["EXW"]["coverage"]["clause"], DOCS["GWP"]["window"]["clause"],
            DOCS["PAW"]["supersededClause"], DOCS["PAW"]["aftermarketClause"], DOCS["PAW"]["remanClause"],
            "NVW-1.2", "NVW-3.2", "NVW-3.3", "NVW-6.1", "GWP-1.2",
        }
        missing = [c for c in referenced if c not in INDEX.by_id]
        self.assertEqual(missing, [])

    def test_clause_references_inside_the_text_exist(self):
        for chunk in CHUNKS:
            for ref in rag.re.findall(r"\b([A-Z]{3}-\d\.\d)\b", chunk.text):
                self.assertIn(ref, INDEX.by_id, f"{chunk.id} mentions {ref}")


class Retrieval(unittest.TestCase):
    CASES = {
        "Are brake pads covered under warranty?": "NVW-4.2",
        "Does an aftermarket part void the warranty?": "PAW-2.3",
        "How long is the warranty?": "NVW-2.1",
        "Can we fit a superseded part number?": "PAW-2.2",
        "Is the battery covered?": "NVW-3.3",
        "Can we offer goodwill after the warranty ends?": "GWP-1.1",
        "How do we claim warranty?": "NVW-6.1",
        "Brake disc warped at 15000 km": "NVW-3.2",
        "Is a reman AC compressor covered?": "PAW-2.4",
        "Customer brought his own part": "PAW-2.5",
    }

    def test_the_right_clause_is_in_the_top_three(self):
        for question, expected in self.CASES.items():
            hits, mode = INDEX.search(question)
            self.assertEqual(mode, "keyword")
            self.assertIn(expected, [c.id for c, _ in hits[:3]], question)

    def test_off_topic_questions_find_nothing(self):
        hits, _ = INDEX.search("What is the capital of France?")
        self.assertEqual(hits, [])
        self.assertIn("couldn't find", rag.answer("What is the capital of France?", INDEX)["answer"])

    def test_hybrid_search_uses_embeddings_when_available(self):
        def fake_embed(texts):
            # one dimension per keyword: enough to tell clauses apart
            keys = ["battery", "goodwill", "aftermarket", "brake"]
            return [[float(k in t.lower()) for k in keys] + [0.01] for t in texts]

        index = rag.PolicyIndex(DOCS, CHUNKS, fake_embed)
        hits, mode = index.search("goodwill")
        self.assertEqual(mode, "hybrid")
        self.assertTrue(hits[0][0].id.startswith("GWP"))

    def test_embedding_failure_falls_back_to_keywords(self):
        index = rag.PolicyIndex(DOCS, CHUNKS, mock.Mock(side_effect=RuntimeError("quota")))
        hits, mode = index.search("battery")
        self.assertEqual(mode, "keyword")
        self.assertEqual(hits[0][0].id, "NVW-3.3")


class CitedAnswers(unittest.TestCase):
    Q = "Are brake pads covered under warranty?"

    def test_without_an_llm_the_clauses_are_quoted(self):
        result = rag.answer(self.Q, INDEX)
        self.assertEqual(result["mode"], "extractive")
        self.assertIn("[NVW-4.2]", result["answer"])
        self.assertIn("NVW-4.2", [c["id"] for c in result["citations"]])

    def test_llm_answer_with_real_citations_is_used(self):
        llm = lambda q, hits: "No: brake pads are wear items [NVW-4.2], unless they fail early."
        result = rag.answer(self.Q, INDEX, provider="gemini", llm=llm)
        self.assertEqual(result["mode"], "llm")
        self.assertEqual([c["id"] for c in result["citations"]], ["NVW-4.2"])

    def test_llm_citing_a_clause_it_was_not_given_is_rejected(self):
        llm = lambda q, hits: "Yes, pads are covered for 5 years [EXW-9.9]."
        result = rag.answer(self.Q, INDEX, provider="gemini", llm=llm)
        self.assertEqual(result["mode"], "extractive")
        self.assertIn("EXW-9.9", result["note"])
        self.assertNotIn("5 years", result["answer"])

    def test_llm_answer_without_citations_is_rejected(self):
        result = rag.answer(self.Q, INDEX, provider="gemini", llm=lambda q, hits: "Yes, always covered.")
        self.assertEqual(result["mode"], "extractive")
        self.assertIn("cited no policy clause", result["note"])

    def test_llm_failure_falls_back(self):
        result = rag.answer(self.Q, INDEX, provider="gemini", llm=mock.Mock(side_effect=TimeoutError()))
        self.assertEqual(result["mode"], "extractive")
        self.assertIn("unavailable", result["note"])


def ro(parts, km=30000, ops=None):
    return {"roNumber": "RO-TEST-1", "vehicle": {"make": "Mahindra", "model": "XUV700", "mileage": km},
            "parts": [{"name": n, "quantity": 1} for n in parts], "operations": ops or []}


def verdicts(result):
    return {i["name"]: i["verdict"] for i in result["items"]}


class WarrantyCheck(unittest.TestCase):
    def check(self, parts, km=30000, sale=date(2025, 6, 1), extended=False, ops=None):
        return warranty.check_repair_order(ro(parts, km, ops), sale_date=sale, extended=extended,
                                           today=TODAY, index=INDEX)

    def test_in_warranty_wear_items_are_not_covered_but_defects_are(self):
        result = self.check(["Front Brake Pad Set", "AC Compressor", "Oil Filter", "Battery 12V"])
        self.assertEqual(result["eligibility"]["status"], "standard")
        self.assertEqual(verdicts(result), {
            "Front Brake Pad Set": "wear_not_covered",
            "AC Compressor": "covered_if_defect",
            "Oil Filter": "wear_not_covered",
            "Battery 12V": "maker_warranty",
        })

    def test_brake_discs_are_covered_only_for_defects_in_the_first_20000_km(self):
        self.assertEqual(verdicts(self.check(["Brake Disc Rotor"], km=15000))["Brake Disc Rotor"], "disc_defect_only")
        self.assertEqual(verdicts(self.check(["Brake Disc Rotor"], km=45000))["Brake Disc Rotor"], "wear_not_covered")

    def test_clutch_disc_is_wear_not_a_brake_disc(self):
        self.assertEqual(verdicts(self.check(["Clutch Disc"], km=15000))["Clutch Disc"], "wear_not_covered")

    def test_wear_item_failing_in_the_first_5000_km_is_inspected(self):
        self.assertEqual(verdicts(self.check(["Front Brake Pad Set"], km=3000))["Front Brake Pad Set"],
                         "inspect_early_wear")

    def test_periods_standard_extended_goodwill_expired(self):
        self.assertEqual(self.check(["AC Compressor"], sale=date(2023, 12, 10))["eligibility"]["status"], "standard")
        old = date(2022, 1, 1)
        self.assertEqual(self.check(["AC Compressor"], sale=old)["eligibility"]["status"], "expired")
        self.assertEqual(self.check(["AC Compressor"], sale=old, extended=True)["eligibility"]["status"], "extended")
        recent = date(2023, 9, 1)  # 3.26 years: inside the 6-month goodwill window
        result = self.check(["AC Compressor"], sale=recent)
        self.assertEqual(result["eligibility"]["status"], "goodwill")
        self.assertEqual(verdicts(result)["AC Compressor"], "goodwill_possible")

    def test_distance_alone_can_end_the_warranty(self):
        result = self.check(["AC Compressor"], km=120000, sale=date(2025, 1, 1))
        self.assertEqual(result["eligibility"]["status"], "expired")
        self.assertEqual(verdicts(result)["AC Compressor"], "not_covered_expired")

    def test_no_sale_date_is_judged_on_distance_and_says_so(self):
        result = self.check(["AC Compressor"], sale=None)
        self.assertEqual(result["eligibility"]["status"], "standard")
        self.assertTrue(any("sale date" in n for n in result["eligibility"]["notes"]))

    def test_jobs_are_checked_when_there_are_no_parts(self):
        result = self.check([], ops=["Brake service"])
        self.assertEqual(result["items"][0]["kind"], "job")

    def test_every_citation_comes_with_its_clause_text(self):
        result = self.check(["Front Brake Pad Set", "Brake Disc Rotor", "AC Compressor", "Battery 12V"])
        cited = {result["eligibility"]["citation"]}
        for item in result["items"]:
            cited.update(item["citations"] + item["related"])
        self.assertTrue(cited <= set(result["clauses"]), cited - set(result["clauses"]))
        self.assertIn("demo", result["disclaimer"].lower())


class ChatRouting(unittest.TestCase):
    def test_policy_questions_go_to_the_rag(self):
        self.assertEqual(assistant.detect_intent("Are brake pads covered?")[0], "warranty")
        self.assertEqual(assistant.detect_intent("does aftermarket void the warranty")[0], "warranty")
        self.assertEqual(assistant.detect_intent("is RO-DEMO-1009 under warranty")[0], "ro_warranty")
        self.assertEqual(assistant.detect_intent("Do we have front brake pads?")[0], "part_stock")

    def test_policy_answers_carry_clause_records(self):
        with mock.patch.object(rag, "get_index", return_value=INDEX):
            result = assistant.ask("Are brake pads covered under warranty?", tools=None)
        self.assertEqual(result["source"], "policy")
        self.assertIn("NVW-4.2", [r["id"] for r in result["records"] if r["type"] == "policy"])

    def test_repair_order_warranty_uses_the_rule_check(self):
        class Tools:
            def warranty_check(self, ro_number):
                return warranty.check_repair_order(ro(["Front Brake Pad Set"]), sale_date=date(2025, 6, 1),
                                                   today=TODAY, index=INDEX)
        result = assistant.ask("Is RO-TEST-1 covered by warranty?", Tools(), provider="gemini")
        self.assertEqual(result["mode"], "rules")
        self.assertIn("Not covered: wear and tear [NVW-4.2]", result["answer"])
        self.assertEqual(result["records"][0], {"type": "repairOrder", "roNumber": "RO-TEST-1"})


if __name__ == "__main__":
    unittest.main()
