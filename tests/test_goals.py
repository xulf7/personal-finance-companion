"""T10.4 目标、归档和历史快照，完全离线。"""
import json
import shutil
import sqlite3
import subprocess
import unittest
from pathlib import Path
from contextlib import closing
from datetime import date
from unittest.mock import Mock, patch

from app import db, llm
from app.archive import ArchiveService
from app.chat import ChatService
from app.chat_tools import ChatTools
from app.demo import summary
from app.errors import InvalidState, ValidationError, VersionConflict
from app.goals import plan
from app.llm import CheckResult
from app.storage import Store
from app.md_provider import ASSETS, MockProvider
from test_storage import StorageCase
from test_chat_tools import calls, scenario, tool_call

GOAL = dict(id="trip", name="旅行", target_amount="12000.00", currency="CNY",
            saved_amount="3000.00", monthly_contribution="1500.00", target_date="2027-06-01")


def put(**fields):
    return {"op": "set_goal", "goal": {**GOAL, **fields}}


def result(text):
    return CheckResult(text, "fake", None)


class BrowserModules(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "未安装 Node")
    def test_archive_and_market(self):
        subprocess.run([shutil.which("node"), str(Path(__file__).with_name("goals_ui_check.js"))],
                       timeout=15, check=True)


class Migration(StorageCase):
    def test_v5_pending_and_saved_goal(self):
        old = self.root / "old"
        old.mkdir()
        for file in db.migration_files()[:5]:
            shutil.copy2(file, old / file.name)
        db.initialize(self.database, self.backups, migrations_dir=old)
        legacy = {k: v for k, v in GOAL.items() if k not in ("saved_amount", "monthly_contribution")}
        with closing(sqlite3.connect(self.database)) as conn:
            conn.execute("INSERT INTO goals(id,name,target_amount,currency,target_date) VALUES(?,?,?,?,?)",
                         tuple(legacy.values()))
            conn.commit()
        # 历史候选仅有旧目标字段，按原有版本校验。
        from unittest.mock import patch
        with patch.object(db, "migration_files", return_value=db.migration_files(old)):
            session, msg = self.user_message()
            change = self.store.create_change(session["id"], msg["id"], [
                dict(op="set_goal", goal=dict(legacy, name="旅行改名"))], base_version=0)
        upgrade = self.initialize()
        self.assertEqual(upgrade["version"], 6)
        for path in (self.database, upgrade["backup"]):
            with closing(sqlite3.connect(path)) as conn:
                self.assertEqual(conn.execute("pragma integrity_check").fetchone()[0], "ok")
                self.assertFalse(conn.execute("pragma foreign_key_check").fetchall())
                self.assertEqual(conn.execute("select count(*) from goals").fetchone()[0], 1)
        self.assertEqual(self.store.get_profile()["goals"][0], dict(legacy, saved_amount=None, monthly_contribution=None))
        self.store.confirm_change(change["id"])
        self.assertEqual(self.store.get_profile()["goals"][0]["name"], "旅行改名")


