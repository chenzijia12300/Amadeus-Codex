"""Per-call telemetry. Never collect user text, tool arguments or reasoning."""
import asyncio
import contextlib
from contextvars import ContextVar
from datetime import datetime
import time

_current = ContextVar("codex_activity", default=None)
COUNTS = ("inputTokens", "cachedInputTokens", "outputTokens", "reasoningOutputTokens", "totalTokens")
STAGES = {
    "reasoning": "正在思考", "webSearch": "正在搜索网页",
    "commandExecution": "正在执行命令", "fileChange": "正在更新文件",
    "mcpToolCall": "正在调用工具", "dynamicToolCall": "正在调用工具",
    "imageView": "正在查看图片", "plan": "正在制定计划",
}


class Activity:
    def __init__(self, studio, kind, notify, session):
        self.studio = studio
        self.session = session or studio.get("session")
        self.revision = studio.generation
        self.notify = notify
        self.start = time.monotonic()
        self.info = {"kind": kind, "started": time.time(), "tools": 0}
        self.stage = None
        self.binding = None
        self.full_access = False
        self.baseline = {}
        self.cumulative = None
        self.mid_compaction = False
        self.persist = kind in ("chat", "work") and studio.get("codex_history", True)
        self.recorded = self.failed = False

    @property
    def binding_key(self):
        # Keep different authorities on different native threads. Switching
        # back to chat must never resume a thread with a write-capable shell.
        return self.session + ":computer" if self.full_access else self.session

    def set_baseline(self, values):
        counts = {k: v for k, v in (values or {}).items()
                  if k in COUNTS and type(v) is int and v >= 0}
        if "totalTokens" in counts:
            self.baseline = counts

    def snapshot(self, status):
        return dict(self.info, status=status, seconds=round(time.monotonic()-self.start, 2))

    async def progress(self, stage, *, refresh=False):
        changed = stage != self.stage
        self.stage = stage
        if self.notify and self.revision == self.studio.generation and (changed or refresh):
            await self.notify("progress", stage=stage, activity=self.snapshot("running"))

    async def event(self, method, params):
        if method == "thread/tokenUsage/updated":
            # Totals cover the entire thread, including repeated tool calls.
            # Always subtract the same pre-turn baseline, never a prior notification.
            data = params.get("tokenUsage") or {}
            def counters(field):
                values = data.get(field) or {}
                return {k: values[k] for k in COUNTS if type(values.get(k)) is int and values[k] >= 0}
            total, last = counters("total"), counters("last")
            if "totalTokens" in total:
                if total == self.baseline:
                    return
                self.cumulative = total
                delta = {k: v - self.baseline.get(k, 0) for k, v in total.items()}
                # Some servers start a fresh counter after a process restart.
                if any(v < 0 for v in delta.values()) or delta["totalTokens"] < last.get("totalTokens", 0):
                    delta = total
                if self.binding and self.binding.get("through") and not self.baseline and last:
                    delta = last
                self.info["usage"] = delta
                window = data.get("modelContextWindow")
                if type(window) is int and window > 0 and "totalTokens" in last:
                    self.info["context"] = {"used": last["totalTokens"], "limit": window}
                await self.progress(self.stage or "正在处理", refresh=True)
        elif method == "item/started":
            item = params["item"]
            kind = item.get("type")
            if kind == "contextCompaction":
                self.mid_compaction = True
                self.info["compacted"] = True
                await self.progress("正在压缩对话上下文")
            elif kind == "agentMessage":
                await self.progress("正在生成回答" if item.get("phase") == "final_answer" else "正在处理")
            elif kind in STAGES:
                if kind not in ("reasoning", "plan"):
                    self.info["tools"] += 1
                await self.progress(STAGES[kind], refresh=True)
        elif method == "item/completed" and params["item"].get("type") in STAGES:
            await self.progress("正在整理结果")


def current():
    return _current.get()


def result():
    activity = current()
    if activity and activity.info.get("model"):
        return activity.snapshot("done")


@contextlib.contextmanager
def track(studio, kind, notify=None, session=None):
    activity = Activity(studio, kind, notify, session)
    token = _current.set(activity)
    status = "interrupted"
    try:
        yield activity
        if activity.failed:
            status = "failed"
        elif kind == "memory":
            status = "done"
    except asyncio.CancelledError:
        raise
    except Exception:
        status = "failed"
        raise
    finally:
        _current.reset(token)
        if (not activity.recorded and activity.info.get("model")
                and activity.revision == studio.generation):
            studio.record_run(activity.snapshot(status), activity.session)


def thread_name(kind):
    label = {"work": "任务", "computer": "电脑"}.get(kind, "对话")
    return f"Amadeus · {label} · {datetime.now():%m-%d %H:%M:%S}"
