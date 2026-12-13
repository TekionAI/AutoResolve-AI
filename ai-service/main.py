
import importlib.util
import logging
import os
import secrets
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

# Read ai-service/.env when running locally. Variables already set (Render,
# Docker, CI, or $env: in PowerShell) win over the file.
try:
    from dotenv import load_dotenv

    load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))
except ImportError:
    pass

logger = logging.getLogger("uvicorn.error")

class UTF8JSONResponse(JSONResponse):
    # Declare the charset so clients like Windows PowerShell show ₹ correctly
    media_type = "application/json; charset=utf-8"


app = FastAPI(
    default_response_class=UTF8JSONResponse,
    title="AutoResolveAI Decision Engine",
    description="AI-powered parts sourcing and service scheduling",
    version="1.0.0"
)


# ---------------------------------------------------------------------------
# #14: shared-secret protection
# The backend sends the secret in the X-Service-Key header. Every route on
# the /api/v1 router requires it; the health check at "/" stays open so
# CI and Render can still check the service.
# ---------------------------------------------------------------------------
SERVICE_KEY = os.getenv("AI_SERVICE_KEY", "").strip()

if not SERVICE_KEY:
    logger.warning(
        "AI_SERVICE_KEY is not set: /api/v1 routes are OPEN. "
        "Set it in production."
    )


def verify_service_key(x_service_key: Optional[str] = Header(default=None)):
    if not SERVICE_KEY:
        return  # local development without a key

    if not x_service_key or not secrets.compare_digest(
        x_service_key, SERVICE_KEY
    ):
        raise HTTPException(
            status_code=401,
            detail="Missing or invalid service key"
        )


# Every route added to this router is protected, including future agent routes
api = APIRouter(
    prefix="/api/v1",
    dependencies=[Depends(verify_service_key)]
)


def agent_status() -> dict:
    """#39: whether the LangGraph agent can run here. No secrets, no DB call,
    so the open health check stays fast."""
    try:
        from agent.llm import llm_provider
        provider = llm_provider()
    except Exception:
        provider = None
    return {
        "installed": importlib.util.find_spec("pymongo") is not None,
        "langgraph": importlib.util.find_spec("langgraph") is not None,
        "database": bool(os.getenv("MONGODB_URI", "").strip()),
        # Without an LLM key the agent still plans, using the rules planner
        "llm": provider or "rule-based",
    }


@app.get("/")
def health_check():
    return {
        "success": True,
        "service": "AutoResolveAI Decision Engine",
        "status": "running",
        "agent": agent_status(),
    }


# #57: (delivery, price, reliability) weights per manager priority. Kept in
# step with agent/planner.py by tests/test_priority_co2.py.
PRIORITY_WEIGHTS = {
    "balanced": (0.5, 0.2, 0.3),
    "fastest": (0.7, 0.1, 0.2),
    "cheapest": (0.2, 0.6, 0.2),
}


class SourceOption(BaseModel):
    sourceType: str
    sourceId: str
    sourceName: str
    location: str
    availableQuantity: int = Field(ge=0)
    unitPrice: float = Field(ge=0)
    estimatedDeliveryHours: float = Field(ge=0)
    reliabilityScore: float = Field(ge=0, le=100)


class SourcingRequest(BaseModel):
    partUnitPrice: float = Field(gt=0)
    requiredQuantity: int = Field(gt=0)
    options: List[SourceOption]
    # #57: the manager's priority changes the weights
    priority: Literal["balanced", "fastest", "cheapest"] = "balanced"


