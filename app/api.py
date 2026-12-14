"""薄 HTTP 适配层：结构校验和响应组织，业务规则留在已有服务。"""

import json

from flask import Blueprint, Response, current_app, jsonify, request
from werkzeug.exceptions import HTTPException

from .errors import (
    InitializationRequired, InvalidState, NotFound, SchemaError, StorageError,
    ValidationError, VersionConflict,
)
from .md import MDService
from .chat import ChatService, ChatSaveError
from .archive import ArchiveService, ArchiveSaveError
from .storage import Store
from .validation import exact_keys

api = Blueprint("api", __name__, url_prefix="/api")


def store():
    return Store.from_app(current_app)


def market():
    return MDService.from_app(current_app)


def body(*keys):
    if not request.is_json:
        raise ValidationError("写入请求必须使用 application/json")
    value = request.get_json()
    exact_keys(value, keys, "请求")
    return value


def response(data, status=200):
    return jsonify(data=data), status


def error(code, message, status):
    return jsonify(error={"code": code, "message": message}), status


@api.errorhandler(Exception)
def api_error(exc):
    for kind, code, status in (
        (ValidationError, "invalid_input", 400), (NotFound, "not_found", 404),
        (VersionConflict, "version_conflict", 409), (InvalidState, "invalid_state", 409),
    ):
        if isinstance(exc, kind):
            return error(code, str(exc), status)
    if isinstance(exc, InitializationRequired):
        return error("database_not_ready", "数据库尚未初始化或需要升级，请在项目目录执行 python -m flask --app app:create_app init-db。", 503)
    if isinstance(exc, SchemaError):
        return error("database_schema_error", "数据库结构或版本无法识别，请保留数据并联系维护者检查，不要删库重建。", 503)
    if isinstance(exc, (ChatSaveError, ArchiveSaveError)):
        return error("archive_storage_failed" if isinstance(exc, ArchiveSaveError) else "chat_storage_failed", str(exc), 503)
    if isinstance(exc, StorageError):
        return error("storage_unavailable", "存储暂不可用，请联系维护者检查。", 503)
    if isinstance(exc, HTTPException):
        return http_error(exc)
    current_app.logger.exception("业务 API 执行失败")
    return error("internal_error", "操作未完成，请稍后重试或联系维护者。", 500)


def http_error(exc):
    """路由匹配阶段的 /api 404/405 也返回 JSON。"""
    if request.path != "/api" and not request.path.startswith("/api/"):
        return exc
    messages = {
        400: ("invalid_json", "请求不是有效的 JSON，请检查输入。"),
        404: ("not_found", "接口或对象不存在。"),
        405: ("method_not_allowed", "该接口不支持此请求方法。"),
        413: ("request_too_large", "请求内容过长。"),
    }
    code, message = messages.get(exc.code, ("http_error", "请求未完成。"))
    return error(code, message, exc.code or 500)


@api.after_request
def private_response(result):
    result.headers["Cache-Control"] = "no-store"
    return result


@api.get("/dashboard")
def dashboard():
    return response(store().dashboard())


@api.get("/profile")
def get_profile():
    return response(store().get_profile())


@api.patch("/profile")
def edit_profile():
    value = body("expected_version", "changes")
    return response(store().edit_profile(value["changes"], expected_version=value["expected_version"]))


@api.get("/conversations")
def conversations():
    return response(store().list_conversations())


@api.post("/conversations")
def create_conversation():
    value = body("title")
    return response(store().create_conversation(value["title"]), 201)


@api.get("/conversations/<conversation_id>/messages")
def messages(conversation_id):
    return response(store().list_messages(conversation_id))


@api.post("/conversations/<conversation_id>/messages")
def create_message(conversation_id):
    value = body("content")
    return response(store().add_message(conversation_id, "user", value["content"]), 201)


@api.get("/conversations/<conversation_id>/chat")
def chat_history(conversation_id):
    return response(ChatService.from_app(current_app).history(conversation_id))


@api.post("/conversations/<conversation_id>/chat")
def chat_send(conversation_id):
    value = body("content", "request_id")
    return response(ChatService.from_app(current_app).send(conversation_id, value["content"], value["request_id"]))


@api.post("/conversations/<conversation_id>/chat/<request_id>/retry")
def chat_retry(conversation_id, request_id):
    body()
    return response(ChatService.from_app(current_app).retry(conversation_id, request_id))


