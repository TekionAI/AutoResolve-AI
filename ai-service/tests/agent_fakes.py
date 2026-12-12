"""#44: in-memory stand-ins for the agent's MongoDB tools, so agent
scenarios run in CI with no database and no LLM. Each scenario builds a
FakeTools with just the stock, suppliers and history it needs."""

import copy
from datetime import datetime, timezone

# Tuesday 1 Dec 2026, 10:00 in Pune (04:30 UTC): inside the shift
NOW = datetime(2026, 12, 1, 4, 30, tzinfo=timezone.utc)

RO_ID = "ro1"
DEALERSHIP_ID = "d1"
PART_ID = "p1"
PART_PRICE = 2500.0


def sister(source_id, name, qty, eta, reliability=90):
    return {
        "sourceType": "Sister Dealership",
        "sourceId": source_id,
        "sourceName": name,
        "location": "Pune, Maharashtra",
        "availableQuantity": qty,
        "unitPrice": None,  # filled with the part's price, like the real tool
        "etaHours": eta,
        "reliabilityScore": reliability,
    }


def vendor(source_id, name, qty, price, eta, reliability=85):
    return {
        "sourceType": "Vendor",
        "sourceId": source_id,
        "sourceName": name,
        "location": "Pune, Maharashtra",
        "availableQuantity": qty,
        "unitPrice": float(price),
        "etaHours": eta,
        "reliabilityScore": reliability,
    }


def alternate(part_id, name, qty_on_shelf, warranty_safe=True, price=2300):
    return {
        "partId": part_id,
        "partNumber": f"ALT-{part_id}",
        "name": name,
        "unitPrice": float(price),
        "relation": "Superseded" if warranty_safe else "Aftermarket",
        "warrantySafe": warranty_safe,
        "localAvailable": qty_on_shelf,
    }


def default_ro(required=3, **overrides):
    ro = {
        "id": RO_ID,
        "roNumber": "RO-TEST-1009",
        "dealershipId": DEALERSHIP_ID,
        "status": "Waiting for Parts",
        "priority": "High",
        "isBlocked": True,
        "customer": {"name": "Rakesh Patil", "phone": "9822000109"},
        "vehicle": {"make": "Maruti Suzuki", "model": "Swift", "registrationNumber": "MH12AB1234"},
        "operations": [{"name": "Brake service", "estimatedDuration": 180}],
        "requiredParts": [{
            "partId": PART_ID,
            "partNumber": "BRK-PAD-F",
            "name": "Front brake pad set",
            "category": "Brakes",
            "unitPrice": PART_PRICE,
            "requiredQuantity": required,
        }],
        "assignedTechnicianId": "t1",
        "assignedBayId": "b1",
        "scheduledStart": None,
    }
    ro.update(overrides)
    return ro


class FakeTools:
    def __init__(
        self,
        *,
        ro=None,
        local=None,
        sisters=None,
        vendors=None,
        alternates=None,
        fill_rates=None,
        category_rates=None,
        history=None,
        technicians=None,
        bays=None,
        bookings=None,
        ready=None,
        priority="balanced",
    ):
        self.ro = ro or default_ro()
        self.local = local or {}
        self.sisters = sisters or {}
        self.vendors = vendors or {}
        self.alternates = alternates or {}
        self.fill_rates = fill_rates or {}
        self.category_rates = category_rates or {}
        self.history = history
        self.technicians = technicians if technicians is not None else [
            {"id": "t1", "name": "Suresh", "skills": ["Brake service"], "shiftStart": "09:00", "shiftEnd": "18:00"},
        ]
        self.bays = bays if bays is not None else [
            {"id": "b1", "bayNumber": "B1", "supportedServices": ["Brake service"]},
        ]
        self.bookings = bookings or []
        self.ready = ready or []
        self.priority = priority  # #57: the dealership's saved setting
        self.calls = []

    def _log(self, name):
        self.calls.append(name)

    def load_repair_order(self, repair_order_id):
        self._log("load_repair_order")
        if repair_order_id in (self.ro["id"], self.ro["roNumber"]):
            return copy.deepcopy(self.ro)
        return None

    def load_dealership(self, dealership_id):
        self._log("load_dealership")
        if dealership_id != DEALERSHIP_ID:
            return None
        return {
            "id": DEALERSHIP_ID,
            "name": "AutoResolve Pune Central",
            "location": {"city": "Pune", "state": "Maharashtra"},
            "timeZone": "Asia/Kolkata",
            "weeklyOffs": [7],
            "labourRatePerHour": 1500,
            "sourcingPriority": self.priority,
        }

    def check_local_stock(self, dealership_id, part_id, repair_order_id):
        self._log("check_local_stock")
        return dict(self.local.get(part_id, {"available": 0, "reservedForThisRO": 0}))

    def check_sister_stores(self, dealership, part_id, unit_price):
        self._log("check_sister_stores")
        return [{**o, "unitPrice": float(unit_price)} for o in self.sisters.get(part_id, [])]

    def check_vendors(self, part_id, dealership=None):
        self._log("check_vendors")
        return copy.deepcopy(self.vendors.get(part_id, []))

    def get_fill_rates(self, dealership_id=None):
        self._log("get_fill_rates")
        return copy.deepcopy(self.fill_rates)

    def get_category_fill_rates(self):
        self._log("get_category_fill_rates")
        return copy.deepcopy(self.category_rates)

    def get_source_history(self, dealership_id, repair_order_id=None):
        self._log("get_source_history")
        if self.history is None:
            return {"sources": {}, "rejectedHere": [], "deliveries": 0, "decisions": 0}
        return copy.deepcopy(self.history)

    def find_alternate_parts(self, part_id, dealership_id):
        self._log("find_alternate_parts")
        return copy.deepcopy(self.alternates.get(part_id, []))

    def load_schedule_data(self, dealership_id, from_utc):
        self._log("load_schedule_data")
        return {
            "technicians": copy.deepcopy(self.technicians),
            "bays": copy.deepcopy(self.bays),
            "bookings": copy.deepcopy(self.bookings),
        }

    def find_ready_repair_orders(self, dealership_id, exclude_id):
        self._log("find_ready_repair_orders")
        return [r for r in self.ready if r["id"] != exclude_id]


def request(**overrides):
    body = {"repairOrderId": RO_ID, "dealershipId": DEALERSHIP_ID, "trigger": "manual"}
    body.update(overrides)
    return body
