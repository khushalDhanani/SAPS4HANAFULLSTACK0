"""FastAPI server for the SAP S/4HANA MM LangGraph Sidecar."""

from __future__ import annotations

import hmac
import os
from contextlib import asynccontextmanager
from typing import Any

import httpx
from fastapi import FastAPI, Header, HTTPException
from langchain_core.messages import HumanMessage
from pydantic import BaseModel, Field

from .graph import build_default_llm, create_mm_graph, scrub_text

_CHECKPOINTER_CTX = None
_CHECKPOINTER = None


def verify_internal_token(provided: str | None) -> None:
    expected = os.getenv("AGENT_INTERNAL_TOKEN", "").strip()
    if not expected or not provided or not hmac.compare_digest(provided.strip(), expected):
        raise HTTPException(status_code=401, detail="Unauthorized internal agent request")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _CHECKPOINTER_CTX, _CHECKPOINTER
    pg_uri = os.getenv("LANGGRAPH_POSTGRES_URI", "").strip()
    if pg_uri:
        from langgraph.checkpoint.postgres import PostgresSaver

        _CHECKPOINTER_CTX = PostgresSaver.from_conn_string(pg_uri)
        _CHECKPOINTER = _CHECKPOINTER_CTX.__enter__()
        _CHECKPOINTER.setup()
    yield
    if _CHECKPOINTER_CTX is not None:
        _CHECKPOINTER_CTX.__exit__(None, None, None)
        _CHECKPOINTER_CTX = None
        _CHECKPOINTER = None


app = FastAPI(title="SAP S/4HANA MM LangGraph Sidecar", version="0.1.0", lifespan=lifespan)


class TurnRequest(BaseModel):
    sessionId: str = Field(min_length=1, max_length=120)
    message: str = Field(min_length=1, max_length=8000)
    model: str | None = None
    turnToken: str = Field(min_length=1, max_length=512)


@app.get("/health")
def health() -> dict[str, Any]:
    return {"status": "UP", "checkpointer": "postgres" if _CHECKPOINTER is not None else "memory"}


@app.post("/v1/turns")
def run_turn(
    req: TurnRequest,
    x_agent_internal_token: str | None = Header(default=None),
) -> dict[str, Any]:
    verify_internal_token(x_agent_internal_token)

    cap_base = os.getenv("CAP_INTERNAL_URL", "http://backend:4004").rstrip("/")
    internal_token = os.getenv("AGENT_INTERNAL_TOKEN", "").strip()
    timeout_s = float(os.getenv("AI_TIMEOUT_MS", "60000")) / 1000.0

    def llm_caller(messages, model_name):
        chosen_model, llm = build_default_llm(model_name)
        resp = llm.invoke(messages)
        usage = getattr(resp, "usage_metadata", None) or {}
        return {
            "content": resp.content if isinstance(resp.content, str) else str(resp.content),
            "model": chosen_model,
            "prompt_tokens": usage.get("input_tokens", 0),
            "completion_tokens": usage.get("output_tokens", 0),
        }

    def tool_caller(tool_name: str, args: dict[str, Any]) -> dict[str, Any]:
        with httpx.Client(timeout=timeout_s) as client:
            r = client.post(
                f"{cap_base}/ai/agent/internal/tool",
                headers={"X-Agent-Internal-Token": internal_token},
                json={"turnToken": req.turnToken, "tool": tool_name, "args": args},
            )
            r.raise_for_status()
            return r.json()

    graph = create_mm_graph(llm_caller=llm_caller, tool_caller=tool_caller, checkpointer=_CHECKPOINTER)
    out = graph.invoke(
        {
            "messages": [HumanMessage(content=scrub_text(req.message))],
            "step_count": 0,
            "tool_calls": [],
            "proposal": None,
            "answer": "",
            "model": req.model or "",
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "next_action": "",
        },
        config={"configurable": {"thread_id": req.sessionId}, "recursion_limit": 12},
    )
    return {
        "answer": out.get("answer", ""),
        "toolCalls": out.get("tool_calls", []),
        "proposal": out.get("proposal"),
        "model": out.get("model") or req.model or "",
        "promptTokens": out.get("prompt_tokens", 0),
        "completionTokens": out.get("completion_tokens", 0),
    }