@api.post("/sourcing/rank")
def rank_sourcing_options(request: SourcingRequest):
    try:
        ranked_options = []

        for option in request.options:
            delivery_score = max(
                0,
                100 - option.estimatedDeliveryHours * 5
            )

            cost_score = max(
                0,
                100 - (
                    option.unitPrice /
                    max(request.partUnitPrice, 1)
                ) * 20
            )

            # #57: same weights as the agent (agent/planner.py PRIORITY_WEIGHTS)
            w_delivery, w_price, w_reliability = PRIORITY_WEIGHTS[request.priority]
            final_score = (
                delivery_score * w_delivery
                + cost_score * w_price
                + option.reliabilityScore * w_reliability
            )

            result = option.model_dump()

            result["score"] = round(final_score, 2)

            result["canFulfilEntireQuantity"] = (
                option.availableQuantity >= request.requiredQuantity
            )

            ranked_options.append(result)

        ranked_options.sort(
            key=lambda item: item["score"],
            reverse=True
        )

        remaining_quantity = request.requiredQuantity
        combined_sources = []
        total_cost = 0
        total_allocated_quantity = 0

        for option in ranked_options:
            if remaining_quantity <= 0:
                break

            allocated_quantity = min(
                option["availableQuantity"],
                remaining_quantity
            )

            if allocated_quantity <= 0:
                continue

            estimated_cost = (
                allocated_quantity * option["unitPrice"]
            )

            combined_sources.append({
                **option,
                "allocatedQuantity": allocated_quantity,
                "estimatedCost": round(estimated_cost, 2)
            })

            total_cost += estimated_cost
            total_allocated_quantity += allocated_quantity
            remaining_quantity -= allocated_quantity

        estimated_delivery_hours = max(
            (
                source["estimatedDeliveryHours"]
                for source in combined_sources
            ),
            default=0
        )

        combined_plan = {
            "sources": combined_sources,
            "totalAllocatedQuantity": total_allocated_quantity,
            "totalAvailableQuantity": sum(
                option["availableQuantity"]
                for option in ranked_options
            ),
            "remainingQuantity": remaining_quantity,
            "totalCost": round(total_cost, 2),
            "estimatedDeliveryHours": estimated_delivery_hours,
            "isFulfilled": remaining_quantity == 0
        }

        return {
            "success": True,
            "requiredQuantity": request.requiredQuantity,
            "totalOptions": len(ranked_options),
            "options": ranked_options,
            "combinedPlan": combined_plan
        }

    except Exception:
        # #15: log the real error here; never send it to the caller
        logger.exception("Sourcing rank failed")
        raise HTTPException(
            status_code=500,
            detail="Internal error while ranking sourcing options"
        )


# ---------------------------------------------------------------------------
# #22: LangGraph agent. Read-only: proposes a plan, the backend applies it.
# ---------------------------------------------------------------------------
class ShortageOverride(BaseModel):
    """#24: the backend's own shortage count, which also subtracts parts
    already on order (IncomingStock) that the agent can't see."""
    partId: str
    shortfall: int = Field(ge=0)
    localAvailable: int = Field(default=0, ge=0)
    reservedForThisRO: int = Field(default=0, ge=0)
    onOrder: int = Field(default=0, ge=0)
    # #51: sister stores that declined a transfer for this part
    excludeSourceIds: List[str] = Field(default_factory=list)


class AgentRequest(BaseModel):
    # Database id or RO number (e.g. "RO-DEMO-1009")
    repairOrderId: str = Field(min_length=3, max_length=64)
    # #57: overrides the dealership's saved priority for this run
    priority: Optional[Literal["balanced", "fastest", "cheapest"]] = None
    dealershipId: Optional[str] = None
    trigger: Literal[
        "ro_created_short", "part_added_mid_job", "eta_slip", "transfer_declined", "manual"
    ] = "manual"
    shortages: Optional[List[ShortageOverride]] = None


@api.post("/agent/resolve")
def agent_resolve(request: AgentRequest):
    # Imported here so the sourcing endpoint keeps working even if the
    # agent's extra packages (pymongo, langgraph) are missing
    try:
        from agent.db import AgentNotConfigured, get_db
        from agent.graph import AgentInputError, run_agent
        from agent.tools import AgentTools
    except ImportError:
        logger.exception("Agent packages missing")
        raise HTTPException(status_code=503, detail="Agent is not installed on this service")

    try:
        return run_agent(request.model_dump(), AgentTools(get_db()))
    except AgentNotConfigured:
        raise HTTPException(status_code=503, detail="Agent is not configured (MONGODB_URI missing)")
    except AgentInputError as error:
        raise HTTPException(status_code=404, detail=str(error))
    except Exception:
        logger.exception("Agent run failed")
        raise HTTPException(status_code=500, detail="Agent failed to build a plan")


