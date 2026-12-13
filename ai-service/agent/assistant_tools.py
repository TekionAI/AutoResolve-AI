"""#48: read-only tools for Ask AutoResolve. Every query is scoped to one
dealership and only READS MongoDB. Results are plain dicts (ids as
strings, times as aware datetimes) so assistant.py can format them and an
LLM can read them as JSON."""

import re
from datetime import datetime, timedelta, timezone
from typing import List, Optional
from zoneinfo import ZoneInfo

from .db import to_object_id
from .tools import sister_eta_hours

OPEN_RO_STATUSES = ["Created", "Waiting for Parts", "Ready for Service", "In Progress"]
OPEN_DELIVERY_STATUSES = ["Ordered", "In Transit", "Partially Received"]
LIST_LIMIT = 10


def _sid(value) -> Optional[str]:
    return str(value) if value is not None else None


def _aware(value):
    if isinstance(value, datetime) and not value.tzinfo:
        return value.replace(tzinfo=timezone.utc)
    return value


def _first_name(name: Optional[str]) -> str:
    return (name or "Customer").split()[0]


class AssistantTools:
    def __init__(self, db, dealership_id: str, now: Optional[datetime] = None):
        self.db = db
        self.did = to_object_id(dealership_id)
        if self.did is None:
            raise ValueError("Invalid dealership id")
        self.now = now or datetime.now(timezone.utc)
        d = self.db.dealerships.find_one({"_id": self.did}) or {}
        self.dealership = {
            "name": d.get("name") or "your dealership",
            "timeZone": d.get("timeZone") or "Asia/Kolkata",
            "location": d.get("location") or {},
            "id": _sid(self.did),
        }
        self.tz = ZoneInfo(self.dealership["timeZone"])

    # ---------------------------------------------------------- helpers
    def _names(self, collection, ids, field="name") -> dict:
        ids = [i for i in set(ids) if i is not None]
        if not ids:
            return {}
        return {d["_id"]: d.get(field) for d in collection.find({"_id": {"$in": ids}}, {field: 1})}

    def _today_bounds(self):
        local = self.now.astimezone(self.tz)
        start = local.replace(hour=0, minute=0, second=0, microsecond=0)
        return start.astimezone(timezone.utc), (start + timedelta(days=1)).astimezone(timezone.utc)

    def _open_deliveries(self, query: dict) -> List[dict]:
        rows = list(self.db.incomingstocks.find(
            {"dealership": self.did, "status": {"$in": OPEN_DELIVERY_STATUSES}, **query}
        ).sort("expectedAt", 1).limit(50))
        parts = self._names(self.db.parts, [r.get("part") for r in rows])
        ros = self._names(self.db.repairorders, [r.get("repairOrder") for r in rows], "roNumber")
        out = []
        for r in rows:
            outstanding = max(0, int(r.get("orderedQuantity", 0)) - int(r.get("receivedQuantity", 0))
                              - int(r.get("damagedQuantity", 0)))
            eta = _aware(r.get("expectedAt"))
            out.append({
                "part": parts.get(r.get("part")) or "Part",
                "quantity": outstanding,
                "source": r.get("sourceName") or r.get("sourceType"),
                "sourceType": r.get("sourceType"),
                "roNumber": ros.get(r.get("repairOrder")),
                "status": r.get("status"),
                "expectedAt": eta,
                "hoursLate": round((self.now - eta).total_seconds() / 3600, 1) if eta and eta < self.now else 0,
                "etaChanges": len(r.get("etaChanges") or []),
            })
        return out

    # ------------------------------------------------------------ tools
    def overview(self) -> dict:
        counts = {status: 0 for status in OPEN_RO_STATUSES}
        for row in self.db.repairorders.aggregate([
            {"$match": {"dealership": self.did, "status": {"$in": OPEN_RO_STATUSES}}},
            {"$group": {"_id": "$status", "n": {"$sum": 1}}},
        ]):
            counts[row["_id"]] = row["n"]
        blocked = self.db.repairorders.count_documents(
            {"dealership": self.did, "isBlocked": True, "status": {"$in": OPEN_RO_STATUSES}}
        )
        late = self.db.incomingstocks.count_documents({
            "dealership": self.did, "status": {"$in": OPEN_DELIVERY_STATUSES}, "expectedAt": {"$lt": self.now},
        })
        start, end = self._today_bounds()
        arriving_today = self.db.incomingstocks.count_documents({
            "dealership": self.did, "status": {"$in": OPEN_DELIVERY_STATUSES},
            "expectedAt": {"$gte": max(start, self.now), "$lt": end},
        })
        ro_ids = [r["_id"] for r in self.db.repairorders.find({"dealership": self.did}, {"_id": 1})]
        pending = self.db.recommendations.count_documents({"repairOrder": {"$in": ro_ids}, "status": "Pending"})
        approved = self.db.recommendations.count_documents({"repairOrder": {"$in": ro_ids}, "status": "Approved"})
        bookings = self.db.schedules.count_documents({
            "dealership": self.did, "status": {"$in": ["Scheduled", "In Progress", "Delayed"]},
            "scheduledStart": {"$gte": start, "$lt": end},
        })
        return {
            "openByStatus": counts,
            "open": sum(counts.values()),
            "blocked": blocked,
            "lateDeliveries": late,
            "arrivingToday": arriving_today,
            "pendingApprovals": pending,
            "approvedNotApplied": approved,
            "bookingsToday": bookings,
        }

    def blocked_repair_orders(self) -> List[dict]:
        rows = list(self.db.repairorders.find({
            "dealership": self.did,
            "status": {"$in": OPEN_RO_STATUSES},
            "$or": [{"isBlocked": True}, {"status": "Waiting for Parts"}],
        }).sort([("priority", 1), ("createdAt", 1)]).limit(LIST_LIMIT * 2))
        priority = {"Urgent": 0, "High": 1, "Medium": 2, "Low": 3}
        rows.sort(key=lambda r: (priority.get(r.get("priority"), 2), r.get("createdAt") or self.now))
        out = []
        for r in rows[:LIST_LIMIT]:
            deliveries = self._open_deliveries({"repairOrder": r["_id"]})
            next_eta = max((d["expectedAt"] for d in deliveries if d["expectedAt"]), default=None)
            created = _aware(r.get("createdAt"))
            out.append({
                "roNumber": r.get("roNumber"),
                "status": r.get("status"),
                "priority": r.get("priority", "Medium"),
                "customer": _first_name((r.get("customer") or {}).get("name")),
                "vehicle": (r.get("vehicle") or {}).get("model"),
                "reason": r.get("blockedReason") or "Waiting for parts",
                "waitingHours": round((self.now - created).total_seconds() / 3600, 1) if created else None,
                "partsOnOrder": len(deliveries),
                "partsEta": next_eta,
            })
        return out

    def repair_order(self, ro_number: str) -> Optional[dict]:
        r = self.db.repairorders.find_one({
            "dealership": self.did,
            "roNumber": {"$regex": f"^{re.escape(ro_number.strip())}$", "$options": "i"},
        })
        if not r:
            return None
        part_ids = [p.get("part") for p in r.get("requiredParts", [])]
        parts = {p["_id"]: p for p in self.db.parts.find({"_id": {"$in": part_ids}}, {"name": 1, "partNumber": 1})}
        inventory = {
            i["part"]: i for i in self.db.inventories.find({"dealership": self.did, "part": {"$in": part_ids}})
        }
        required = []
        for item in r.get("requiredParts", []):
            inv = inventory.get(item.get("part")) or {}
            held = sum(int(x.get("quantity", 0)) for x in inv.get("reservations", [])
                       if x.get("repairOrder") == r["_id"])
            required.append({
                "name": (parts.get(item.get("part")) or {}).get("name") or "Part",
                "required": int(item.get("requiredQuantity", 0)),
                "heldForThisJob": held,
            })
        tech = self.db.technicians.find_one({"_id": r.get("assignedTechnician")}, {"name": 1}) if r.get("assignedTechnician") else None
        bay = self.db.servicebays.find_one({"_id": r.get("assignedBay")}, {"bayNumber": 1}) if r.get("assignedBay") else None
        pending = self.db.recommendations.count_documents({"repairOrder": r["_id"], "status": "Pending"})
        return {
            "roNumber": r.get("roNumber"),
            "status": r.get("status"),
            "priority": r.get("priority", "Medium"),
            "isBlocked": bool(r.get("isBlocked")),
            "blockedReason": r.get("blockedReason"),
            "customer": _first_name((r.get("customer") or {}).get("name")),
            "vehicle": " ".join(filter(None, [(r.get("vehicle") or {}).get("make"), (r.get("vehicle") or {}).get("model")])),
            "work": [op.get("name") for op in r.get("operations", []) if op.get("name")],
            "parts": required,
            "technician": (tech or {}).get("name"),
            "bay": (bay or {}).get("bayNumber"),
            "scheduledStart": _aware(r.get("scheduledStart")),
            "estimatedCompletion": _aware(r.get("estimatedCompletion")),
            "deliveries": self._open_deliveries({"repairOrder": r["_id"]}),
            "pendingPlans": pending,
        }

    def part_stock(self, query: str) -> List[dict]:
        words = [w for w in re.split(r"\s+", query.strip()) if w]
        if not words:
            return []
        # every word must appear in the name or the part number
        conditions = [
            {"$or": [
                {"name": {"$regex": re.escape(w), "$options": "i"}},
                {"partNumber": {"$regex": re.escape(w), "$options": "i"}},
            ]}
            for w in words[:6]
        ]
        parts = list(self.db.parts.find({"$and": conditions, "isActive": {"$ne": False}}).limit(5))
        out = []
        for p in parts:
            inv_rows = list(self.db.inventories.find({"part": p["_id"]}))
            here = next((i for i in inv_rows if i.get("dealership") == self.did), {})
            sister_ids = [i["dealership"] for i in inv_rows if i.get("dealership") != self.did]
            sisters = {d["_id"]: d for d in self.db.dealerships.find(
                {"_id": {"$in": sister_ids}, "isActive": {"$ne": False}}, {"name": 1, "location": 1}
            )}
            sister_stock = []
            for i in inv_rows:
                d = sisters.get(i.get("dealership"))
                free = max(0, int(i.get("quantity", 0)) - int(i.get("reservedQuantity", 0)))
                if d and free > 0:
                    sister_stock.append({
                        "name": d.get("name"), "free": free,
                        "etaHours": sister_eta_hours(self.dealership, d),
                    })
            vendor_rows = list(self.db.vendorinventories.find(
                {"part": p["_id"], "isAvailable": True, "availableQuantity": {"$gt": 0}}
            ))
            vendors = self._names(self.db.vendors, [v.get("vendor") for v in vendor_rows])
            out.append({
                "name": p.get("name"),
                "partNumber": p.get("partNumber"),
                "unitPrice": float(p.get("unitPrice", 0) or 0),
                "freeHere": max(0, int(here.get("quantity", 0)) - int(here.get("reservedQuantity", 0))),
                "reservedHere": int(here.get("reservedQuantity", 0)),
                "sisterStores": sorted(sister_stock, key=lambda s: s["etaHours"]),
                "vendors": sorted(
                    [{
                        "name": vendors.get(v.get("vendor")) or "Vendor",
                        "available": int(v.get("availableQuantity", 0)),
                        "unitPrice": float(v.get("unitPrice", 0) or 0),
                        "etaHours": float(v.get("estimatedDeliveryHours", 24) or 24),
                    } for v in vendor_rows],
                    key=lambda v: v["etaHours"],
                ),
            })
        return out

    def deliveries(self, kind: str = "open") -> List[dict]:
        if kind == "late":
            return self._open_deliveries({"expectedAt": {"$lt": self.now}})[:LIST_LIMIT]
        if kind == "today":
            start, end = self._today_bounds()
            return self._open_deliveries({"expectedAt": {"$gte": start, "$lt": end}})[:LIST_LIMIT]
        return self._open_deliveries({})[:LIST_LIMIT]

    def pending_approvals(self) -> List[dict]:
        ros = {r["_id"]: r.get("roNumber") for r in self.db.repairorders.find({"dealership": self.did}, {"roNumber": 1})}
        recs = list(self.db.recommendations.find(
            {"repairOrder": {"$in": list(ros)}, "status": {"$in": ["Pending", "Approved"]}}
        ).sort("createdAt", -1).limit(LIST_LIMIT))
        parts = self._names(self.db.parts, [(r.get("shortageDetails") or {}).get("part") for r in recs])
        out = []
        for r in recs:
            sources = r.get("proposedSources") or []
            alt = (r.get("alternatePart") or {}).get("name")
            out.append({
                "roNumber": ros.get(r.get("repairOrder")),
                "status": r.get("status"),
                "part": parts.get((r.get("shortageDetails") or {}).get("part")) or "Part",
                "shortBy": int((r.get("shortageDetails") or {}).get("requiredQuantity", 0)),
                "plan": f"use {alt} from our shelf" if alt else (
                    ", ".join(f"{s.get('quantity')} from {s.get('sourceName')}" for s in sources) or "wait"
                ),
                "cost": round(sum(float(s.get("estimatedCost", 0) or 0) for s in sources), 2),
                "etaHours": max((float(s.get("estimatedDeliveryHours", 0) or 0) for s in sources), default=0),
                "byAgent": r.get("generatedBy") == "agent",
            })
        return out

    def warranty_check(self, ro_number: str) -> Optional[dict]:
        """#37: warranty verdicts for one repair order (see agent/warranty.py)."""
        from .warranty import check_repair_order

        r = self.db.repairorders.find_one({
            "dealership": self.did,
            "roNumber": {"$regex": f"^{re.escape(ro_number.strip())}$", "$options": "i"},
        })
        if not r:
            return None
        part_ids = [p.get("part") for p in r.get("requiredParts", [])]
        names = self._names(self.db.parts, part_ids)
        vehicle = r.get("vehicle") or {}
        return check_repair_order(
            {
                "roNumber": r.get("roNumber"),
                "vehicle": vehicle,
                "parts": [{"name": names.get(p.get("part")) or "Part", "quantity": p.get("requiredQuantity")}
                          for p in r.get("requiredParts", [])],
                "operations": [op.get("name") for op in r.get("operations", []) if op.get("name")],
            },
            sale_date=vehicle.get("saleDate"),
            extended=bool(vehicle.get("extendedWarranty")),
            today=self.now.astimezone(self.tz).date(),
        )

    def schedule_today(self) -> dict:
        start, end = self._today_bounds()
        rows = list(self.db.schedules.find({
            "dealership": self.did,
            "status": {"$in": ["Scheduled", "In Progress", "Delayed", "Completed"]},
            "scheduledStart": {"$gte": start, "$lt": end},
        }).sort("scheduledStart", 1).limit(30))
        techs = self._names(self.db.technicians, [r.get("technician") for r in rows])
        bays = self._names(self.db.servicebays, [r.get("serviceBay") for r in rows], "bayNumber")
        ros = self._names(self.db.repairorders, [r.get("repairOrder") for r in rows], "roNumber")
        bookings = [{
            "roNumber": ros.get(r.get("repairOrder")),
            "technician": techs.get(r.get("technician")),
            "bay": bays.get(r.get("serviceBay")),
            "start": _aware(r.get("scheduledStart")),
            "end": _aware(r.get("scheduledEnd")),
            "status": r.get("status"),
        } for r in rows]
        busy_now = {
            b["technician"] for b in bookings
            if b["start"] and b["end"] and b["start"] <= self.now < b["end"] and b["status"] != "Completed"
        }
        all_techs = [t.get("name") for t in self.db.technicians.find(
            {"dealership": self.did, "isActive": {"$ne": False}, "availabilityStatus": {"$ne": "On Leave"}},
            {"name": 1},
        )]
        return {
            "bookings": bookings,
            "freeNow": sorted(n for n in all_techs if n and n not in busy_now),
        }

    def vendor_scores(self, order: str = "best", part: str = "") -> List[dict]:
        """#139: vendors ranked by their monthly scorecard (#136). With a part,
        only vendors that list it now. order "worst" puts the weakest first."""
        vendor_ids = None
        part_name = None
        words = [w for w in re.split(r"\s+", (part or "").strip()) if w]
        if words:
            conditions = [
                {"$or": [
                    {"name": {"$regex": re.escape(w), "$options": "i"}},
                    {"partNumber": {"$regex": re.escape(w), "$options": "i"}},
                ]}
                for w in words[:6]
            ]
            found = list(self.db.parts.find({"$and": conditions, "isActive": {"$ne": False}}, {"name": 1}).limit(5))
            if not found:
                return []
            part_name = found[0].get("name")
            vendor_ids = {
                row.get("vendor") for row in self.db.vendorinventories.find(
                    {"part": {"$in": [p["_id"] for p in found]}, "isAvailable": True, "availableQuantity": {"$gt": 0}},
                    {"vendor": 1},
                )
            }
        query = {"isActive": {"$ne": False}}
        if vendor_ids is not None:
            query["_id"] = {"$in": list(vendor_ids)}
        rows = []
        for v in self.db.vendors.find(query, {"name": 1, "reliabilityScore": 1, "scorecard": 1}):
            card = v.get("scorecard") or {}
            score = card.get("score", v.get("reliabilityScore"))
            rows.append({
                "name": v.get("name"),
                "score": float(score) if score is not None else None,
                "grade": card.get("grade"),
                "basis": card.get("basis"),
                "orders": int(card.get("orders") or 0),
                "onTimeRate": card.get("onTimeRate"),
                "fillRate": card.get("fillRate"),
                "avgDelayHours": card.get("avgDelayHours"),
                "month": card.get("month"),
                "part": part_name,
            })
        rows.sort(key=lambda r: (r["score"] is None, -(r["score"] or 0), r["name"] or ""))
        if order == "worst":
            rows = [r for r in rows if r["score"] is not None][::-1]
        return rows[:LIST_LIMIT]
