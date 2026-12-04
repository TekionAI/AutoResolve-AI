"""The agent's tools. Every tool only READS MongoDB and returns plain dicts
(ids as strings), so the planner never touches the database directly.

Collection names are Mongoose's defaults for the backend models
(Inventory -> inventories, VendorInventory -> vendorinventories, ...).
"""

import math
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

from .db import to_object_id
from .emissions import road_km
from .history import effects as history_effects
from .history import summarize as summarize_history

SISTER_RELIABILITY = 90  # same figure the backend's sourcing service uses
# #27: a source needs this many finished deliveries before its fill rate counts
MIN_FILL_HISTORY = 3
ACTIVE_BOOKING_STATUSES = ["Scheduled", "In Progress", "Delayed"]
# #46: how far back the agent learns from
HISTORY_DAYS = 90


def _sid(value) -> Optional[str]:
    return str(value) if value is not None else None


def _haversine_km(a: dict, b: dict) -> Optional[float]:
    try:
        lat1, lng1 = math.radians(a["lat"]), math.radians(a["lng"])
        lat2, lng2 = math.radians(b["lat"]), math.radians(b["lng"])
    except (KeyError, TypeError):
        return None
    d = (
        math.sin((lat2 - lat1) / 2) ** 2
        + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    )
    return 6371 * 2 * math.asin(math.sqrt(d))


def sister_eta_hours(home: dict, sister: dict) -> float:
    """Transfer time between two dealerships: road distance if both have
    coordinates, otherwise a city/state estimate."""
    home_loc = home.get("location") or {}
    sister_loc = sister.get("location") or {}

    km = _haversine_km(home_loc.get("coordinates") or {}, sister_loc.get("coordinates") or {})
    if km is not None:
        # 1h to pick and load, then ~40 km/h average city/highway mix
        return round(1 + (km * 1.3) / 40, 1)

    if (home_loc.get("city") or "").lower() == (sister_loc.get("city") or "").lower():
        return 2.0
    if (home_loc.get("state") or "").lower() == (sister_loc.get("state") or "").lower():
        return 5.0
    return 12.0


