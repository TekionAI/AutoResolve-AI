"""#114: tests for the usage-based demand forecast (#110).

Run from the ai-service folder:
    python -m unittest tests.test_forecast -v
"""
import unittest
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from agent.forecast import (
    HISTORY_DAYS,
    daily_series,
    forecast_demand,
    forecast_part,
    load_usage,
    weekday_factors,
)

END = date(2026, 12, 14)  # a Monday: the forecast starts here


def every_day(qty, days=HISTORY_DAYS, end=END):
    return [(end - timedelta(days=d), qty) for d in range(1, days + 1)]


class Series(unittest.TestCase):
    def test_usage_lands_on_its_day_and_old_usage_is_dropped(self):
        usage = [(END - timedelta(days=1), 2), (END - timedelta(days=1), 1),
                 (END - timedelta(days=90), 4), (END - timedelta(days=91), 99), (END, 50)]
        s = daily_series(usage, END)
        self.assertEqual(len(s), HISTORY_DAYS)
        self.assertEqual(s[-1], 3)  # yesterday, two jobs
        self.assertEqual(s[0], 4)  # 90 days ago
        self.assertEqual(sum(s), 7)  # 91 days ago and today are outside


class Forecast(unittest.TestCase):
    def test_no_usage_means_no_demand(self):
        f = forecast_part([0.0] * 90, END)
        self.assertEqual((f["expected"], f["high"], f["basis"]), (0.0, 0, "none"))

    def test_steady_use_forecasts_rate_times_days(self):
        f = forecast_part(daily_series(every_day(2), END), END, horizon_days=7)
        self.assertAlmostEqual(f["expected"], 14.0, places=6)
        self.assertEqual(f["dailyRate"], 2.0)
        self.assertEqual(f["basis"], "weekday")
        # a 90% band around 14: 14 ± 1.645 × √14
        self.assertEqual((f["low"], f["high"]), (7, 21))

    def test_recent_weeks_count_more(self):
        # quiet for two months, then 3 a day for the last four weeks
        usage = [(END - timedelta(days=d), 3) for d in range(1, 29)]
        f = forecast_part(daily_series(usage, END), END, horizon_days=7)
        # 0.6 × 3 + 0.4 × (84 / 90) = 2.173
        self.assertAlmostEqual(f["dailyRate"], 2.173, places=3)
        self.assertGreater(f["expected"], 7 * 84 / 90)

    def test_a_rare_part_uses_the_long_average_only(self):
        usage = [(END - timedelta(days=2), 4), (END - timedelta(days=40), 2)]
        f = forecast_part(daily_series(usage, END), END, horizon_days=7)
        self.assertEqual(f["basis"], "sparse")
        self.assertAlmostEqual(f["dailyRate"], 6 / 90, places=3)
        self.assertEqual(f["activeDays"], 2)

    def test_weekday_pattern_shapes_the_week(self):
        # 4 on Mondays, 1 on other workdays, nothing on Sundays (weekly off)
        usage = []
        for d in range(1, HISTORY_DAYS + 1):
            day = END - timedelta(days=d)
            qty = 4 if day.weekday() == 0 else 0 if day.weekday() == 6 else 1
            usage.append((day, qty))
        series = daily_series(usage, END)
        factors = weekday_factors(series, END)
        self.assertGreater(factors[0], 2.5)  # Monday
        self.assertEqual(factors[6], 0.0)  # Sunday
        monday = forecast_part(series, END, horizon_days=1)
        mon_to_sat = forecast_part(series, END, horizon_days=6)
        whole_week = forecast_part(series, END, horizon_days=7)
        self.assertGreater(monday["expected"], 3)
        self.assertEqual(whole_week["expected"], mon_to_sat["expected"])  # Sunday adds nothing

    def test_short_history_has_no_weekday_pattern(self):
        self.assertIsNone(weekday_factors([1.0] * 30, END))
        self.assertIsNone(weekday_factors([0.0] * 89 + [5.0], END))

    def test_forecast_demand_per_part(self):
        out = forecast_demand({"pad": every_day(1), "disc": []}, END, horizon_days=3)
        self.assertAlmostEqual(out["pad"]["expected"], 3.0, places=6)
        self.assertEqual(out["disc"]["expected"], 0.0)
        self.assertEqual(out["pad"]["horizonDays"], 3)


class FakeCollection:
    def __init__(self, rows):
        self.rows = rows
        self.queries = []

    def find(self, query, projection=None):
        self.queries.append(query)
        since = query["createdAt"]["$gte"].replace(tzinfo=None)  # pymongo gives naive UTC
        return [r for r in self.rows if r["status"] != "Cancelled" and r["createdAt"] >= since]


class FakeDb:
    def __init__(self, rows):
        self.repairorders = FakeCollection(rows)


class Loader(unittest.TestCase):
    def test_reads_jobs_by_local_day_and_skips_cancelled(self):
        now = datetime(2026, 12, 13, 12, 0, tzinfo=timezone.utc)
        tz = ZoneInfo("Asia/Kolkata")
        rows = [
            # 20:00 UTC on the 11th is 01:30 on the 12th in Pune
            {"status": "Completed", "createdAt": datetime(2026, 12, 11, 20, 0),
             "requiredParts": [{"part": "pad", "requiredQuantity": 2}, {"part": "disc", "requiredQuantity": 1}]},
            {"status": "Cancelled", "createdAt": datetime(2026, 12, 12, 9, 0),
             "requiredParts": [{"part": "pad", "requiredQuantity": 9}]},
            {"status": "Created", "createdAt": datetime(2026, 8, 1, 9, 0),  # too old
             "requiredParts": [{"part": "pad", "requiredQuantity": 9}]},
        ]
        usage = load_usage(FakeDb(rows), "d1", now, tz)
        self.assertEqual(usage["pad"], [(date(2026, 12, 12), 2.0)])
        self.assertEqual(usage["disc"], [(date(2026, 12, 12), 1.0)])

    def test_only_the_parts_asked_for(self):
        now = datetime(2026, 12, 13, 12, 0, tzinfo=timezone.utc)
        rows = [{"status": "Completed", "createdAt": datetime(2026, 12, 12, 9, 0),
                 "requiredParts": [{"part": "pad", "requiredQuantity": 2}, {"part": "disc", "requiredQuantity": 1}]}]
        usage = load_usage(FakeDb(rows), "d1", now, ZoneInfo("Asia/Kolkata"), part_ids=["disc"])
        self.assertEqual(list(usage), ["disc"])


if __name__ == "__main__":
    unittest.main()
