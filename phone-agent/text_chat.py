"""Talk to the phone assistant by typing. Same prompt, same tools, no audio.

    python text_chat.py            # against the live website (needs PHONE_SECRET)
    python text_chat.py --fake     # with a built-in fake menu, no network

Type what a caller would say. Ctrl+C or an empty line ends the call.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

from anthropic import AsyncAnthropic  # noqa: E402

from volcano_tools import TOOL_SCHEMAS, call_site_tool  # noqa: E402

HERE = Path(__file__).parent
SYSTEM_PROMPT = (HERE / "prompt.md").read_text(encoding="utf-8")

FAKE_MENU = """OPEN. Pickup as soon as possible is ready around 7:40 PM (about 20 minutes).
Opening hours: Sunday 6 PM to 12 AM; Monday Closed; Tuesday 6 PM to 12 AM; Wednesday 6 PM to 12 AM; Thursday 6 PM to 12 AM; Friday 6 PM to 12 AM; Saturday 6 PM to 12 AM.
Prices in XCG (guilders). Pay cash or card at pickup.

BURGERS
- [1] Double Stacker, XCG 22.00. Fries (pick 1): [10] Regular fries, [11] Sweet potato fries (+3.00). Leave off (optional, up to 3): [20] No onion, [21] No pickles, [22] No sauce
- [2] Chicken Burger, XCG 18.00. Fries (pick 1): [10] Regular fries, [11] Sweet potato fries (+3.00)
- [3] Veggie Burger: SOLD OUT

DRINKS
- [30] Water, XCG 3.00
- [31] Fresh lemon juice, XCG 7.00
- [32] Polar beer, XCG 6.00. Contains alcohol, 18 and over only"""


def anthropic_tools():
    return [
        {
            "name": t["name"],
            "description": t["description"],
            "input_schema": {"type": "object", "properties": t["properties"], "required": t["required"]},
        }
        for t in TOOL_SCHEMAS
    ]


async def run_tool(name: str, args: dict, fake: bool) -> str:
    if name == "end_call":
        return "Hanging up."
    if fake:
        if name == "get_menu":
            return FAKE_MENU
        if name == "place_order":
            return f"Order placed. Order number 42. Ready at 7:40 PM. {json.dumps(args)}"
    return await call_site_tool(name, args)


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fake", action="store_true", help="use a built-in menu instead of the website")
    ap.add_argument("--model", default=os.environ.get("ANTHROPIC_MODEL", "claude-haiku-5-5"))
    opts = ap.parse_args()

    client = AsyncAnthropic()
    messages: list[dict] = []
    print("assistant: Volcano Street Food, bon nochi!")
    # The real call starts with Claude fetching the menu before the caller speaks; mimic that.
    pending_user = None
    ended = False
    while not ended:
        if pending_user is None:
            try:
                text = input("caller: ").strip()
            except (EOFError, KeyboardInterrupt):
                print()
                break
            if not text:
                break
            messages.append({"role": "user", "content": text})
        pending_user = None
        resp = await client.messages.create(
            model=opts.model,
            max_tokens=300,
            temperature=0.3,
            system=SYSTEM_PROMPT,
            tools=anthropic_tools(),
            messages=messages,
        )
        messages.append({"role": "assistant", "content": resp.content})
        tool_results = []
        for block in resp.content:
            if block.type == "text" and block.text.strip():
                print("assistant:", block.text.strip())
            elif block.type == "tool_use":
                print(f"  [tool {block.name} {json.dumps(block.input, ensure_ascii=False)}]")
                result = await run_tool(block.name, dict(block.input), opts.fake)
                if block.name == "end_call":
                    ended = True
                tool_results.append({"type": "tool_result", "tool_use_id": block.id, "content": result})
        if tool_results:
            messages.append({"role": "user", "content": tool_results})
            pending_user = True  # go round again so Claude can speak after the tool
    print("[call ended]")


if __name__ == "__main__":
    asyncio.run(main())
