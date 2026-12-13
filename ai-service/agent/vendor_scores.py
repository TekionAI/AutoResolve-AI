"""#137: vendor scorecards (made monthly by the backend, #136) as the agent
sees them. No database imports, so it can be tested on its own."""
from typing import Optional


def vendor_score_summary(card: Optional[dict]) -> Optional[dict]:
    """#137: the parts of a vendor scorecard the agent and the LLM see."""
    if not card or card.get("score") is None:
        return None
    return {
        "score": card.get("score"),
        "grade": card.get("grade"),
        "basis": card.get("basis"),
        "orders": card.get("orders") or 0,
        "onTimeRate": card.get("onTimeRate"),
        "fillRate": card.get("fillRate"),
        "avgDelayHours": card.get("avgDelayHours"),
        "month": card.get("month"),
    }
