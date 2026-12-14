"""按数据库、提供器和已提交缓存版本复用有限日线，重启后按需重取。"""
from collections import OrderedDict
from datetime import date, timedelta
from decimal import Decimal, localcontext
from threading import Lock

from .errors import ValidationError

_series = OrderedDict()
_lock = Lock()
fetch_slots = [Lock() for _ in range(8)]


def series(path, row, points=None):
    if not row:
        return ()
    key = (path, row["provider_id"], row["is_simulated"], row["asset_id"], row["metric"],
           row["revision"], row["fetched_at"], row["data_time"], row["value"])
    with _lock:
        if points:
            _series[key] = tuple(points)
            if len(_series) > 128:
                _series.popitem(last=False)
        return _series.get(key, ())


def sample(row):
    """离线教学数据以固定样例日期为终点，仅用于模拟提供器。"""
    end = date.fromisoformat(row["data_time"][:10])
    value = Decimal(row["value"])
    points = []
    for i in range(364, -1, -1):
        day = end - timedelta(days=i)
        if day.weekday() < 5:
            factor = 10000 - i * 3 + 12 * (min(i % 46, 46 - i % 46) - (i * 7 % 13))
            points.append((day.isoformat(), format(value * factor / 10000, ".8f")))
    return points


def summarize(points, end, days):
    if type(days) is not int or days not in (30, 90, 365):
        raise ValidationError("区间须为 30、90 或 365 个自然日")
    start = end - timedelta(days=days - 1)
    items = [{"date": d, "value": v} for d, v in points if start.isoformat() <= d <= end.isoformat()]
    result = dict(days=days, start=start.isoformat(), end=end.isoformat(), count=len(items),
                  first=items[0] if items else None, last=items[-1] if items else None,
                  change=None, percent=None, points=items)
    if len(items) >= 2:
        with localcontext() as ctx:
            ctx.prec = 50
            base = Decimal(items[0]["value"])
            change = Decimal(items[-1]["value"]) - base
            result["change"] = format(change, "f")
            if base:
                result["percent"] = format(change * 100 / base, ".2f")
    return result
