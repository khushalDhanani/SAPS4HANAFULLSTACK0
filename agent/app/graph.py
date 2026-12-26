"""LangGraph StateGraph for the SAP S/4HANA MM Procurement Agent."""

from __future__ import annotations

import json
import os
import re
from typing import Annotated, Any, Callable, TypedDict

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langgraph.graph import END, StateGraph
from langgraph.graph.message import add_messages

MAX_TOOL_STEPS = 5

EMAIL_RE = re.compile(r"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}", re.I)
PHONE_RE = re.compile(r"(?:\+\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4})|(?:\(\d{3}\)\s*\d{3}[\s.-]?\d{4})")
IBAN_RE = re.compile(r"\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b")
CREDENTIAL_RE = re.compile(r"(?:Bearer\s+[A-Za-z0-9\-._~+/]+=*)|(?:Basic\s+[A-Za-z0-9+/]+=*)|(?:nvapi-[A-Za-z0-9\-_]{20,})|(?:sk-[A-Za-z0-9\-_]{20,})", re.I)

SYSTEM_PROMPT = """You are the SAP S/4HANA MM Procurement Agent inside SAPS4HANAFULLSTACK0.
Rules:
1. Never invent SAP document numbers, prices, suppliers, or statuses. Use tools to verify.
2. Never execute writes directly. To create a Purchase Order, first gather verified supplier/material data, then return a proposal JSON for Human-in-the-Loop approval.
3. Respond ONLY with a single valid JSON object matching one of these three shapes:
   - Tool call: {"type":"tool_call","tool":"<tool_name>","args":{...}}
   - Write proposal: {"type":"proposal","action":"MM_PO_CREATE","summary":"<short human summary>","payload":{"header":{...},"items":[...]}}
   - Final answer: {"type":"answer","content":"<clear markdown answer>"}
Available read-only tools:
- list_purchase_orders: List Purchase Orders. Args: { supplier?, companyCode?, purchasingOrg?, status?, top? }
- get_purchase_order: Get Purchase Order header and line items. Args: { purchaseOrder }
- get_supplier_defaults: Get supplier defaults (currency, payment terms, incoterms). Args: { supplier, companyCode?, purchasingOrg? }
- search_materials: Search materials by code or name. Args: { query, plant?, top? }
- search_suppliers: Search suppliers by ID or name. Args: { query, top? }"""


def scrub_text(value: str) -> str:
    text = str(value or "")
    text = CREDENTIAL_RE.sub("[REDACTED_CREDENTIAL]", text)
    text = EMAIL_RE.sub("[REDACTED_EMAIL]", text)
    text = PHONE_RE.sub("[REDACTED_PHONE]", text)
    return IBAN_RE.sub("[REDACTED_IBAN]", text)


def parse_agent_output(raw_text: str) -> dict[str, Any]:
    text = str(raw_text or "").strip()
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.I)
    candidate = fenced.group(1).strip() if fenced else text
    try:
        parsed = json.loads(candidate)
        if isinstance(parsed, dict) and isinstance(parsed.get("type"), str):
            return parsed
    except Exception:
        pass
    decoder = json.JSONDecoder()
    start = candidate.find("{")
    if start != -1:
        try:
            parsed, _ = decoder.raw_decode(candidate, start)
            if isinstance(parsed, dict) and isinstance(parsed.get("type"), str):
                return parsed
        except Exception:
            pass
    return {"type": "answer", "content": text}


class AgentState(TypedDict):
    messages: Annotated[list[BaseMessage], add_messages]
    step_count: int
    tool_calls: list[dict[str, str]]
    proposal: dict[str, Any] | None
    answer: str
    model: str
    prompt_tokens: int
    completion_tokens: int
    next_action: str


