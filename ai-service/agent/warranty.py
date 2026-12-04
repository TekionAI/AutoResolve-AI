"""#37: warranty check for one repair order.

The verdicts are rules read from the policies' front matter (periods, the
wear-and-tear list), so they are the same every time and a manager can
check them. Each verdict cites the clause it comes from, and related
clauses are found with the RAG search, so the advisor can read the text.
The LLM is not used here: a coverage verdict must not be a guess."""

from datetime import date, datetime
from typing import List, Optional

from .rag import PolicyIndex, get_index, tokenize

LABELS = {
    "covered_if_defect": "Covered if it's a defect",
    "wear_not_covered": "Not covered: wear and tear",
    "inspect_early_wear": "Inspect: early failure may be a defect",
    "disc_defect_only": "Covered only for a crack or warp",
    "maker_warranty": "Maker's own warranty",
    "goodwill_possible": "Goodwill possible",
    "not_covered_expired": "Not covered: warranty ended",
}
EARLY_WEAR_KM = 5000   # NVW-4.2
DISC_DEFECT_KM = 20000  # NVW-3.2


def _to_date(value) -> Optional[date]:
    if not value:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).date()
    except ValueError:
        return None


def _years_between(start: date, end: date) -> float:
    return round((end - start).days / 365.25, 2)


def eligibility(docs: dict, sale_date: Optional[date], km: Optional[float],
                extended: bool, today: date) -> dict:
    """Which warranty the vehicle is in, by age and distance."""
    nvw = docs.get("NVW", {}).get("coverage", {})
    exw = docs.get("EXW", {}).get("coverage", {})
    gwp = docs.get("GWP", {}).get("window", {})
    std_years, std_km = float(nvw.get("years", 3)), float(nvw.get("km", 100000))
    age = _years_between(sale_date, today) if sale_date else None
    km = float(km) if km is not None else None

    def within(years, limit_km):
        return (age is None or age <= years) and (km is None or km <= limit_km)

    if within(std_years, std_km):
        status, clause = "standard", nvw.get("clause", "NVW-2.1")
        label = f"In the standard warranty ({int(std_years)} years / {int(std_km):,} km)"
    elif extended and within(float(exw.get("years", 5)), float(exw.get("km", 150000))):
        status, clause = "extended", exw.get("clause", "EXW-1.1")
        label = f"In the extended warranty ({int(exw.get('years', 5))} years / {int(exw.get('km', 150000)):,} km)"
    elif within(std_years + float(gwp.get("months", 6)) / 12, std_km + float(gwp.get("km", 10000))):
        status, clause = "goodwill", gwp.get("clause", "GWP-1.1")
        label = "Warranty ended recently: goodwill may be offered"
    else:
        status, clause = "expired", nvw.get("clause", "NVW-2.1")
        label = "Out of warranty"

    notes = []
    if age is None:
        notes.append("No sale date: judged on distance only. Enter the sale date to confirm.")
    if km is None or km == 0:
        notes.append("No odometer reading on this repair order: judged on age only.")
    return {
        "status": status,
        "label": label,
        "ageYears": age,
        "km": km,
        "extendedWarranty": bool(extended),
        "citation": clause,
        "notes": notes,
    }


def _matches(name_tokens: List[str], phrase: str) -> bool:
    words = tokenize(phrase)
    return bool(words) and all(w in name_tokens for w in words)


