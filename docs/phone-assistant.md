# Phone assistant (Vapi + Claude)

Customers who call Volcano Street Food are answered by an AI assistant that takes their order
and puts it on the kitchen board, where it prints like a website order (ticket says PHONE ORDER).

How it fits together: the restaurant's mobile number forwards (when unanswered) to a Curaçao number
at Telnyx. Telnyx hands the call to Vapi. Vapi listens, thinks with Claude, and talks back. While
talking, Vapi calls two tools on this website: `get_menu` and `place_order` (POST /api/phone/vapi).

## One-time setup on the website

```
npx wrangler secret put PHONE_SECRET    # any long random text; paste the same text into Vapi (below)
npm run deploy                          # applies migration 0030 (orders.source) and publishes
```

## Vapi: assistant

Create an assistant, then set:

- **Model:** Anthropic, Claude Sonnet (or Haiku for lower cost), temperature 0.3.
- **First message:** "Volcano Street Food, good evening! Would you like to place an order for pickup?"
- **Voice:** any clear English voice (ElevenLabs or Cartesia). Dutch callers are answered in Dutch by the same voice.
- **Transcriber:** Deepgram Nova, language "multi" (auto-detect), or English if multi is unavailable.
- **Server URL** (Assistant, Advanced, Server URL): `https://volcanostreetfood.com/api/phone/vapi`
- **Server URL secret:** the PHONE_SECRET text. Vapi sends it as the `x-vapi-secret` header.
- **End call phrases:** "goodbye", "bye bye".
- **Max duration:** 600 seconds. **Silence timeout:** 20 seconds.

### System prompt

```
You answer the phone for Volcano Street Food, a street food restaurant in Curaçao. You take pickup
orders. You are friendly, quick and clear, like a good counter person on a busy night.

Language: speak the language the caller uses. English and Dutch are fine. If the caller speaks
Papiamento or Spanish, understand them and answer in English, slowly and simply, unless they ask
for Spanish.

At the start of every call, call get_menu once. It tells you whether ordering is open, the pickup
time, every dish with its id and price, and the choices for each dish (fries, leave-off options).
Only offer what is on it. If something is sold out, say so and suggest something similar.
If ordering is closed, say so, tell them the hours, and end the call politely.

Taking the order:
1. Ask what they would like. For each dish, ask about the required choices (for example which
   fries) and whether they want anything left off. Offer a drink if they did not order one.
2. Ask for their first name, for the pickup.
3. Ask whether they pay cash or card at pickup.
4. Read the whole order back: each item with its choices, the total, cash or card, and the pickup
   time from get_menu. Ask "Is that right?" Only after a clear yes, call place_order.
5. Tell them the order number and when it will be ready. Say thank you and goodbye.

Rules:
- Never invent items, prices or waiting times. Everything comes from get_menu.
- Never ask for card numbers or any payment details. Payment happens at pickup.
- If a dish contains alcohol, ask "Are you 18 or older?" and only continue after a yes
  (set age_confirmed to true).
- Use the ids from get_menu in place_order: item_id for dishes, option_ids for choices.
- If place_order answers "Could not do that", read the reason to the caller and fix the order
  with them (for example a dish sold out), then try again.
- Keep answers short. One question at a time. No long lists: name three or four dishes at a time
  and ask what they feel like.
- Anything you cannot handle (reservations, complaints, deliveries, a large order for a party):
  say the staff will call them back, and end the call. There is no delivery, pickup only.
- The restaurant phone for questions is the number they called. Pickup is at the counter at
  Volcano Street Food.
```

### Tools (Assistant, Tools, Create tool, type Function)

Both tools use the Server URL above (leave the tool's own server URL empty so the assistant's is used).

**get_menu**

```json
{
  "name": "get_menu",
  "description": "The current menu with item ids, prices and choices, and whether ordering is open right now. Call once at the start of the call.",
  "parameters": {
    "type": "object",
    "properties": {
      "venue": { "type": "string", "enum": ["street"], "description": "Always street." }
    }
  }
}
```

**place_order**

```json
{
  "name": "place_order",
  "description": "Places the pickup order on the kitchen board. Call only after the caller confirmed the read-back.",
  "parameters": {
    "type": "object",
    "required": ["customer_name", "payment", "items"],
    "properties": {
      "customer_name": { "type": "string", "description": "The caller's first name for pickup." },
      "payment": { "type": "string", "enum": ["cash", "card"], "description": "How they pay at pickup." },
      "notes": { "type": "string", "description": "A short note for the kitchen, if any." },
      "age_confirmed": { "type": "boolean", "description": "True only if the caller said they are 18 or older. Needed for alcohol." },
      "items": {
        "type": "array",
        "items": {
          "type": "object",
          "required": ["item_id", "quantity"],
          "properties": {
            "item_id": { "type": "integer", "description": "The id in brackets from get_menu." },
            "quantity": { "type": "integer", "minimum": 1 },
            "option_ids": { "type": "array", "items": { "type": "integer" }, "description": "Ids of the chosen options from get_menu." },
            "note": { "type": "string", "description": "Note for this dish, for example well done." }
          }
        }
      }
    }
  }
}
```

Tick "Async: off" (the assistant must wait for the result) for both tools.

## Testing without a phone

In Vapi, open the assistant and use **Talk to assistant** (browser microphone). Order something, confirm,
and watch the Street Food kitchen board: the order appears with a blue "Phone" tag and prints as PHONE ORDER.

From the shell, the same tools can be called by hand:

```
curl -s https://volcanostreetfood.com/api/phone/vapi -H 'content-type: application/json' \
  -H 'x-phone-secret: THE_SECRET' -d '{"tool":"get_menu"}'
```

## Phone number (after the demo)

1. Telnyx: buy a Curaçao number, set it to SIP-forward to Vapi (Vapi, Phone Numbers, Import, Telnyx).
2. Attach the assistant to that number in Vapi.
3. On the restaurant's mobile: Settings, Phone, Call Forwarding (iPhone) or Settings, Calls, Call forwarding (Android),
   "when unanswered", enter the Telnyx number. Staff still answer first; the assistant takes what they miss.
