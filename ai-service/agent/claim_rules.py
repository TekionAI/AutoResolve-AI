"""#76: warranty claim rules per brand, model and repair type.

The claim checker (#78) needs exact numbers, never a guess from the LLM:
how long the warranty lasts, how many labour hours a repair may claim, what
evidence must be attached and how many days the dealership has to file.
Those live in agent/claim_rules_data/<brand>.yaml (demo data that follows the
demo warranty policy; a dealership swaps in its OEM's claim manual).

    get_claim_rules("Hyundai", "Creta", "Brake Service")
      -> brand defaults, then the repair type's rules, then the model's
         overrides for that repair type, with the policy clauses to cite.

Pure lookup: no database, no LLM."""

import copy
from functools import lru_cache
from pathlib import Path
from typing import Dict, List, Optional

import yaml

RULES_DIR = Path(__file__).parent / "claim_rules_data"
CLAIMABLE = {
    "yes": "Claimable if the part failed from a defect",
    "defect_only": "Claimable only if the failure is a defect, not wear",
    "maker_warranty": "Claim with the part maker, not the vehicle warranty",
    "no": "Not a warranty repair",
}


def _norm(value) -> str:
    return " ".join(str(value or "").lower().replace("-", " ").split())


@lru_cache(maxsize=1)
def load_rules(rules_dir: str = str(RULES_DIR)) -> Dict[str, dict]:
    """All brand files, keyed by lower-case brand name."""
    brands = {}
    for file in sorted(Path(rules_dir).glob("*.yaml")):
        data = yaml.safe_load(file.read_text(encoding="utf-8")) or {}
        if data.get("brand"):
            data["file"] = file.name
            brands[_norm(data["brand"])] = data
    return brands


def list_brands(rules_dir: str = str(RULES_DIR)) -> List[dict]:
    return [
        {
            "brand": b["brand"],
            "effective": str(b.get("effective") or ""),
            "models": sorted((b.get("models") or {}).keys()),
            "repairTypes": sorted((b.get("repairTypes") or {}).keys()),
        }
        for b in load_rules(rules_dir).values()
    ]


def _find(mapping: Optional[dict], name, use_aliases: bool = False):
    """Case-insensitive key lookup, also by a repair type's aliases."""
    wanted = _norm(name)
    if not wanted:
        return None, None
    for key, value in (mapping or {}).items():
        names = [key] + (list((value or {}).get("aliases") or []) if use_aliases else [])
        if wanted in (_norm(n) for n in names):
            return key, value or {}
    return None, None


def get_claim_rules(brand, model=None, repair_type=None,
                    rules_dir: str = str(RULES_DIR)) -> Optional[dict]:
    """Merged claim rules, or None when the brand has no rules file."""
    data = load_rules(rules_dir).get(_norm(brand))
    if data is None:
        return None

    defaults = copy.deepcopy(data.get("defaults") or {})
    model_key, model_rules = _find(data.get("models"), model)
    type_key, type_rules = _find(data.get("repairTypes"), repair_type, use_aliases=True)
    model_type_rules = {}
    if model_rules and type_key:
        _, model_type_rules = _find(model_rules.get("repairTypes"), type_key)
        model_type_rules = model_type_rules or {}

    merged_type = {**(type_rules or {}), **model_type_rules}
    claimable = merged_type.get("claimable")
    evidence = list(defaults.get("requiredEvidence") or []) + [
        e for e in (merged_type.get("extraEvidence") or [])
        if e not in (defaults.get("requiredEvidence") or [])
    ]
    clauses = list(dict.fromkeys(
        list(defaults.get("clauses") or []) + list(merged_type.get("clauses") or [])
    ))

    notes = []
    if model and not model_key:
        notes.append(f"No model rules for {model}: brand rules used.")
    if repair_type and not type_key:
        notes.append(f"No rules for repair type '{repair_type}': labour limit unknown, check by hand.")
    if merged_type.get("notes"):
        notes.append(str(merged_type["notes"]).strip())

    return {
        "brand": data["brand"],
        "model": model_key or model,
        "modelMatched": bool(model_key),
        "repairType": type_key or repair_type,
        "repairTypeMatched": bool(type_key),
        "coverage": defaults.get("coverage") or {},
        "filingDeadlineDays": defaults.get("filingDeadlineDays"),
        "keepReplacedPartDays": defaults.get("keepReplacedPartDays"),
        "decisionDays": defaults.get("decisionDays"),
        "requiredEvidence": evidence,
        "allowedLabourHours": merged_type.get("allowedLabourHours"),
        "claimable": claimable,
        "claimableLabel": CLAIMABLE.get(str(claimable)) if claimable is not None else None,
        "clauses": clauses,
        "notes": notes,
        "effective": str(data.get("effective") or ""),
        "source": data.get("file"),
    }
