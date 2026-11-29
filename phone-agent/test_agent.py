"""Quick checks that run without any API keys:  python -m pytest -q"""

import os

os.environ.setdefault("DEEPGRAM_API_KEY", "test")
os.environ.setdefault("ANTHROPIC_API_KEY", "test")
os.environ.setdefault("PHONE_SECRET", "test-secret")

import httpx  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import volcano_tools  # noqa: E402
from app import app  # noqa: E402


def test_health():
    assert TestClient(app).get("/health").json() == {"ok": True}


def test_texml_points_telnyx_at_our_websocket():
    r = TestClient(app).post("/telnyx/texml", headers={"host": "phone.example.com"})
    assert r.status_code == 200
    assert 'url="wss://phone.example.com/ws"' in r.text
    assert 'bidirectionalMode="rtp"' in r.text


def test_tool_schemas_have_the_three_tools():
    assert [t["name"] for t in volcano_tools.TOOL_SCHEMAS] == ["get_menu", "place_order", "end_call"]
    place = volcano_tools.TOOL_SCHEMAS[1]
    assert set(place["required"]) == {"customer_name", "payment", "items"}


@pytest.mark.asyncio
async def test_call_site_tool_sends_secret_and_returns_result(monkeypatch):
    seen = {}

    def handler(request: httpx.Request):
        seen["headers"] = request.headers
        seen["json"] = request.read()
        return httpx.Response(200, json={"results": [{"toolCallId": "direct", "result": "OPEN. menu text"}]})

    real_client = httpx.AsyncClient

    def fake_client(**kw):
        return real_client(transport=httpx.MockTransport(handler), **kw)

    monkeypatch.setattr(volcano_tools.httpx, "AsyncClient", fake_client)
    out = await volcano_tools.call_site_tool("get_menu", {}, caller_number="+59995551234")
    assert out == "OPEN. menu text"
    assert seen["headers"]["x-phone-secret"] == "test-secret"
    assert b'"tool": "get_menu"' in seen["json"] or b'"tool":"get_menu"' in seen["json"]
    assert b"+59995551234" in seen["json"]


@pytest.mark.asyncio
async def test_call_site_tool_failure_is_a_sentence(monkeypatch):
    def handler(request):
        return httpx.Response(500, text="boom")

    real_client = httpx.AsyncClient
    monkeypatch.setattr(volcano_tools.httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw))
    out = await volcano_tools.call_site_tool("place_order", {"items": []})
    assert out.startswith("Something went wrong")