# ---------------------------------------------------------------------------
# #36: plan one store's day with OR-Tools (2 s limit) and a greedy fallback.
# Read-only: returns a proposed plan; nothing is booked.
# ---------------------------------------------------------------------------
class DayPlanRequest(BaseModel):
    dealershipId: str = Field(min_length=12, max_length=64)
    # YYYY-MM-DD in the dealership's time zone; defaults to today there
    day: Optional[str] = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    # Skip OR-Tools (e.g. to compare it with the fallback in a demo)
    forceGreedy: bool = False


@api.post("/schedule/optimize-day")
def optimize_day(request: DayPlanRequest):
    from datetime import date, datetime, timezone
    from zoneinfo import ZoneInfo

    try:
        from agent.day_solver import solve_day
        from agent.db import AgentNotConfigured, get_db
        from agent.tools import AgentTools
    except ImportError:
        logger.exception("Agent packages missing")
        raise HTTPException(status_code=503, detail="Agent is not installed on this service")

    try:
        now = datetime.now(timezone.utc)
        tools = AgentTools(get_db())
        dealership = tools.load_dealership(request.dealershipId)
        if not dealership:
            raise HTTPException(status_code=404, detail="Dealership not found")

        try:
            day = date.fromisoformat(request.day) if request.day else now.astimezone(ZoneInfo(dealership["timeZone"])).date()
        except ValueError:
            raise HTTPException(status_code=422, detail="day must be a real date (YYYY-MM-DD)")

        data = tools.load_day_plan_data(request.dealershipId, day, now)
        plan = solve_day(
            data["jobs"], data["technicians"], data["bays"], data["fixed"],
            dealership["timeZone"], dealership["weeklyOffs"], now,
            day=day, force_greedy=request.forceGreedy,
        )
        return {"success": True, **plan}
    except HTTPException:
        raise
    except AgentNotConfigured:
        raise HTTPException(status_code=503, detail="Agent is not configured (MONGODB_URI missing)")
    except Exception:
        logger.exception("Day planning failed")
        raise HTTPException(status_code=500, detail="Could not plan the day")


class LearningRequest(BaseModel):
    dealershipId: str = Field(min_length=12, max_length=64)


@api.post("/agent/learning")
def agent_learning(request: LearningRequest):
    """#46: what the agent has learned from past deliveries and manager
    decisions, per source. Read-only."""
    try:
        from agent.db import AgentNotConfigured, get_db
        from agent.tools import AgentTools
    except ImportError:
        logger.exception("Agent packages missing")
        raise HTTPException(status_code=503, detail="Agent is not installed on this service")

    try:
        return {"success": True, **AgentTools(get_db()).learning_summary(request.dealershipId)}
    except AgentNotConfigured:
        raise HTTPException(status_code=503, detail="Agent is not configured (MONGODB_URI missing)")
    except Exception:
        logger.exception("Agent learning summary failed")
        raise HTTPException(status_code=500, detail="Could not load what the agent has learned")


# ---------------------------------------------------------------------------
# #48: Ask AutoResolve chat. Read-only; scoped to the caller's dealership.
# ---------------------------------------------------------------------------
class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(max_length=2000)


class AskRequest(BaseModel):
    dealershipId: str = Field(min_length=12, max_length=64)
    question: str = Field(min_length=1, max_length=500)
    history: List[ChatTurn] = Field(default_factory=list, max_length=12)
    userName: Optional[str] = Field(default=None, max_length=80)
    userRole: Optional[str] = Field(default=None, max_length=40)


@api.post("/assistant/ask")
def assistant_ask(request: AskRequest):
    try:
        from agent.assistant import ask
        from agent.assistant_tools import AssistantTools
        from agent.db import AgentNotConfigured, get_db
        from agent.llm import llm_provider
    except ImportError:
        logger.exception("Assistant packages missing")
        raise HTTPException(status_code=503, detail="Ask AutoResolve is not installed on this service")

    try:
        tools = AssistantTools(get_db(), request.dealershipId)
        result = ask(
            request.question,
            tools,
            history=[turn.model_dump() for turn in request.history],
            user={"name": request.userName, "role": request.userRole},
            provider=llm_provider(),
        )
        return {"success": True, **result}
    except AgentNotConfigured:
        raise HTTPException(status_code=503, detail="Ask AutoResolve is not configured (MONGODB_URI missing)")
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid dealership")
    except Exception:
        logger.exception("Ask AutoResolve failed")
        raise HTTPException(status_code=500, detail="Ask AutoResolve could not answer that")


