"""The two website tools the phone assistant can call, plus end_call.

get_menu and place_order are the same endpoints the Vapi assistant used:
POST {SITE_URL}/api/phone/vapi with the x-phone-secret header and a direct
{"tool": name, "args": {...}} body (see src/phone.js in the website).
"""

from __future__ import annotations

import os
from typing import Any

import httpx
from loguru import logger

SITE_URL = os.environ.get("SITE_URL", "https://volcanostreetfood.com").rstrip("/")
PHONE_SECRET = os.environ.get("PHONE_SECRET", "")
TOOL_TIMEOUT = float(os.environ.get("TOOL_TIMEOUT_SECS", "12"))

# What Claude sees. Keep in step with docs/phone-assistant.md in the repo.
TOOL_SCHEMAS: list[dict[str, Any]] = [
    {
        "name": "get_menu",
        "description": (
            "The current menu with item ids, prices and choices, today's opening "
            "state and the weekly hours. Call once at the start of the call."
        ),
        "properties": {},
        "required": [],
    },
    {
        "name": "place_order",
        "description": (
            "Places the pickup order on the kitchen board. Call only after the "
            "caller confirmed the read-back."
        ),
        "properties": {
            "customer_name": {"type": "string", "description": "The caller's first name for pickup."},
            "payment": {"type": "string", "enum": ["cash", "card"], "description": "How they pay at pickup."},
            "notes": {"type": "string", "description": "A short note for the kitchen, if any."},
            "age_confirmed": {
                "type": "boolean",
                "description": "True only if the caller said they are 18 or older. Needed for alcohol.",
            },
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["item_id", "quantity"],
                    "properties": {
                        "item_id": {"type": "integer", "description": "The id in brackets from get_menu."},
                        "quantity": {"type": "integer", "minimum": 1},
                        "option_ids": {
                            "type": "array",
                            "items": {"type": "integer"},
                            "description": "Ids of the chosen options from get_menu.",
                        },
                        "note": {"type": "string", "description": "Note for this dish, for example well done."},
                    },
                },
            },
        },
        "required": ["customer_name", "payment", "items"],
    },
    {
        "name": "end_call",
        "description": "Hang up. Call only after you have said goodbye.",
        "properties": {},
        "required": [],
    },
]


async def call_site_tool(name: str, args: dict[str, Any], caller_number: str = "") -> str:
    """Run get_menu or place_order against the website and return the text Claude reads."""
    if not PHONE_SECRET:
        return "Something went wrong on our side. Please apologise and ask the customer to try again in a moment."
    body: dict[str, Any] = {"tool": name, "args": args}
    if caller_number:
        # The website reads the caller's number from Vapi's message.call; we pass it the same way.
        body["message"] = {"call": {"customer": {"number": caller_number}}}
    try:
        async with httpx.AsyncClient(timeout=TOOL_TIMEOUT) as client:
            r = await client.post(
                f"{SITE_URL}/api/phone/vapi",
                json=body,
                headers={"x-phone-secret": PHONE_SECRET, "content-type": "application/json"},
            )
    except httpx.HTTPError as err:
        logger.warning("site tool {} failed: {}", name, err)
        return "Something went wrong on our side. Please apologise and ask the customer to try again in a moment."
    if r.status_code != 200:
        logger.warning("site tool {} status {}: {}", name, r.status_code, r.text[:200])
        return "Something went wrong on our side. Please apologise and ask the customer to try again in a moment."
    data = r.json()
    # Direct calls answer {"results":[{"toolCallId":"direct","result":"..."}]}; be lenient.
    results = data.get("results") if isinstance(data, dict) else None
    if results and isinstance(results, list) and results[0].get("result") is not None:
        return str(results[0]["result"])
    return str(data.get("result", data)) if isinstance(data, dict) else str(data)
