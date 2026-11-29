# Volcano phone agent

Answers the Street Food phone when staff don't pick up, takes the order in Papiamentu, English or Dutch, and puts it on the kitchen board through the website's `/api/phone/vapi` tools. This replaces Vapi; the website side is unchanged.

How a call flows: caller dials the Street Food mobile, nobody answers, the mobile forwards to the Telnyx number, Telnyx asks this server what to do (`/telnyx/texml`), the server says "stream the audio to my websocket", and Pipecat runs the conversation: Deepgram Nova-3 hears, Claude Haiku thinks and calls `get_menu` / `place_order`, Deepgram Aura-2 (Spanish voice) speaks.

Running cost at 25 calls a day of 2 minutes: about 33 USD a month (Telnyx 12, Deepgram STT 5, Haiku 3, Aura-2 8, server 5).

## What Adrian creates once

1. **Server.** Any small Linux VPS with Docker (Hetzner CX22, about 4 EUR). Open ports 80 and 443. Point a DNS A record, for example `phone.volcanostreetfood.com`, at it (in Cloudflare, DNS only, grey cloud, because the audio websocket must not go through Cloudflare's proxy).
2. **Deepgram** account at console.deepgram.com, one API key. New accounts get free credit to test with.
3. **Anthropic** API key at console.anthropic.com.
4. **Telnyx** account at telnyx.com:
   - Buy a Curaçao number (Numbers, Search, country Curaçao, must support Voice).
   - Create a TeXML Application (Voice, TeXML Applications, Create). Voice method POST, URL `https://phone.volcanostreetfood.com/telnyx/texml?key=YOUR_TEXML_SECRET`.
   - Assign the number to that TeXML application.
   - Create an API key (Account, API Keys); the server uses it to hang up cleanly.
5. **PHONE_SECRET**: the same value that is set on the volcano-web Worker in Cloudflare.

## Deploy

```bash
git clone https://github.com/a3dprintingcw-cyber/volcano-web
cd volcano-web/phone-agent
cp .env.example .env    # fill in the keys
docker compose up -d --build
docker compose logs -f agent
```

Caddy fetches the HTTPS certificate on first start. Check `https://phone.volcanostreetfood.com/health` shows `{"ok":true}`. Then call the Telnyx number.

Both containers restart on their own after a crash or a reboot. Updating: `git pull && docker compose up -d --build`.

## Owners' phone

On the Street Food mobile: Settings, Phone (iPhone) or Calls (Android), Call Forwarding, "When unanswered", enter the Telnyx number. Staff still answer first; the agent takes what they miss. Ask Flow or Digicel what a forwarded minute costs on the plan.

## Testing without a phone

```bash
pip install -r requirements.txt
python text_chat.py --fake     # built-in menu, no website, only needs ANTHROPIC_API_KEY
python text_chat.py            # live website menu, needs PHONE_SECRET
python -m pytest -q            # unit checks, no keys needed
```

## Tuning

- `prompt.md`: how it talks. Keep replies to one short sentence; the Papiamentu lines are the ones that work.
- `DEEPGRAM_VOICE`: Spanish Aura-2 voices pronounce Papiamentu best. Try `aura-2-celeste-es`, `aura-2-estrella-es`, `aura-2-selena-es` (female) or `aura-2-javier-es`, `aura-2-nestor-es` (male).
- `VAD_STOP_SECS`: how long a pause ends the caller's turn. 0.6 feels quick; raise to 0.8 if it cuts people off.
- `STT_KEYTERMS`: words Deepgram should favour. Add dish names as the menu changes.
- `ANTHROPIC_MODEL`: `claude-haiku-5-5` is fast and cheap; `claude-sonnet-4-6` writes better Papiamentu but adds about half a second per reply and about 1 cent a minute.

## Logs

`docker compose logs -f agent` shows every call: who called, each tool call and its result, and errors. The website's admin shows phone orders with the Phone tag as before.