# ---------------------------------------------------------------------------
# #110: usage-based demand forecast. Read-only.
# ---------------------------------------------------------------------------
class ForecastRequest(BaseModel):
    dealershipId: str = Field(min_length=12, max_length=64)
    horizonDays: int = Field(default=7, ge=1, le=30)
    partIds: Optional[List[str]] = Field(default=None, max_length=500)


@api.post("/forecast/demand")
def forecast_demand_endpoint(request: ForecastRequest):
    """Expected units per part for the next horizonDays, from the last 90
    days of this dealership's repair orders (agent/forecast.py)."""
    from datetime import datetime, timezone
    from zoneinfo import ZoneInfo

    try:
        from agent.db import AgentNotConfigured, get_db, to_object_id
        from agent.forecast import HISTORY_DAYS, forecast_demand, load_usage
    except ImportError:
        logger.exception("Forecast packages missing")
        raise HTTPException(status_code=503, detail="Forecasting is not installed on this service")

    try:
        db = get_db()
        did = to_object_id(request.dealershipId)
        if did is None:
            raise HTTPException(status_code=400, detail="Invalid dealership")
        dealership = db.dealerships.find_one({"_id": did}, {"timeZone": 1}) or {}
        tz = ZoneInfo(dealership.get("timeZone") or "Asia/Kolkata")
        now = datetime.now(timezone.utc)
        today = now.astimezone(tz).date()
        usage = load_usage(db, did, now, tz, part_ids=request.partIds)
        forecasts = forecast_demand(usage, today, request.horizonDays)
        if request.partIds:  # parts asked for but never used: zero demand
            for part_id in request.partIds:
                forecasts.setdefault(part_id, forecast_demand({part_id: []}, today, request.horizonDays)[part_id])
        return {
            "success": True,
            "from": today.isoformat(),
            "horizonDays": request.horizonDays,
            "historyDays": HISTORY_DAYS,
            "forecasts": [{"partId": pid, **f} for pid, f in forecasts.items()],
        }
    except HTTPException:
        raise
    except AgentNotConfigured:
        raise HTTPException(status_code=503, detail="Forecasting is not configured (MONGODB_URI missing)")
    except Exception:
        logger.exception("Demand forecast failed")
        raise HTTPException(status_code=500, detail="Demand forecast failed")


# ---------------------------------------------------------------------------
# #37: warranty-policy RAG and warranty check. Read-only.
# ---------------------------------------------------------------------------
class WarrantyAskRequest(BaseModel):
    question: str = Field(min_length=2, max_length=500)


class WarrantyCheckRequest(BaseModel):
    dealershipId: str = Field(min_length=12, max_length=64)
    repairOrderId: str = Field(min_length=3, max_length=64)
    saleDate: Optional[str] = Field(default=None, max_length=40)
    extendedWarranty: Optional[bool] = None


@api.post("/warranty/ask")
def warranty_ask(request: WarrantyAskRequest):
    from agent import rag
    from agent.llm import llm_provider

    try:
        return {"success": True, **rag.answer(request.question, provider=llm_provider())}
    except Exception:
        logger.exception("Warranty answer failed")
        raise HTTPException(status_code=500, detail="Could not search the warranty policies")


@api.get("/warranty/policies")
def warranty_policies():
    from agent import rag

    index = rag.get_index()
    return {
        "success": True,
        "policies": [
            {
                "id": doc_id,
                "title": doc["title"],
                "effective": str(doc.get("effective") or ""),
                "clauses": [
                    {"id": c.id, "title": c.title, "text": c.text}
                    for c in index.chunks if c.doc_id == doc_id
                ],
            }
            for doc_id, doc in index.docs.items()
        ],
    }


