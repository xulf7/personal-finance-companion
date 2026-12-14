"""按需加载公开代码表。目录只提供候选，只有完整标识才能进入日线适配器。"""
import re
from threading import Lock
from time import monotonic

from .errors import ValidationError
from .md_provider import Asset, REAL_CATALOG_ASSETS


def security(kind, code, name):
    if kind == "index":
        market = "SZS" if code.startswith("399") else "SHS"
        metric, unit, currency = "index_level", "points", None
    elif kind == "stock":
        market = "SHA" if code.startswith("6") else "SZA"
        metric, unit, currency = "price", "currency_per_share", "CNY"
    else:
        market = "OEF"
        metric, unit, currency = "nav", "currency_per_unit", "CNY"
    return Asset(f"cn:{kind}:{market}:{code}", f"{name} {code}", kind, market, code, metric, unit, currency)


COMMON = REAL_CATALOG_ASSETS + tuple(security(kind, code, name) for kind, rows in {
    "index": {"399001": "深证成指", "399006": "创业板指", "000300": "沪深300",
              "000905": "中证500", "000852": "中证1000", "000016": "上证50", "000688": "科创50"},
    "stock": {"000001": "平安银行", "600036": "招商银行", "002594": "比亚迪", "300750": "宁德时代"},
    "fund": {"000001": "华夏成长混合", "110022": "易方达消费行业股票A"},
}.items() for code, name in rows.items())
ALIASES = {"001186": "富国文体健康股票A"}
_tables = {}
_lock = Lock()


def load_table(kind):
    import akshare as ak
    if kind == "stock":
        rows = ak.stock_info_a_code_name().to_dict("records")
    else:
        rows = ak.fund_name_em().to_dict("records")
    assets = {}
    for row in rows:
        if kind == "stock":
            code, name = row["code"], row["name"]
            if not re.fullmatch(r"(?:60[0135]|688|00[0123]|30[01])\d{3}", str(code)):
                continue
        else:
            code, name = row["基金代码"], row["基金简称"]
            category = str(row["基金类型"])
            if not category.startswith(("股票型", "混合型", "债券型", "指数型")):
                continue
            if re.search("ETF|QDII|美元|港币|持有期|定开|封闭", str(name), re.I):
                continue
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80 or not re.fullmatch("[0-9]{6}", str(code)):
            continue
        asset = security(kind, str(code), name.strip())
        if asset.asset_id in assets and assets[asset.asset_id] != asset:
            raise ValidationError("资产目录同码冲突")
        assets[asset.asset_id] = asset
    if not assets:
        raise ValidationError("资产目录为空")
    return assets


def directory(kind, fetch):
    if not fetch:
        return _tables.get(kind, (0, {}, False))[1:]
    with _lock:
        expiry, table, failed = _tables.get(kind, (0, {}, False))
        if monotonic() >= expiry:
            try:
                table = load_table(kind)
                failed = False
            except Exception:
                failed = True
            _tables[kind] = (monotonic() + (60 if failed else 86400), table, failed)
        return table, failed


def resolve(asset_id):
    for asset in COMMON:
        if asset.asset_id == asset_id:
            return asset
    if isinstance(asset_id, str):
        for kind in ("stock", "fund"):
            found = directory(kind, False)[0].get(asset_id)
            if found:
                return found
    return None


def search(provider, query, kind=""):
    if kind not in ("", "stock", "index", "fund", "commodity"):
        raise ValidationError("不支持的资产分类")
    if not isinstance(query, str) or len(query) > 80:
        raise ValidationError("请输入不超过 80 字的代码或名称")
    key = query.strip().casefold()
    real = provider.provider_id == "akshare-real-daily-v1"
    assets = {a.asset_id: a for a in (COMMON if real else provider.assets)}
    unavailable = []
    if key and real:
        for group in ("stock", "fund"):
            if kind and kind != group:
                continue
            if key.isdecimal() and (len(key) != 6 or (group == "stock" and key[0] not in "036")):
                continue
            # 每个类别中的完整代码唯一，已知代码无需再次下载整个表。
            if any(a.asset_type == group and a.code == key for a in COMMON):
                continue
            if not key.isdecimal() and (key in ("黄金", "白银") or any(
                    a.display_name.removesuffix(" " + a.code).casefold() == key for a in COMMON)):
                continue
            table, failed = directory(group, True)
            if failed:
                unavailable.append(group)
            for uid, asset in table.items():
                assets.setdefault(uid, asset)
    matches = []
    for asset in assets.values():
        if kind and asset.asset_type != kind:
            continue
        names = [asset.display_name, asset.code]
        if asset.asset_type != "commodity" and asset.code != "001186":
            names.append(asset.display_name.removesuffix(" " + asset.code))
        if asset.asset_type == "commodity":
            names.append("黄金" if asset.code == "Au99.99" else "白银")
        if real and asset.asset_type == "fund" and asset.code in ALIASES:
            names.append(ALIASES[asset.code])
        exact = key in [n.casefold() for n in names]
        if key and not exact and (key.isdecimal() or key in ("黄金", "白银") or not any(key in n.casefold() for n in names)):
            continue
        matches.append((not exact, asset))
    matches.sort(key=lambda m: m[0])
    return {"items": [{**a.describe(), "provider_id": provider.provider_id,
                       "is_simulated": provider.is_simulated} for _, a in matches[:20]],
            "total": len(matches), "exact": sum(not partial for partial, _ in matches),
            "unavailable": unavailable}
