import logging
import os
import secrets
from typing import List, Optional

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

logger = logging.getLogger("uvicorn.error")

app = FastAPI(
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


@app.get("/")
def health_check():
    return {
        "success": True,
        "service": "AutoResolveAI Decision Engine",
        "status": "running"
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

            final_score = (
                delivery_score * 0.5
                + cost_score * 0.2
                + option.reliabilityScore * 0.3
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


# Register protected routes (keep this after all @api routes)
app.include_router(api)