class MultiSavingsTests(StorageCase):
    def setUp(self):
        super().setUp()
        self.initialize()
        self.store.edit_profile([put(), put(id="audio", name="耳机", target_amount="200",
                                            saved_amount="0", monthly_contribution=None)], expected_version=0)
        self.enterContext(patch.object(llm, "load_config"))
        self.enterContext(patch("app.goals.today", return_value=date(2026, 12, 14)))

    def run_rounds(self, rounds, streaming=False, final="预计88个月"):
        cid = self.store.create_conversation("多目标")["id"]
        model = Mock(side_effect=[*(calls(*items) for items in rounds), result(final)])
        service = ChatService(self.database, completion=model)
        request = (cid, "旅行和耳机分别需要多久？", cid)
        if streaming:
            events = list(service.stream(*request))
            reply = events[-1]["turn"]["assistant_message"]["content"]
            self.assertEqual("".join(e["text"] for e in events if e["type"] == "delta"), reply)
        else:
            reply = service.send(*request)["assistant_message"]["content"]
        self.assertEqual(reply, service.history(cid)["messages"][-1]["content"])
        self.assertEqual(reply, service.send(*request)["assistant_message"]["content"])
        self.assertEqual(model.call_count, len(rounds) + 1)
        return reply

    def test_order_independent_results(self):
        trip = tool_call("calculate_savings", {"goal_id":"trip"}, "trip")
        audio = tool_call("calculate_savings", {"goal_id":"audio"}, "audio")
        for first, second in ((trip, audio), (audio, trip)):
            for split in (False, True):
                with self.subTest(first=first["id"], split=split):
                    rounds = [[first], [second]] if split else [[first, second]]
                    reply = self.run_rounds(rounds, streaming=split)
                    for term in ("旅行", "6 个月", "耳机", "月投入未知", "200.00", "33.34"):
                        self.assertIn(term, reply)
                    self.assertNotIn("88个月", reply)


    def test_independent_months_and_missing_inputs(self):
        pair = [[tool_call("calculate_savings", {"goal_id": uid}, uid) for uid in ("trip", "audio")]]
        self.store.edit_profile([put(id="audio", name="耳机", target_amount="200", saved_amount="0",
                                     monthly_contribution="50")], expected_version=1)
        reply = self.run_rounds(pair, True, "两个目标可计算")
        for value in ("两个目标可计算", "6 个月", "4 个月"):
            self.assertIn(value, reply)
        self.store.edit_profile([put(saved_amount=None), put(id="audio", name="耳机", monthly_contribution=None)],
                                expected_version=2)
        reply = self.run_rounds(pair)
        for term in ("旅行", "耳机", "已存金额未知", "月投入未知"):
            self.assertIn(term, reply)
        self.assertNotIn("88个月", reply)

    def test_distinct_scenarios_and_repeat(self):
        options = [tool_call("calculate_savings", dict(goal_id="trip", monthly_override=value, currency="CNY"), str(i))
                   for i, value in enumerate(("1000", "1500", "2000", "1000.00"))]
        reply = self.run_rounds([options[:2], options[2:]], True, "比较如下")
        for term in ("旅行", "假设每月 1000.00 CNY", "假设每月 2000.00 CNY", "还需 9 个月", "还需 6 个月", "还需 5 个月", "计算口径"):
            self.assertEqual(reply.count(term), 1)
        reply = self.run_rounds([options[:2], [tool_call("calculate_savings", {"goal_id":"audio"}, "audio")]], True)
        self.assertIn("还需 9 个月", reply)
        self.assertIn("还需 6 个月", reply)
        self.assertIn("月投入未知", reply)
        self.assertNotIn("88个月", reply)

    def test_free_scenarios_only_replace_matching_missing_result(self):
        inputs = [scenario(monthly=None), scenario("800", "0", "200"), scenario(), scenario()]
        rounds = [[tool_call("calculate_savings", a, str(i)) for i, a in enumerate(inputs[:2])],
                  [tool_call("calculate_savings", a, str(i + 2)) for i, a in enumerate(inputs[2:])]]
        reply = self.run_rounds(rounds, True, "已补齐")
        self.assertIn("已补齐", reply)
        self.assertNotIn("未知", reply)
        self.assertEqual(reply.count("6 个月"), 1)
        self.assertEqual(reply.count("4 个月"), 1)

    def test_zero_contribution_resolves_missing_input_without_inventing_months(self):
        inputs = [scenario(saved=None, monthly=None), scenario(monthly=None),
                  scenario("800", "0", "200"), scenario(monthly="0")]
        steps = [tool_call("calculate_savings", args, str(i)) for i, args in enumerate(inputs)]
        reply = self.run_rounds([steps[:1], steps[1:3], steps[3:]], streaming=True)
        self.assertNotIn("未知", reply)
        self.assertNotIn("88个月", reply)
        self.assertEqual(reply.count("月存入为零"), 1)
        self.assertIn("4 个月", reply)

    def test_free_omitted_monthly_corrected(self):
        partial = scenario()
        del partial["monthly"]
        for monthly, expected in (("1500", "6 个月"), ("0", "月存入为零")):
            for streaming in (False, True):
                with self.subTest(monthly=monthly, streaming=streaming):
                    fixed = scenario(target="12000.00", monthly=monthly)
                    reply = self.run_rounds([[tool_call("calculate_savings", partial, "bad")],
                                             [tool_call("calculate_savings", fixed, "fixed")]],
                                            streaming, "已补齐" if monthly == "1500" else "预计88个月")
                    self.assertIn(expected, reply)
                    self.assertNotIn("工具提示", reply)
                    self.assertNotIn("88个月", reply)
                    if monthly == "1500":
                        self.assertIn("已补齐", reply)

    def test_free_correction_preserves_independent_errors(self):
        partial = scenario()
        del partial["monthly"]
        fixed = tool_call("calculate_savings", scenario(), "fixed")
        for other, error in ((dict(goal_id="trip", monthly_override="1000"), "缺少 currency"),
                             (dict(partial, saved=scenario(saved="100")["saved"]), "字段必须为")):
            with self.subTest(other=other):
                reply = self.run_rounds([[tool_call("calculate_savings", partial, "bad"),
                                          tool_call("calculate_savings", other, "other")], [fixed]], True)
                self.assertIn("6 个月", reply)
                self.assertIn(error, reply)
                self.assertNotIn("88个月", reply)
                if "goal_id" in other:
                    self.assertNotIn("字段必须为", reply)

    def test_free_correction_requires_unambiguous_match(self):
        first, second = scenario(), scenario()
        del first["monthly"]
        del second["saved"]
        reply = self.run_rounds([[tool_call("calculate_savings", first, "first"),
                                  tool_call("calculate_savings", second, "second")],
                                 [tool_call("calculate_savings", scenario(), "complete")]])
        self.assertIn("6 个月", reply)
        self.assertIn("字段必须为", reply)
        self.assertNotIn("88个月", reply)

    def test_failed_goal_arguments_protected_until_matching_correction(self):
        args = dict(goal_id="trip", monthly_override="1000")
        bad = tool_call("calculate_savings", args, "bad")
        fixed = tool_call("calculate_savings", dict(args, currency="CNY", monthly_override="1000.00"), "fixed")
        failed = self.run_rounds([[bad]], True)
        self.assertNotIn("88个月", failed)
        self.assertIn("缺少 currency", failed)
        repaired = self.run_rounds([[bad], [fixed]], True, "修正完成")
        self.assertIn("修正完成", repaired)
        self.assertIn("9 个月", repaired)
        self.assertNotIn("缺少 currency", repaired)
        other = tool_call("calculate_savings", dict(args, currency="CNY", monthly_override="2000"), "other")
        partial = self.run_rounds([[bad, other]], True)
        self.assertIn("5 个月", partial)
        self.assertNotIn("88个月", partial)
        self.assertIn("缺少 currency", partial)

    def test_multi_savings_with_and_without_sources(self):
        session, msg = self.user_message()
        saved = self.store.save_summary(session["id"], msg["id"], msg["id"], summary(plans=["假期出游"]))
        pair = [tool_call("calculate_savings", {"goal_id":uid}, uid) for uid in ("trip", "audio")]
        market = tool_call("query_market", {"asset_id":ASSETS[0].asset_id, "metric":"price"}, "market")
        history = tool_call("search_history", {"keyword":"假期", "limit":1}, "history")
        empty = tool_call("search_history", {"keyword":"无匹配", "limit":1}, "empty")
        with patch.object(MockProvider, "fetch", side_effect=RuntimeError("模拟失败")):
            unavailable = self.run_rounds([pair, [market, empty]], True)
        self.assertNotIn("88个月", unavailable)
        self.assertIn("6 个月", unavailable)
        self.assertIn("月投入未知", unavailable)
        self.assertIn("未找到相关历史", unavailable)
        for other, source in ((history, saved["id"]), (market, "CNY/股")):
            reply = self.run_rounds([pair, [other]], True, "参考其他工具")
            for term in ("6 个月", "月投入未知", "参考其他工具", source):
                self.assertIn(term, reply)


