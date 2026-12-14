"""已确认目标和只读情景共用计算，不估算投资收益。"""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_CEILING, localcontext


def today():
    return datetime.now(timezone(timedelta(hours=8))).date()


def savings(inputs):
    result = {"ok": True, "inputs": inputs, "gap": None, "months": None, "currency": None,
              "assumptions": "每月固定存入；不计收益、通胀、费用及汇率；情景不写入SP。"}
    known_currencies = {i["currency"] for i in inputs.values() if i["currency"] is not None}
    if len(known_currencies) > 1:
        return {**result, "status": "currency_mismatch", "message": "输入币种不一致，不做换汇"}
    missing = [k for k in ("target", "saved") if inputs[k]["value"] is None or inputs[k]["currency"] is None]
    if missing:
        return {**result, "status": "missing_input", "missing": missing, "message": "金额或币种未知，请补充缺失输入"}
    with localcontext() as ctx:
        ctx.prec = 50
        gap = max(Decimal(inputs["target"]["value"]) - Decimal(inputs["saved"]["value"]), Decimal(0))
        if gap and (inputs["monthly"]["value"] is None or inputs["monthly"]["currency"] is None):
            return {**result, "gap": format(gap, ".2f"), "currency": inputs["target"]["currency"],
                    "status": "missing_input", "missing": ["monthly"], "message": "月存入金额或币种未知，请补充"}
        if not gap:
            return {**result, "gap": "0.00", "months": 0, "currency": inputs["target"]["currency"],
                    "status": "reached", "message": "已达到目标，无需继续存入"}
        monthly = Decimal(inputs["monthly"]["value"])
        months = int((gap / monthly).to_integral_value(rounding=ROUND_CEILING)) if monthly else None
    return {**result, "gap": format(gap, ".2f"), "months": months, "currency": inputs["target"]["currency"],
            "status": "unreachable" if not monthly else "calculated",
            "message": "按当前条件无法达成：尚有差额且月存入为零" if not monthly else "已按月数向上取整"}


def _deposit_date(day, number):
    """第 1 次计划存入在下月 1 日，日期超界时仍保留精确月数。"""
    year, month = divmod(day.year * 12 + day.month - 1 + number, 12)
    return date(year, month + 1, 1).isoformat() if year <= date.max.year else None


def plan(goal, as_of=None):
    day = as_of or today()
    inputs = {key: {"value": goal[field], "currency": goal["currency"]}
              for key, field in (("target", "target_amount"), ("saved", "saved_amount"),
                                 ("monthly", "monthly_contribution"))}
    result = savings(inputs)
    result.update(as_of=day.isoformat(), months_text=str(result["months"]) if result["months"] is not None else None,
                  progress=None, due_status="no_deadline", deposits=None,
                  minimum_monthly=None, first_deposit_date=None, projected_date=None)
    deadline = date.fromisoformat(goal["target_date"]) if goal["target_date"] else None
    if deadline:
        slots = max(0, (deadline.year - day.year) * 12 + deadline.month - day.month)
        result.update(deposits=slots, due_status="unknown")
    if result["gap"] is None:
        return result
    with localcontext() as ctx:
        ctx.prec = 50
        target = Decimal(goal["target_amount"])
        if target:
            result["progress"] = format(Decimal(goal["saved_amount"]) * 100 / target, ".2f")
        gap = Decimal(result["gap"])
        months = result["months"]
        if months:
            result["first_deposit_date"] = _deposit_date(day, 1)
            result["projected_date"] = _deposit_date(day, months)
        if not gap:
            result.update(due_status="reached", minimum_monthly="0.00" if deadline else None)
        elif deadline:
            if not slots:
                result["due_status"] = "expired" if deadline < day else "no_deposit"
            else:
                minimum = (gap / slots).quantize(Decimal("0.01"), rounding=ROUND_CEILING)
                result["minimum_monthly"] = format(minimum, "f")
                if goal["monthly_contribution"] is not None:
                    result["due_status"] = "on_track" if months and months <= slots else "shortfall"
    return result


def goal_summary(profile):
    day = today()
    goals = profile["goals"]
    plans = {g["id"]: plan(g, day) for g in goals}
    allocated = sum((Decimal(g["monthly_contribution"]) for g in goals
                     if plans[g["id"]]["status"] != "reached" and g["currency"] == profile["currency"]
                     and g["monthly_contribution"] is not None), Decimal(0))
    budget = profile["savings_budget"]
    return {"plans": plans, "allocated_monthly": format(allocated, ".2f") if profile["currency"] else None,
            "over_budget": format(allocated - Decimal(budget), ".2f")
            if budget is not None and allocated > Decimal(budget) else None}