def build_default_llm(model: str | None = None):
    provider = os.getenv("AI_PROVIDER", "").strip().lower()
    if provider == "nvidia":
        from langchain_openai import ChatOpenAI

        api_key = os.getenv("NVIDIA_API_KEY", "").strip()
        if not api_key:
            raise RuntimeError("NVIDIA_API_KEY is missing")
        chosen = model or os.getenv("NVIDIA_MODEL", "meta/llama-3.2-11b-vision-instruct").strip()
        return chosen, ChatOpenAI(
            model=chosen,
            api_key=api_key,
            base_url=os.getenv("NVIDIA_BASE_URL", "https://integrate.api.nvidia.com/v1").strip(),
            temperature=float(os.getenv("AI_TEMPERATURE", "0.2")),
            max_tokens=int(os.getenv("AI_MAX_TOKENS", "4096")),
            timeout=float(os.getenv("AI_TIMEOUT_MS", "60000")) / 1000.0,
        )
    if provider == "sap":
        try:
            from gen_ai_hub.proxy.langchain.openai import ChatOpenAI as SapChatOpenAI
        except ImportError as exc:
            raise RuntimeError("AI_PROVIDER=sap requires the 'sap' optional dependency (generative-ai-hub-sdk)") from exc

        chosen = model or os.getenv("AI_SAP_MODEL", "gpt-4o").strip()
        return chosen, SapChatOpenAI(
            proxy_model_name=chosen,
            temperature=float(os.getenv("AI_TEMPERATURE", "0.2")),
            max_tokens=int(os.getenv("AI_MAX_TOKENS", "4096")),
        )
    raise RuntimeError("AI_PROVIDER must be set to sap or nvidia")


def create_mm_graph(
    llm_caller: Callable[[list[BaseMessage], str | None], dict[str, Any]],
    tool_caller: Callable[[str, dict[str, Any]], dict[str, Any]],
    checkpointer: Any = None,
):
    """Build and compile the bounded MM LangGraph StateGraph."""

    def agent_node(state: AgentState) -> dict[str, Any]:
        if state.get("step_count", 0) >= MAX_TOOL_STEPS:
            return {
                "answer": "Reached maximum reasoning steps without a final answer. Please narrow your request.",
                "proposal": None,
                "next_action": "end",
            }

        msgs = [SystemMessage(content=SYSTEM_PROMPT), *state["messages"]]
        result = llm_caller(msgs, state.get("model") or None)
        raw_content = str(result.get("content", ""))
        parsed = parse_agent_output(raw_content)

        p_tok = state.get("prompt_tokens", 0) + int(result.get("prompt_tokens") or 0)
        c_tok = state.get("completion_tokens", 0) + int(result.get("completion_tokens") or 0)
        used_model = str(result.get("model") or state.get("model") or "")

        if parsed.get("type") == "tool_call" and parsed.get("tool"):
            return {
                "messages": [AIMessage(content=json.dumps(parsed))],
                "step_count": state.get("step_count", 0) + 1,
                "model": used_model,
                "prompt_tokens": p_tok,
                "completion_tokens": c_tok,
                "next_action": "tools",
            }

        if parsed.get("type") == "proposal" and parsed.get("action") == "MM_PO_CREATE":
            summary = scrub_text(str(parsed.get("summary") or "Create Purchase Order"))[:500]
            return {
                "messages": [AIMessage(content=summary)],
                "proposal": {
                    "action": "MM_PO_CREATE",
                    "summary": summary,
                    "payload": parsed.get("payload") or {},
                },
                "answer": f"Created Purchase Order proposal for your approval:\n\n**{summary}**\n\nReview and click **Approve** to submit to SAP S/4HANA, or **Reject** to cancel.",
                "model": used_model,
                "prompt_tokens": p_tok,
                "completion_tokens": c_tok,
                "next_action": "end",
            }

        answer = scrub_text(str(parsed.get("content") or raw_content))
        return {
            "messages": [AIMessage(content=answer)],
            "proposal": None,
            "answer": answer,
            "model": used_model,
            "prompt_tokens": p_tok,
            "completion_tokens": c_tok,
            "next_action": "end",
        }

    def tools_node(state: AgentState) -> dict[str, Any]:
        last = state["messages"][-1]
        parsed = parse_agent_output(str(last.content))
        tool_name = str(parsed.get("tool") or "")
        args = parsed.get("args") if isinstance(parsed.get("args"), dict) else {}

        try:
            tool_res = tool_caller(tool_name, args)
        except Exception as exc:
            tool_res = {"error": scrub_text(str(exc))}

        result_json = scrub_text(json.dumps(tool_res))
        calls = [*state.get("tool_calls", []), {"tool": tool_name, "args": json.dumps(args)}]
        return {
            "messages": [HumanMessage(content=f'Tool "{tool_name}" returned:\n{result_json}\nContinue.')],
            "tool_calls": calls,
        }

    def route_after_agent(state: AgentState) -> str:
        return "tools" if state.get("next_action") == "tools" else END

    workflow = StateGraph(AgentState)
    workflow.add_node("agent", agent_node)
    workflow.add_node("tools", tools_node)
    workflow.set_entry_point("agent")
    workflow.add_conditional_edges("agent", route_after_agent, {"tools": "tools", END: END})
    workflow.add_edge("tools", "agent")
    return workflow.compile(checkpointer=checkpointer)