class GoalTests(StorageCase):
    def setUp(self):
        super().setUp()
        self.initialize()
        self.store.edit_profile([put(), dict(op="set_finances", currency="CNY",
                                             values={"savings_budget": "1300"})], expected_version=0)

    def test_plan(self):
        def calc(**fields):
            return plan(dict(GOAL, **fields), date(2026, 12, 14))
        p = calc()
        self.assertEqual((p["months"], p["progress"], p["gap"], p["projected_date"], p["due_status"]),
                         (6, "25.00", "9000.00", "2027-06-01", "on_track"))
        self.assertEqual(calc(target_amount="12000.01")["minimum_monthly"], "1500.01")
        self.assertEqual(calc(monthly_contribution="0")["due_status"], "shortfall")
        self.assertEqual(calc(monthly_contribution=None)["minimum_monthly"], "1500.00")
        self.assertEqual(calc(saved_amount="0")["progress"], "0.00")
        self.assertEqual(calc(saved_amount="15000")["progress"], "125.00")
        self.assertEqual(calc(target_amount="0")["months"], 0)
        self.assertIsNone(calc(target_amount="0")["progress"])
        self.assertIsNone(calc(saved_amount=None)["gap"])
        self.assertIsNone(calc(target_amount=None)["months"])
        self.assertEqual(calc(target_date="2026-12-14")["due_status"], "no_deposit")
        self.assertEqual(calc(target_date="2026-12-13")["due_status"], "expired")
        self.assertEqual(calc(target_date="2027-01-01")["deposits"], 1)

    def test_future_deposit_calendar(self):
        for day, first in ((date(2026, 12, 31), "2027-01-01"),
                           (date(2028, 1, 31), "2028-02-01"),
                           (date(2028, 2, 29), "2028-03-01"),
                           (date(2028, 3, 1), "2028-04-01")):
            with self.subTest(day=day):
                p = plan(dict(GOAL, saved_amount="10500", target_date=first), day)
                self.assertEqual((p["first_deposit_date"], p["projected_date"], p["deposits"],
                                  p["due_status"]), (first, first, 1, "on_track"))

    def test_no_unreliable_dates(self):
        for fields in (dict(saved_amount="12000"), dict(saved_amount=None), dict(target_amount=None),
                       dict(monthly_contribution="0"), dict(monthly_contribution=None)):
            with self.subTest(fields=fields):
                p = plan(dict(GOAL, **fields), date(2026, 12, 15))
                self.assertIsNone(p["first_deposit_date"])
                self.assertIsNone(p["projected_date"])
        p = plan(GOAL, date(9999, 11, 30))
        self.assertEqual(p["first_deposit_date"], "9999-12-01")
        self.assertIsNone(p["projected_date"])
        self.assertIsNone(plan(GOAL, date.max)["first_deposit_date"])

    @patch("app.goals.today", return_value=date(2026, 12, 15))
    def test_tool_and_dashboard_calendar_after_update(self, clock):
        tools = ChatTools(self.database)
        self.store.edit_profile([put(target_date="2027-06-30")], expected_version=1)
        base = self.store.dashboard()["plans"]["trip"]
        for amount, months, end, status in (("1000", 9, "2027-09-01", "shortfall"),
                                             ("1500", 6, "2027-06-01", "on_track"),
                                             ("2000", 5, "2027-05-01", "on_track")):
            clock.reset_mock()
            r = tools.calculate_savings(dict(goal_id="trip", monthly_override=amount, currency="CNY"))
            clock.assert_called_once_with()
            for key in ("first_deposit_date", "projected_date", "as_of", "months", "deposits"):
                self.assertEqual(base[key], r[key])
            alt = r["scenario"]
            self.assertEqual((alt["first_deposit_date"], alt["months"], alt["projected_date"],
                              alt["deposits"], alt["due_status"]), ("2027-01-01", months, end, 6, status))
        self.store.edit_profile([put(saved_amount="4500", target_date="2027-06-30")], expected_version=2)
        for r in (self.store.dashboard()["plans"]["trip"], tools.calculate_savings({"goal_id": "trip"})):
            self.assertEqual((r["first_deposit_date"], r["months"], r["projected_date"]),
                             ("2027-01-01", 5, "2027-05-01"))

    def test_months_beyond_js_safe_integer_and_cross_currency(self):
        enormous = dict(GOAL, target_amount="999999999999999999.99", saved_amount="0.00",
                        monthly_contribution="0.01")
        p = plan(enormous)
        self.assertEqual(p["months_text"], "99999999999999999999")
        self.assertIsNone(p["projected_date"])
        self.store.edit_profile([put(id="foreign", currency="USD", monthly_contribution="9999")],
                                expected_version=1)
        self.assertEqual(self.store.dashboard()["over_budget"], "200.00")

    def test_partial_legacy_and_scenario(self):
        original = self.store.get_profile()
        tools = ChatTools(self.database)
        for key, value in (("monthly_override", "1000"), ("monthly_reduction", "500")):
            answer = tools.calculate_savings({"goal_id": "trip", key: value, "currency": "CNY"})
            self.assertEqual((answer["months"], answer["scenario"]["months"], answer["difference_months"]), (6, 9, 3))
        with self.assertRaises(ValidationError):
            tools.calculate_savings(dict(goal_id="trip", currency="USD", monthly_override="900"))
        self.assertEqual(self.store.get_profile(), original)
        self.assertEqual(self.store.dashboard()["over_budget"], "200.00")
        change = put(name="日本旅行")
        del change["goal"]["saved_amount"], change["goal"]["monthly_contribution"]
        self.store.edit_profile([change], expected_version=1)
        with self.assertRaises(VersionConflict):
            self.store.edit_profile([put()], expected_version=1)
        self.assertEqual(self.store.get_profile()["goals"][0], dict(GOAL, name="日本旅行"))
        with self.assertRaises(ValidationError):
            self.store.edit_profile([put(currency="USD")], expected_version=2)
        self.store.edit_profile([put(saved_amount=None)], expected_version=2)
        self.assertIsNone(self.store.get_profile()["goals"][0]["saved_amount"])

    def test_partial_results_are_safe_in_saved_text_and_stream(self):
        with patch("app.goals.today", return_value=date(2026, 12, 14)), patch.object(llm, "load_config"):
            for monthly in (None, "0"):
                self.store.edit_profile([put(monthly_contribution=monthly)],
                                        expected_version=self.store.get_profile()["version"])
                for override in (False, True):
                    args = {"goal_id": "trip"}
                    if override:
                        args.update(currency="CNY", monthly_override="1000")
                    for streaming in (False, True):
                        model = Mock(side_effect=[calls(tool_call("calculate_savings", args)), result("原计划仅需88个月")])
                        service = ChatService(self.database, completion=model)
                        cid = self.store.create_conversation("进度")["id"]
                        request = cid + "-compute"
                        if streaming:
                            events = list(service.stream(cid, "还需多久", request))
                            reply = "".join(e["text"] for e in events if e["type"] == "delta")
                            self.assertEqual(events[-1]["turn"]["assistant_message"]["content"], reply)
                        else:
                            reply = service.send(cid, "还需多久", request)["assistant_message"]["content"]
                        self.assertEqual(reply, service.history(cid)["messages"][-1]["content"])
                        self.assertNotIn("88个月", reply)
                        for term in ("25.00%", "9000.00", "6 次", "1500.00", "月投入未知" if monthly is None else "月存入为零"):
                            self.assertIn(term, reply)
                        self.assertEqual("9 个月" in reply, override)
                        self.assertEqual("2027-09-01" in reply, override)

    def test_budget_reopens_and_chat_prioritizes_unfinished(self):
        def allocation(saved):
            self.store.edit_profile([put(target_amount="1000", saved_amount=saved, monthly_contribution="200"),
                                     put(id="phones", name="耳机", target_amount="2000", saved_amount="0",
                                         monthly_contribution="100", target_date="2020-01-01"),
                                     dict(op="set_finances", currency="CNY", values={"savings_budget": "200"})],
                                    expected_version=self.store.get_profile()["version"])
            data = self.app.test_client().get("/api/dashboard").get_json()["data"]
            return data["allocated_monthly"], data["over_budget"]
        self.assertEqual(allocation("1000"), ("100.00", None))
        self.assertEqual(allocation("999"), ("300.00", "100.00"))
        self.assertEqual(allocation("1200"), ("100.00", None))
        self.assertEqual(allocation(None), ("300.00", "100.00"))
        self.store.edit_profile([put(id=f"a{i:02}", saved_amount="12001") for i in range(12)],
                                expected_version=self.store.get_profile()["version"])
        before = self.store.get_profile()
        _, q = self.user_message()
        context = ChatService(self.database).context(q)[1]["content"].split("\n", 1)[1]
        self.assertLessEqual(len(context), 6000)
        sp = json.loads(context)["current_confirmed_sp"]
        self.assertEqual(sp["goal_count"], 14)
        self.assertEqual(sp["allocated_monthly"], "300.00")
        self.assertEqual([g["id"] for g in sp["goals"]], ["phones", "trip"] + [f"a{i:02}" for i in range(8)])
        self.assertEqual(before, self.store.get_profile())

    def archive(self, ops, names=False):
        cid = self.store.create_conversation("规划")["id"]
        chat = ChatService(self.database, model=lambda _: result("请核对"))
        candidates = []
        for i, op in enumerate(ops):
            q = "假设情景" if not op else f"明确修改{i}"
            if names:
                q += op["name"]
            msg = chat.send(cid, q, f"{cid}-{i}")["user_message"]
            if op:
                candidates.append(dict(source_message_id=msg["id"], evidence=q, operations=[op]))
        model = Mock(return_value=result(json.dumps(dict(summary=summary(plans=[dict(text="旅行讨论", message_ids=[msg["id"]])]), candidates=candidates))))
        service = ArchiveService(self.database, model=model)
        bounds = service.status(cid)["next_range"]
        a = service.generate(cid, **bounds)
        self.assertEqual(a["status"], "succeeded")
        self.assertEqual(service.generate(cid, **bounds)["id"], a["id"])
        model.assert_called_once()
        return a

    def test_goal_batch_and_snapshot(self):
        update = dict(op="update_goal", goal_id="trip", name="旅行", values=dict(saved_amount="4500"))
        create = dict(op="create_goal", values=dict(name="留学", currency="USD", monthly_contribution="700"))
        a = self.archive([None, update, create, dict(update, values=dict(target_amount="13000"))])
        self.assertEqual(a["candidate_count"], 3)
        self.assertEqual(self.store.get_profile()["goals"], [GOAL])
        for _ in range(2):
            self.store.confirm_change_batch(a["id"], a["change_ids"])
        profile = self.store.get_profile()
        self.assertEqual(profile["version"], 2)
        self.assertIn(dict(GOAL, saved_amount="4500.00", target_amount="13000.00"), profile["goals"])
        self.assertEqual(self.store.dashboard()["over_budget"], "200.00")

    def test_multiple_goals_need_name_evidence(self):
        self.store.edit_profile([put(id="trip2", name="旅行备用金")], expected_version=1)
        op = dict(op="update_goal", goal_id="trip", name="旅行", values=dict(saved_amount="4500"))
        self.assertEqual(self.archive([op])["candidate_count"], 0)

    def test_clear_one_goal_field_and_reject_duplicate_name(self):
        op = dict(op="update_goal", goal_id="trip", name="旅行", values=dict(saved_amount=None))
        batch = self.archive([op, dict(op="create_goal", values=dict(name="旅行", currency="USD"))])
        self.assertEqual(batch["candidate_count"], 1)
        self.store.confirm_change(batch["change_ids"][0])
        self.assertEqual(self.store.get_profile()["goals"], [dict(GOAL, saved_amount=None)])
        self.assertEqual(self.store.recent_memories()[0]["title"], "规划")

    def test_history_deltas_survive_rejection_later_changes_and_deletion(self):
        update = dict(op="update_goal", goal_id="trip", name="旅行")
        batch = self.archive([dict(update, values=v) for v in [
            dict(saved_amount="4500"), dict(target_amount="13000"), dict(name="假期", target_date=None),
            dict(monthly_contribution="500")]])
        # 归档返回的 ID 按来源标识排序，不能假定与消息序号相同。
        *keep, rejected = sorted(batch["change_ids"], key=lambda uid:
            self.store.get_message(self.store.get_change(uid)["source_message_id"])["sequence"])
        self.store.reject_change(rejected)
        self.store.confirm_change_batch(batch["id"], keep)
        self.assertEqual(self.store.get_profile()["goals"], [dict(GOAL, saved_amount="4500.00",
                         target_amount="13000.00", target_date=None, name="假期")])
        def records():
            rows = self.app.test_client().get("/api/profile-changes").get_json()["data"]
            return {r["id"]: r["display_operations"][0]["fields"] for r in rows}
        expected = records()
        self.assertEqual(expected[keep[0]], {"saved_amount": {"before":"3000.00", "after":"4500.00"}})
        self.assertEqual(expected[keep[1]], {"target_amount": {"before":"12000.00", "after":"13000.00"}})
        self.assertEqual(expected[keep[2]]["target_date"], {"before":"2027-06-01", "after":None})
        self.assertEqual(expected[keep[2]]["name"]["after"], "假期")
        self.assertEqual(expected[rejected]["monthly_contribution"]["after"], "500.00")
        stale = self.archive([dict(update, name="假期", values=dict(saved_amount="5000"))])
        self.store.edit_profile([put(name="又改名")], expected_version=2)
        self.store.edit_profile([{"op":"remove_goal", "id":"trip"}], expected_version=3)
        with self.assertRaises(VersionConflict):
            self.store.confirm_change(stale["change_ids"][0])
        self.assertEqual(self.store.dashboard()["plans"], {})
        current = records()
        self.assertEqual(expected, {k: current[k] for k in expected})
        self.assertEqual(self.store.recent_memories()[0]["title"], "规划")

    def test_different_goals_same_field_and_legacy_snapshot(self):
        self.store.edit_profile([put(id="second", name="耳机")], expected_version=1)
        batch = self.archive([dict(op="update_goal", goal_id=uid, name=name, values=dict(saved_amount="4500"))
                              for uid, name in [("trip", "旅行"), ("second", "耳机")]], names=True)
        self.store.confirm_change_batch(batch["id"], batch["change_ids"])
        self.assertEqual([g["saved_amount"] for g in self.store.get_profile()["goals"]], ["4500.00"] * 2)
        session, msg = self.user_message()
        legacy = self.store.create_change(session["id"], msg["id"], [put()], base_version=3)
        view = next(r for r in self.store.change_views() if r["id"] == legacy["id"])
        self.assertEqual(view["display_operations"][0]["op"], "goal_snapshot")

    def test_memory_pages_stable_ties_and_recent_processing(self):
        client = self.app.test_client()
        def pages(kind, expected):
            path = "/api/memories/" + kind
            query, ids = {}, []
            while True:
                data = client.get(path, query_string=query).get_json()["data"]
                self.assertLessEqual(len(data["items"]), 12)
                ids.extend(r["id"] for r in data["items"])
                self.assertLessEqual(len(ids), len(expected))
                query = data["next"]
                if not query:
                    break
                self.assertEqual(len(data["items"]), 12)
            self.assertEqual(ids, expected)
        changes, summaries = [], []
        with patch("app.db.now", return_value="2026-10-01T00:00:00.000000Z"), db.connection(self.database, write=True) as conn:
            store = Store(self.database, _connection=conn)
            cid = store.create_conversation("历史")["id"]
            for i in range(26):
                msg = store.add_message(cid, "user", str(i))["id"]
                summaries.append(store.save_summary(cid, msg, msg, summary(plans=[str(i)]))["id"])
                changes.append(store.create_change(cid, msg, [dict(op="set_risk", value="high")], base_version=1)["id"])
        with patch("app.db.now", return_value="2026-11-01T00:00:00.000000Z"):
            self.store.reject_change(changes[0])
        pages("changes", [changes[0]] + sorted(changes[1:], reverse=True))
        pages("summaries", sorted(summaries, reverse=True))
        source = client.get("/api/memories/summaries/" + summaries[2] + "/messages").get_json()["data"]
        self.assertEqual(source, [{"sequence":3, "content":"2"}])
        self.assertEqual(client.get("/api/memories/changes?before=x").status_code, 400)

    def test_memory_empty_and_exact_page(self):
        for count in (0, 12):
            for kind in ("changes", "summaries"):
                data = self.store.memory_page(kind)
                self.assertIsNone(data["next"])
                self.assertEqual(len(data["items"]), count)
            if count == 0:
                for i in range(12):
                    row = self.candidate()
                    msg = row["source_message_id"]
                    self.store.save_summary(row["conversation_id"], msg, msg, summary(plans=[str(i)]))

    def test_bad_candidates_and_conflict(self):
        op = dict(op="update_goal", goal_id="trip", name="旅行", values=dict(saved_amount="4500"))
        a = self.archive([dict(op, goal_id="unknown"), dict(op, name="其他"),
                          dict(op, values=dict(currency="USD")), dict(op, values=dict(saved_amount="0.001")),
                          dict(op, values=dict(target_date="2027-02-30")), dict(op, values=dict(id="forged")),
                          op, dict(op, values=dict(saved_amount="4800"))])
        self.assertEqual(a["candidate_count"], 2)
        with self.assertRaises(InvalidState):
            self.store.confirm_change_batch(a["id"], a["change_ids"])
        self.assertEqual(self.store.get_profile()["goals"], [GOAL])
        self.assertEqual(len(self.store.list_changes("pending")), 2)
        self.store.edit_profile([put(id="trip2")], expected_version=1)
        with self.assertRaises(VersionConflict):
            self.store.confirm_change(a["change_ids"][0])
        self.assertEqual(len(self.store.get_profile()["goals"]), 2)