# #76: warranty claim rules per brand, model and repair type (demo data that
# follows the demo policy). The claim checker (#78) reads these numbers.
@api.get("/warranty/claim-rules")
def warranty_claim_rules(brand: Optional[str] = None, model: Optional[str] = None,
                         repairType: Optional[str] = None):
    from agent import claim_rules

    if not brand:
        return {"success": True, "brands": claim_rules.list_brands()}
    rules = claim_rules.get_claim_rules(brand[:60], (model or "")[:60] or None,
                                        (repairType or "")[:80] or None)
    if rules is None:
        raise HTTPException(status_code=404, detail=f"No claim rules for {brand[:60]}")
    return {"success": True, "rules": rules}


# #82 + #83: check a warranty claim before it is filed. Hard checks from the
# claim rules decide; the RAG (and LLM, if set) only adds cited advice.
class ClaimPart(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    partNumber: Optional[str] = Field(default=None, max_length=60)
    genuine: Optional[bool] = None


class ClaimCheckRequest(BaseModel):
    brand: str = Field(min_length=1, max_length=60)
    model: Optional[str] = Field(default=None, max_length=60)
    repairType: str = Field(min_length=1, max_length=80)
    repairDate: Optional[str] = Field(default=None, max_length=40)
    filingDate: Optional[str] = Field(default=None, max_length=40)
    saleDate: Optional[str] = Field(default=None, max_length=40)
    odometerKm: Optional[float] = Field(default=None, ge=0, le=2_000_000)
    extendedWarranty: bool = False
    labourHours: Optional[float] = Field(default=None, ge=0, le=100)
    evidence: List[str] = Field(default_factory=list, max_length=30)
    parts: List[ClaimPart] = Field(default_factory=list, max_length=20)
    description: Optional[str] = Field(default=None, max_length=1000)


@api.post("/warranty/check-claim")
def warranty_check_claim(request: ClaimCheckRequest):
    from agent.claim_check import check_claim
    from agent.llm import llm_provider

    try:
        claim = request.model_dump() if hasattr(request, "model_dump") else request.dict()
        claim["evidence"] = [str(e)[:120] for e in claim["evidence"]]
        return {"success": True, **check_claim(claim, provider=llm_provider())}
    except Exception:
        logger.exception("Claim check failed")
        raise HTTPException(status_code=500, detail="Could not check the claim")


@api.post("/warranty/check")
def warranty_check(request: WarrantyCheckRequest):
    try:
        from agent.db import AgentNotConfigured, get_db, to_object_id
        from agent.warranty import check_repair_order
    except ImportError:
        logger.exception("Warranty packages missing")
        raise HTTPException(status_code=503, detail="Warranty check is not installed on this service")

    try:
        db = get_db()
        did = to_object_id(request.dealershipId)
        rid = to_object_id(request.repairOrderId)
        query = {"_id": rid} if rid else {"roNumber": request.repairOrderId}
        ro = db.repairorders.find_one({**query, "dealership": did})
        if not ro:
            raise HTTPException(status_code=404, detail="Repair order not found")

        part_ids = [p.get("part") for p in ro.get("requiredParts", [])]
        names = {p["_id"]: p.get("name") for p in db.parts.find({"_id": {"$in": part_ids}}, {"name": 1})}
        vehicle = ro.get("vehicle") or {}
        result = check_repair_order(
            {
                "roNumber": ro.get("roNumber"),
                "vehicle": vehicle,
                "parts": [
                    {"name": names.get(p.get("part")) or "Part", "quantity": p.get("requiredQuantity")}
                    for p in ro.get("requiredParts", [])
                ],
                "operations": [op.get("name") for op in ro.get("operations", []) if op.get("name")],
            },
            sale_date=request.saleDate or vehicle.get("saleDate"),
            extended=request.extendedWarranty
            if request.extendedWarranty is not None
            else bool(vehicle.get("extendedWarranty")),
        )
        return {"success": True, **result}
    except HTTPException:
        raise
    except AgentNotConfigured:
        raise HTTPException(status_code=503, detail="Warranty check is not configured (MONGODB_URI missing)")
    except Exception:
        logger.exception("Warranty check failed")
        raise HTTPException(status_code=500, detail="Could not check the warranty")


# Register protected routes (keep this after all @api routes)
app.include_router(api)
