"""Volcano phone agent: the server Telnyx talks to.

Routes
  GET  /health            for uptime checks
  POST /telnyx/texml      Telnyx asks what to do with an incoming call; we answer
                          with TeXML that streams the audio to /ws
  WS   /ws                the call audio, both directions
"""

from __future__ import annotations

import os
from xml.sax.saxutils import escape

from dotenv import load_dotenv

load_dotenv()

from fastapi import FastAPI, Request, Response, WebSocket  # noqa: E402
from loguru import logger  # noqa: E402

from pipecat.runner.utils import parse_telephony_websocket  # noqa: E402

from bot import run_call  # noqa: E402

PUBLIC_HOST = os.environ.get("PUBLIC_HOST", "").strip()  # e.g. phone.volcanostreetfood.com
TEXML_SECRET = os.environ.get("TEXML_SECRET", "").strip()  # optional ?key= on the TeXML URL

app = FastAPI(title="Volcano phone agent")


@app.get("/health")
async def health():
    return {"ok": True}


@app.api_route("/telnyx/texml", methods=["GET", "POST"])
async def texml(request: Request):
    """Tell Telnyx to open a bidirectional audio stream to our websocket."""
    if TEXML_SECRET and request.query_params.get("key") != TEXML_SECRET:
        return Response(status_code=403)
    host = PUBLIC_HOST or request.headers.get("host", "")
    ws_url = f"wss://{host}/ws"
    body = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        "<Response>"
        f'<Connect><Stream url="{escape(ws_url)}" bidirectionalMode="rtp" codec="PCMU" /></Connect>'
        "</Response>"
    )
    return Response(content=body, media_type="text/xml")


@app.websocket("/ws")
async def ws(websocket: WebSocket):
    await websocket.accept()
    try:
        transport_type, call = await parse_telephony_websocket(websocket)
    except ValueError as err:
        logger.warning("websocket closed before handshake: {}", err)
        return
    if transport_type != "telnyx":
        logger.warning("unexpected transport {}", transport_type)
        await websocket.close()
        return
    logger.info("incoming call from {} to {}", call.get("from"), call.get("to"))
    try:
        await run_call(
            websocket,
            stream_id=call["stream_id"],
            call_control_id=call["call_id"],
            outbound_encoding=call.get("outbound_encoding") or "PCMU",
            caller_number=str(call.get("from") or ""),
        )
    except Exception:  # one bad call must not take the server down
        logger.exception("call failed")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app:app", host="0.0.0.0", port=int(os.environ.get("PORT", "8765")))