def classify(name: str, docs: dict, status: str, km: Optional[float]) -> dict:
    """Verdict for one part or job, with the clause it rests on."""
    tokens = tokenize(name)
    nvw = docs.get("NVW", {})
    wear = [w for w in nvw.get("wearItems", []) if w != "brake disc wear"]

    if "battery" in tokens or "tyre" in tokens or "tire" in tokens:
        return {"verdict": "maker_warranty", "citations": ["NVW-3.3"],
                "reason": "Guaranteed by the battery or tyre maker; the dealership helps with the claim."}

    if status == "expired":
        return {"verdict": "not_covered_expired", "citations": [nvw.get("coverage", {}).get("clause", "NVW-2.1")],
                "reason": "The vehicle is past its warranty period and the goodwill window."}

    is_disc = "disc" in tokens and "clutch" not in tokens
    is_wear = any(_matches(tokens, w) for w in wear)

    if is_disc:
        if km is not None and km <= DISC_DEFECT_KM and status in ("standard", "extended"):
            return {"verdict": "disc_defect_only", "citations": ["NVW-3.2"],
                    "reason": f"Covered for a crack or warp found within {DISC_DEFECT_KM:,} km; normal wear is not."}
        return {"verdict": "wear_not_covered", "citations": ["NVW-3.2", nvw.get("wearItemsClause", "NVW-4.2")],
                "reason": f"Past {DISC_DEFECT_KM:,} km brake discs are treated as wear."}

    if is_wear:
        if km is not None and 0 < km <= EARLY_WEAR_KM and status in ("standard", "extended"):
            return {"verdict": "inspect_early_wear", "citations": [nvw.get("wearItemsClause", "NVW-4.2")],
                    "reason": f"A wear item failing within {EARLY_WEAR_KM:,} km is inspected and may be a defect."}
        return {"verdict": "wear_not_covered", "citations": [nvw.get("wearItemsClause", "NVW-4.2")],
                "reason": "Wears out in normal use; customer pays unless it failed early from a defect."}

    if status == "goodwill":
        return {"verdict": "goodwill_possible", "citations": ["GWP-1.1", "GWP-1.2"],
                "reason": "Up to 50% (first 3 months) or 25% goodwill, with the service manager's approval."}

    return {"verdict": "covered_if_defect", "citations": [nvw.get("coveredClause", "NVW-3.1"), "NVW-1.2"],
            "reason": "Free repair or replacement if the failure is a defect in material or workmanship."}


def check_repair_order(ro: dict, *, sale_date=None, extended: bool = False,
                       today: Optional[date] = None, index: Optional[PolicyIndex] = None) -> dict:
    """ro: {roNumber, vehicle: {make, model, mileage}, parts: [{name, quantity}],
    operations: [names]}. Returns eligibility, one verdict per part (or per
    job if no parts), notes and the text of every clause cited."""
    index = index or get_index()
    today = today or date.today()
    vehicle = ro.get("vehicle") or {}
    km = vehicle.get("mileage")
    elig = eligibility(index.docs, _to_date(sale_date), km, extended, today)

    lines = [{"name": p["name"], "quantity": p.get("quantity"), "kind": "part"} for p in ro.get("parts") or []]
    if not lines:
        lines = [{"name": op, "quantity": None, "kind": "job"} for op in ro.get("operations") or []]

    items, cited = [], [elig["citation"]]
    for line in lines:
        verdict = classify(line["name"], index.docs, elig["status"], elig["km"])
        related, _ = index.search(f"{line['name']} warranty")
        related_ids = [c.id for c, score in related if score > 0 and c.id not in verdict["citations"]][:2]
        items.append({
            **line,
            **verdict,
            "label": LABELS[verdict["verdict"]],
            "related": related_ids,
        })
        cited.extend(verdict["citations"] + related_ids)

    notes = list(elig["notes"])
    if elig["status"] in ("standard", "extended"):
        notes.append("Use genuine, superseded or remanufactured genuine parts only: an aftermarket part "
                     "removes the warranty from the system it is fitted to [PAW-2.3].")
        notes.append("Claim within 30 days with photos and the odometer reading; keep replaced parts 90 days [NVW-6.1].")
        cited.extend(["PAW-2.3", "NVW-6.1"])

    clauses = {}
    for clause_id in dict.fromkeys(cited):
        c = index.clause(clause_id)
        if c:
            clauses[clause_id] = c.as_citation()

    return {
        "roNumber": ro.get("roNumber"),
        "vehicle": " ".join(filter(None, [vehicle.get("make"), vehicle.get("model")])),
        "eligibility": elig,
        "items": items,
        "notes": notes,
        "clauses": clauses,
        "disclaimer": "Demo policy text written for AutoResolve, not a manufacturer's actual terms.",
    }