@api.post("/conversations/<conversation_id>/chat/stream")
def chat_stream(conversation_id):
    value = body("content", "request_id")
    events = ChatService.from_app(current_app).stream(conversation_id, value["content"], value["request_id"])

    def generate():
        try:
            for event in events:
                yield "data: " + json.dumps(event, ensure_ascii=False, separators=(",", ":")) + "\n\n"
        except ChatSaveError as exc:
            payload = {"type": "error", "code": "chat_storage_failed", "message": str(exc)}
            yield "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"
        except Exception:
            payload = {"type": "error", "code": "stream_failed", "message": "流式连接未完成；请重新读取会话确认原问题状态，不要直接重复发送。"}
            yield "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"

    result = Response(generate(), mimetype="text/event-stream", headers={
        "Cache-Control": "no-store", "X-Accel-Buffering": "no"
    })
    result.call_on_close(events.close)
    return result


@api.get("/conversations/<conversation_id>/summaries")
def summaries(conversation_id):
    return response(store().list_summaries(conversation_id))


@api.get("/conversations/<conversation_id>/archive")
def archive_status(conversation_id):
    return response(ArchiveService.from_app(current_app).status(conversation_id))


@api.post("/conversations/<conversation_id>/archive")
def archive_generate(conversation_id):
    value = body("first_sequence", "last_sequence")
    if any(type(value[key]) is not int for key in value):
        raise ValidationError("归档范围须为正整数消息序号")
    return response(ArchiveService.from_app(current_app).generate(conversation_id, **value))


@api.post("/conversations/<conversation_id>/archive/<archive_id>/retry")
def archive_retry(conversation_id, archive_id):
    body()
    return response(ArchiveService.from_app(current_app).generate(conversation_id, retry_id=archive_id))


@api.get("/memories")
def recent_memories():
    return response(store().recent_memories())


@api.get("/overview")
def overview():
    return response(store().get_overview())


@api.get("/profile-changes")
def changes():
    return response(store().change_views())


@api.get("/memories/<kind>")
def memory_page(kind):
    if request.args:
        if set(request.args) != {"before", "last_id"} or any(len(request.args.getlist(k)) != 1 for k in request.args):
            raise ValidationError("请使用完整分页游标")
    return response(store().memory_page(kind, request.args.get("before"), request.args.get("last_id")))


@api.get("/memories/summaries/<summary_id>/messages")
def summary_messages(summary_id):
    return response(store().summary_messages(summary_id))


@api.post("/profile-changes/<change_id>/confirm")
def confirm_change(change_id):
    body()
    return response(store().confirm_change(change_id))


@api.post("/profile-changes/<change_id>/reject")
def reject_change(change_id):
    body()
    return response(store().reject_change(change_id))


@api.post("/profile-change-batches/<archive_id>/confirm")
def confirm_change_batch(archive_id):
    value = body('change_ids')
    return response(store().confirm_change_batch(archive_id, value['change_ids']))


@api.get("/market/assets")
def assets():
    return response(market().list_assets())


def market_result(value):
    # 提供器异常可能包含外部接口详情，浏览器只显示安全的中文提示。
    if value["error"] and value["error"]["code"] == "provider_error":
        value = {**value, "error": {"code": "provider_error", "message": "行情获取失败；已保留可用缓存，可稍后手动重试。"}}
    return response(value)


@api.post("/market/search")
def market_search():
    value = body("query", "kind")
    return response(market().search(value["query"], value["kind"]))


@api.post("/market/history")
def market_history():
    value = body("asset_id", "metric", "days", "refresh")
    return market_result(market().history(value["asset_id"], value["metric"], value["days"],
                                          refresh=value["refresh"]))


@api.get("/market/cache")
def cache():
    keys = ("asset_id", "metric")
    if set(request.args) != set(keys) or any(len(request.args.getlist(k)) != 1 for k in keys):
        raise ValidationError("查询须且仅须包含一个完整 asset_id 和一个 metric")
    return market_result(market().read_cache(request.args["asset_id"], request.args["metric"]))


@api.post("/market/refresh")
def refresh():
    value = body("asset_id", "metric")
    return market_result(market().refresh(value["asset_id"], value["metric"]))
