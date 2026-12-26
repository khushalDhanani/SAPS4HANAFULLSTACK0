"""Unit tests for the SAP S/4HANA MM LangGraph sidecar."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.graph import create_mm_graph, parse_agent_output, scrub_text  # noqa: E402
from app.main import verify_internal_token  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from langchain_core.messages import HumanMessage  # noqa: E402


def test_parse_and_scrub():
    assert parse_agent_output('{"type":"answer","content":"ok"}') == {"type": "answer", "content": "ok"}
    assert parse_agent_output('```json\n{"type":"tool_call","tool":"list_purchase_orders","args":{}}\n```')["tool"] == "list_purchase_orders"
    assert parse_agent_output("plain text") == {"type": "answer", "content": "plain text"}
    assert "[REDACTED_EMAIL]" in scrub_text("Contact user@example.invalid")
    assert "[REDACTED_CREDENTIAL]" in scrub_text("Bearer secretToken12345")


def test_graph_tool_call_then_answer():
    responses = iter([
        {"content": json.dumps({"type": "tool_call", "tool": "list_purchase_orders", "args": {"top": 2}}), "model": "gpt-4o", "prompt_tokens": 10, "completion_tokens": 5},
        {"content": json.dumps({"type": "answer", "content": "Found PO 4500000001."}), "model": "gpt-4o", "prompt_tokens": 15, "completion_tokens": 7},
    ])
    tool_calls_seen = []

    def fake_llm(_msgs, _model):
        return next(responses)

    def fake_tool(name, args):
        tool_calls_seen.append((name, args))
        return {"count": 1, "items": [{"PurchaseOrder": "4500000001"}]}

    graph = create_mm_graph(llm_caller=fake_llm, tool_caller=fake_tool)
    out = graph.invoke({
        "messages": [HumanMessage(content="Show latest 2 POs")],
        "step_count": 0,
        "tool_calls": [],
        "proposal": None,
        "answer": "",
        "model": "",
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "next_action": "",
    })
    assert out["answer"] == "Found PO 4500000001."
    assert len(tool_calls_seen) == 1
    assert out["prompt_tokens"] == 25
    assert out["completion_tokens"] == 12


def test_graph_emits_proposal_without_executing_write():
    def fake_llm(_msgs, _model):
        return {
            "content": json.dumps({
                "type": "proposal",
                "action": "MM_PO_CREATE",
                "summary": "Create PO for MAT-1",
                "payload": {"header": {"Supplier": "1000"}, "items": []},
            }),
            "model": "gpt-4o",
            "prompt_tokens": 5,
            "completion_tokens": 5,
        }

    graph = create_mm_graph(llm_caller=fake_llm, tool_caller=lambda _n, _a: {})
    out = graph.invoke({
        "messages": [HumanMessage(content="Create PO")],
        "step_count": 0,
        "tool_calls": [],
        "proposal": None,
        "answer": "",
        "model": "",
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "next_action": "",
    })
    assert out["proposal"]["action"] == "MM_PO_CREATE"
    assert "Approve" in out["answer"]


def test_verify_internal_token(monkeypatch):
    monkeypatch.setenv("AGENT_INTERNAL_TOKEN", "placeholder-token-123")
    verify_internal_token("placeholder-token-123")
    with pytest.raises(HTTPException) as exc:
        verify_internal_token("wrong-token")
    assert exc.value.status_code == 401
