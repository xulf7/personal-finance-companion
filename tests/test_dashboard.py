"""总览仅展示已确认快照，模型、行情和归档均不由读取触发。"""

from unittest.mock import patch

from app.archive import ArchiveService
from app.chat import ChatService
from app.demo import budget
from app.llm import CheckResult
from test_archive import completion
from test_storage import StorageCase


class DashboardTests(StorageCase):
    def setUp(self):
        super().setUp()
        self.initialize()
        self.client = self.app.test_client()

    def snapshot(self):
        result = self.client.get("/api/dashboard")
        self.assertEqual(result.status_code, 200)
        return result.json["data"]

    def save(self, **values):
        profile = self.store.get_profile()
        response = self.client.patch("/api/profile", json={
            "expected_version": profile["version"],
            "changes": [{"op": "set_finances", "currency": "CNY", "values": values}],
        })
        self.assertEqual(response.status_code, 200)
        return self.snapshot()

    def test_unknown_zero_deficit_and_decimal_precision(self):
        self.assertIsNone(self.snapshot()["monthly_balance"])
        self.assertIsNone(self.save(income="0")["monthly_balance"])
        self.assertIsNone(self.save(income=None, expenses="1")["monthly_balance"])
        self.assertEqual(self.save(income="0")["monthly_balance"], "-1.00")
        self.assertEqual(self.save(expenses="0")["monthly_balance"], "0.00")
        data = self.save(income="999999999999999999.99", expenses="0.01",
                         savings_budget="0.10", investment_budget="0.20")
        self.assertEqual(data["monthly_balance"], "999999999999999999.98")
        self.assertEqual(data["budget_total"], "0.30")
        self.assertEqual(data["savings_percent"], "33.33")
        data = self.save(savings_budget="0", investment_budget="0")
        self.assertEqual(data["budget_total"], "0.00")
        self.assertIsNone(data["savings_percent"])
        self.assertIsNone(self.save(savings_budget=None)["budget_total"])

    def test_independent_goal_and_holding_currencies_no_estimates(self):
        self.assertEqual(self.snapshot()["profile"]["goals"], [])
        profile = self.store.edit_profile([
            *budget("500"),
            {"op": "set_goal", "goal": {"id": "g", "name": "旅行", "target_amount": None,
                                        "currency": "USD", "target_date": None}},
            {"op": "set_holding", "holding": {"id": "h", "asset_code": "样例", "currency": "HKD",
                                              "quantity": None, "unit_cost": None}},
        ], expected_version=0)
        self.assertEqual(self.snapshot()["profile"], profile)
        self.assertIsNone(self.snapshot()["budget_total"])

    def test_snapshot_after_archive_rejection_and_confirmation(self):
        self.store.edit_profile(budget("800"), expected_version=0)
        for action in ("reject", "confirm"):
            cid = self.store.create_conversation("虚构预算")["id"]
            chat = ChatService(self.database, model=lambda _: CheckResult("请核对", "fake", None))
            chat.send(cid, "把投资预算调到900元", action)
            archive = ArchiveService(self.database, model=lambda batch: completion(batch, candidate=True))
            change_id, = archive.generate(cid)["change_ids"]
            data = self.snapshot()
            self.assertEqual(data["pending_count"], 1)
            self.assertEqual(data["profile"]["investment_budget"], "800.00")
            result = self.client.post(f"/api/profile-changes/{change_id}/{action}", json={})
            self.assertEqual(result.status_code, 200)
            data = self.snapshot()
            self.assertEqual(data["pending_count"], 0)
            self.assertEqual(data["profile"]["investment_budget"], "800.00" if action == "reject" else "900.00")

    def test_navigation_reads_local_data_only(self):
        before = self.database.read_bytes()
        with patch("app.llm.load_config") as config, patch("app.md.MDService.query") as query, \
                patch.object(ArchiveService, "generate") as archive:
            for path in ("/", "/api/dashboard", "/api/profile", "/api/conversations", "/api/profile-changes",
                         "/api/market/assets", "/api/overview", "/health"):
                self.assertEqual(self.client.get(path).status_code, 200)
            config.assert_not_called()
            query.assert_not_called()
            archive.assert_not_called()
        self.assertEqual(before, self.database.read_bytes())