class AgentTools:
    def __init__(self, db):
        self.db = db

    # ---------------------------------------------------------------- context
    def load_repair_order(self, repair_order_id: str) -> Optional[dict]:
        """Accepts the database id or the RO number (e.g. RO-DEMO-1009)."""
        oid = to_object_id(repair_order_id)
        query = {"_id": oid} if oid else {"roNumber": str(repair_order_id).strip()}
        ro = self.db.repairorders.find_one(query)
        if not ro:
            return None

        part_ids = [item["part"] for item in ro.get("requiredParts", [])]
        parts = {p["_id"]: p for p in self.db.parts.find({"_id": {"$in": part_ids}})}

        required_parts = []
        for item in ro.get("requiredParts", []):
            part = parts.get(item["part"], {})
            required_parts.append({
                "partId": _sid(item["part"]),
                "partNumber": part.get("partNumber"),
                "name": part.get("name", "Unknown part"),
                "unitPrice": float(part.get("unitPrice", 0) or 0),
                "requiredQuantity": int(item.get("requiredQuantity", 0)),
            })

        customer = ro.get("customer") or {}
        vehicle = ro.get("vehicle") or {}
        return {
            "id": _sid(ro["_id"]),
            "roNumber": ro.get("roNumber"),
            "dealershipId": _sid(ro.get("dealership")),
            "status": ro.get("status"),
            "priority": ro.get("priority", "Medium"),
            "isBlocked": bool(ro.get("isBlocked")),
            "customer": {"name": customer.get("name"), "phone": customer.get("phone")},
            "vehicle": {
                "make": vehicle.get("make"),
                "model": vehicle.get("model"),
                "registrationNumber": vehicle.get("registrationNumber"),
            },
            "operations": [
                {"name": op.get("name"), "estimatedDuration": op.get("estimatedDuration", 0)}
                for op in ro.get("operations", [])
            ],
            "requiredParts": required_parts,
            "assignedTechnicianId": _sid(ro.get("assignedTechnician")),
            "assignedBayId": _sid(ro.get("assignedBay")),
            "scheduledStart": ro.get("scheduledStart"),
        }

    def load_dealership(self, dealership_id: str) -> Optional[dict]:
        d = self.db.dealerships.find_one({"_id": to_object_id(dealership_id)})
        if not d:
            return None
        return {
            "id": _sid(d["_id"]),
            "name": d.get("name"),
            "location": d.get("location") or {},
            "timeZone": d.get("timeZone") or "Asia/Kolkata",
            "weeklyOffs": d.get("weeklyOffs") or [7],
            "labourRatePerHour": d.get("labourRatePerHour", 1500),
            # #57: what the manager wants plans optimised for
            "sourcingPriority": (d.get("sourcingPriority") or "Balanced").lower(),
        }

    # ----------------------------------------------------------------- stock
    def check_local_stock(self, dealership_id: str, part_id: str, repair_order_id: str) -> dict:
        inv = self.db.inventories.find_one({
            "dealership": to_object_id(dealership_id),
            "part": to_object_id(part_id),
        })
        if not inv:
            return {"available": 0, "reservedForThisRO": 0}

        available = max(0, int(inv.get("quantity", 0)) - int(inv.get("reservedQuantity", 0)))
        reserved_here = sum(
            int(r.get("quantity", 0))
            for r in inv.get("reservations", [])
            if _sid(r.get("repairOrder")) == repair_order_id
        )
        return {"available": available, "reservedForThisRO": reserved_here}

    def check_sister_stores(self, dealership: dict, part_id: str, unit_price: float) -> List[dict]:
        rows = self.db.inventories.find({
            "part": to_object_id(part_id),
            "dealership": {"$ne": to_object_id(dealership["id"])},
        })
        options = []
        for row in rows:
            available = max(0, int(row.get("quantity", 0)) - int(row.get("reservedQuantity", 0)))
            if available <= 0:
                continue
            sister = self.db.dealerships.find_one({"_id": row["dealership"], "isActive": {"$ne": False}})
            if not sister:
                continue
            loc = sister.get("location") or {}
            options.append({
                "sourceType": "Sister Dealership",
                "sourceId": _sid(sister["_id"]),
                "sourceName": sister.get("name"),
                "location": f"{loc.get('city', '')}, {loc.get('state', '')}".strip(", "),
                "availableQuantity": available,
                "unitPrice": unit_price,
                "etaHours": sister_eta_hours(dealership, sister),
                "reliabilityScore": SISTER_RELIABILITY,
                # #59: one-way road distance, for the CO2 estimate
                "distanceKm": road_km(dealership.get("location"), loc)[0],
            })
        return options

    def check_vendors(self, part_id: str, dealership: Optional[dict] = None) -> List[dict]:
        rows = self.db.vendorinventories.find({
            "part": to_object_id(part_id),
            "isAvailable": True,
            "availableQuantity": {"$gt": 0},
        })
        options = []
        for row in rows:
            vendor = self.db.vendors.find_one({"_id": row["vendor"], "isActive": {"$ne": False}})
            if not vendor:
                continue
            addr = vendor.get("address") or {}
            options.append({
                "sourceType": "Vendor",
                "sourceId": _sid(vendor["_id"]),
                "sourceName": vendor.get("name"),
                "location": f"{addr.get('city', '')}, {addr.get('state', '')}".strip(", "),
                "availableQuantity": int(row.get("availableQuantity", 0)),
                "unitPrice": float(row.get("unitPrice", 0) or 0),
                "etaHours": float(row.get("estimatedDeliveryHours", vendor.get("averageDeliveryTime", 24)) or 0),
                "reliabilityScore": float(vendor.get("reliabilityScore", 80) or 80),
                # #59: vendors have an address but rarely coordinates
                "distanceKm": road_km((dealership or {}).get("location"), addr)[0] if dealership else None,
            })
        return options

    def find_alternate_parts(self, part_id: str, dealership_id: str) -> List[dict]:
        """Superseded / aftermarket equivalents. Reads the PartCrossReference
        collection from task #23; returns [] until that collection exists.
        Expected fields: part, alternatePart, relation, warrantySafe."""
        if "partcrossreferences" not in self.db.list_collection_names():
            return []

        alternates = []
        for ref in self.db.partcrossreferences.find({
            "part": to_object_id(part_id),
            "isActive": {"$ne": False},
        }):
            alt = self.db.parts.find_one({"_id": ref.get("alternatePart"), "isActive": {"$ne": False}})
            if not alt:
                continue
            inv = self.db.inventories.find_one({
                "dealership": to_object_id(dealership_id),
                "part": alt["_id"],
            }) or {}
            alternates.append({
                "partId": _sid(alt["_id"]),
                "partNumber": alt.get("partNumber"),
                "name": alt.get("name"),
                "unitPrice": float(alt.get("unitPrice", 0) or 0),
                "relation": ref.get("relation", "Equivalent"),
                "warrantySafe": bool(ref.get("warrantySafe", False)),
                "localAvailable": max(0, int(inv.get("quantity", 0)) - int(inv.get("reservedQuantity", 0))),
            })
        return alternates

    # ---------------------------------------------------------- fill history
    def get_fill_rates(self) -> Dict[str, dict]:
        """#27: share of ordered units each source actually delivered in good
        condition, from finished IncomingStock orders. Keyed like options:
        "Vendor:<id>" / "Sister Dealership:<id>"."""
        pipeline = [
            {"$match": {"status": {"$in": ["Received", "Partially Received"]}}},
            {"$group": {
                "_id": {
                    "type": "$sourceType",
                    "dealership": "$sourceDealership",
                    "vendor": "$vendor",
                },
                "ordered": {"$sum": "$orderedQuantity"},
                "received": {"$sum": "$receivedQuantity"},
                "damaged": {"$sum": "$damagedQuantity"},
                "orders": {"$sum": 1},
            }},
        ]
        rates = {}
        for row in self.db.incomingstocks.aggregate(pipeline):
            key_id = row["_id"].get("vendor") if row["_id"].get("type") == "Vendor" else row["_id"].get("dealership")
            if not key_id or not row["ordered"]:
                continue
            good = max(0, row["received"] - row["damaged"])
            rates[f"{row['_id']['type']}:{key_id}"] = {
                "rate": round(min(1.0, good / row["ordered"]), 2),
                "orders": int(row["orders"]),
            }
        return rates

    # ------------------------------------------------- #46 learning history
    def get_source_history(self, dealership_id: str, repair_order_id: Optional[str] = None,
                           days: int = HISTORY_DAYS) -> dict:
        """What past deliveries and manager decisions say about each source
        (see agent/history.py). Deliveries: finished IncomingStock into this
        store. Decisions: reviewed recommendations for its repair orders."""
        did = to_object_id(dealership_id)
        since = datetime.now(timezone.utc) - timedelta(days=days)

        deliveries = self.db.incomingstocks.find({
            "dealership": did,
            "status": {"$in": ["Received", "Partially Received"]},
            "receipts.0": {"$exists": True},
            "updatedAt": {"$gte": since},
        }, {"sourceType": 1, "vendor": 1, "sourceDealership": 1, "expectedAt": 1,
            "etaChanges": 1, "receipts.receivedAt": 1})

        ro_ids = [r["_id"] for r in self.db.repairorders.find({"dealership": did}, {"_id": 1})]
        decisions = self.db.recommendations.find({
            "repairOrder": {"$in": ro_ids},
            "status": {"$in": ["Approved", "Applied", "Rejected"]},
            "updatedAt": {"$gte": since},
        }, {"repairOrder": 1, "status": 1, "review": 1, "proposedSources": 1})

        return summarize_history(deliveries, decisions, repair_order_id)

    def learning_summary(self, dealership_id: str) -> dict:
        """#46: what the agent has learned, per source, for the Decision Centre."""
        summary = self.get_source_history(dealership_id)
        rows = []
        for key, entry in summary["sources"].items():
            source_type, _, source_id = key.partition(":")
            collection = self.db.vendors if source_type == "Vendor" else self.db.dealerships
            doc = collection.find_one({"_id": to_object_id(source_id)}, {"name": 1}) or {}
            reasons = entry.get("reasons") or {}
            rows.append({
                "key": key,
                "sourceType": source_type,
                "sourceName": doc.get("name") or "Unknown source",
                "deliveries": entry["deliveries"],
                "late": entry["late"],
                "avgLateHours": entry["avgLateHours"],
                "onTimeRate": entry["onTimeRate"],
                "accepted": entry["accepted"],
                "rejected": entry["rejected"],
                "topReason": max(reasons, key=reasons.get) if reasons else None,
                "effects": history_effects(entry),
            })
        rows.sort(key=lambda r: (-len(r["effects"]), -(r["deliveries"] + r["accepted"] + r["rejected"])))
        return {
            "deliveries": summary["deliveries"],
            "decisions": summary["decisions"],
            "days": HISTORY_DAYS,
            "sources": rows,
        }

    # ------------------------------------------------------------- schedule
    def load_schedule_data(self, dealership_id: str, from_utc: datetime) -> dict:
        did = to_object_id(dealership_id)
        technicians = [
            {
                "id": _sid(t["_id"]),
                "name": t.get("name"),
                "skills": t.get("skills") or [],
                "shiftStart": t.get("shiftStart") or "09:00",
                "shiftEnd": t.get("shiftEnd") or "18:00",
            }
            for t in self.db.technicians.find({
                "dealership": did,
                "isActive": {"$ne": False},
                "availabilityStatus": {"$ne": "On Leave"},
            })
        ]
        bays = [
            {
                "id": _sid(b["_id"]),
                "bayNumber": b.get("bayNumber"),
                "supportedServices": b.get("supportedServices") or [],
            }
            for b in self.db.servicebays.find({
                "dealership": did,
                "isActive": {"$ne": False},
                "status": {"$ne": "Maintenance"},
            })
        ]
        bookings = [
            {
                "repairOrderId": _sid(s.get("repairOrder")),
                "technicianId": _sid(s.get("technician")),
                "serviceBayId": _sid(s.get("serviceBay")),
                "start": s.get("scheduledStart"),
                "end": s.get("scheduledEnd"),
            }
            for s in self.db.schedules.find({
                "dealership": did,
                "status": {"$in": ACTIVE_BOOKING_STATUSES},
                "scheduledEnd": {"$gt": from_utc},
            })
        ]
        return {"technicians": technicians, "bays": bays, "bookings": bookings}

    def find_ready_repair_orders(self, dealership_id: str, exclude_id: str) -> List[dict]:
        rows = self.db.repairorders.find({
            "dealership": to_object_id(dealership_id),
            "status": "Ready for Service",
            "isBlocked": {"$ne": True},
            "_id": {"$ne": to_object_id(exclude_id)},
        }).limit(20)
        return [
            {
                "id": _sid(r["_id"]),
                "roNumber": r.get("roNumber"),
                "priority": r.get("priority", "Medium"),
                "createdAt": r.get("createdAt"),
                "customerName": (r.get("customer") or {}).get("name"),
            }
            for r in rows
        ]
