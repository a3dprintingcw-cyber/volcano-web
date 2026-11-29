"""The voice pipeline for one phone call.

Telnyx streams the call audio to our websocket. Pipecat turns it into text with
Deepgram, asks Claude, and speaks the answer back with a Deepgram Aura-2 voice.
Claude's tools call the website exactly like the Vapi assistant did.
"""

from __future__ import annotations

import os
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import WebSocket
from loguru import logger

from pipecat.adapters.llm.schemas.function_schema import FunctionSchema
from pipecat.adapters.llm.schemas.tools_schema import ToolsSchema
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams
from pipecat.frames.frames import EndFrame, LLMRunFrame, TTSSpeakFrame
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.task import PipelineParams, PipelineTask
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMAssistantAggregatorParams,
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.serializers.telnyx import TelnyxFrameSerializer
from pipecat.services.anthropic.llm import AnthropicLLMService
from pipecat.services.deepgram.stt import DeepgramSTTService, LiveOptions
from pipecat.services.deepgram.tts import DeepgramTTSService
from pipecat.services.llm_service import FunctionCallParams
from pipecat.transports.websocket.fastapi import (
    FastAPIWebsocketParams,
    FastAPIWebsocketTransport,
)

from volcano_tools import TOOL_SCHEMAS, call_site_tool

HERE = Path(__file__).parent
SYSTEM_PROMPT = (HERE / "prompt.md").read_text(encoding="utf-8")

TZ = ZoneInfo(os.environ.get("TIMEZONE", "America/Curacao"))


def greeting() -> str:
    """A fixed greeting, chosen by the Curaçao clock, or GREETING from the environment."""
    fixed = os.environ.get("GREETING")
    if fixed:
        return fixed
    hour = datetime.now(TZ).hour
    part = "bon dia" if hour < 12 else "bon tardi" if hour < 18 else "bon nochi"
    return f"Volcano Street Food, {part}!"
LLM_MODEL = os.environ.get("ANTHROPIC_MODEL", "claude-haiku-5-5")
TTS_VOICE = os.environ.get("DEEPGRAM_VOICE", "aura-2-celeste-es")
# Words the transcriber should favour: dish names and Papiamentu ordering words.
KEYTERMS = [k.strip() for k in os.environ.get("STT_KEYTERMS", "").split(",") if k.strip()]
# How long the caller has to be quiet before we treat the sentence as finished.
STOP_SECS = float(os.environ.get("VAD_STOP_SECS", "0.6"))


async def run_call(websocket: WebSocket, stream_id: str, call_control_id: str, outbound_encoding: str, caller_number: str):
    """Run one call until it ends. Blocks for the length of the call."""
    serializer = TelnyxFrameSerializer(
        stream_id=stream_id,
        outbound_encoding=outbound_encoding,
        inbound_encoding=os.environ.get("TELNYX_INBOUND_ENCODING", "PCMU"),
        call_control_id=call_control_id,
        api_key=os.environ.get("TELNYX_API_KEY"),  # lets Pipecat hang up the call for us
    )
    transport = FastAPIWebsocketTransport(
        websocket=websocket,
        params=FastAPIWebsocketParams(
            audio_in_enabled=True,
            audio_out_enabled=True,
            add_wav_header=False,
            vad_analyzer=SileroVADAnalyzer(params=VADParams(stop_secs=STOP_SECS)),
            serializer=serializer,
        ),
    )

    stt = DeepgramSTTService(
        api_key=os.environ["DEEPGRAM_API_KEY"],
        live_options=LiveOptions(
            model="nova-3",
            language="multi",  # English, Dutch and Spanish in one model; Papiamentu arrives as Spanish-looking text
            smart_format=True,
            punctuate=True,
            interim_results=True,
            endpointing=100,
            keyterm=KEYTERMS or None,
        ),
    )
    tts = DeepgramTTSService(api_key=os.environ["DEEPGRAM_API_KEY"], voice=TTS_VOICE)
    llm = AnthropicLLMService(
        api_key=os.environ["ANTHROPIC_API_KEY"],
        model=LLM_MODEL,
        params=AnthropicLLMService.InputParams(temperature=0.3, max_tokens=300),
    )

    tools = ToolsSchema(standard_tools=[FunctionSchema(**schema) for schema in TOOL_SCHEMAS])
    context = LLMContext(
        messages=[{"role": "system", "content": SYSTEM_PROMPT}],
        tools=tools,
    )
    aggregators = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(aggregation_timeout=0.05),
        assistant_params=LLMAssistantAggregatorParams(expect_stripped_words=False),
    )

    pipeline = Pipeline(
        [
            transport.input(),
            stt,
            aggregators.user(),
            llm,
            tts,
            transport.output(),
            aggregators.assistant(),
        ]
    )
    task = PipelineTask(
        pipeline,
        params=PipelineParams(
            allow_interruptions=True,
            audio_in_sample_rate=8000,
            audio_out_sample_rate=8000,
            enable_metrics=False,
        ),
        idle_timeout_secs=90,  # a silent line hangs up after a minute and a half
    )

    async def on_get_menu(params: FunctionCallParams):
        await params.result_callback(await call_site_tool("get_menu", {}, caller_number))

    async def on_place_order(params: FunctionCallParams):
        await params.result_callback(await call_site_tool("place_order", params.arguments or {}, caller_number))

    async def on_end_call(params: FunctionCallParams):
        await params.result_callback("Hanging up.")
        # Let the goodbye finish playing, then end the pipeline; the serializer hangs up at Telnyx.
        await task.queue_frame(EndFrame())

    llm.register_function("get_menu", on_get_menu, cancel_on_interruption=False)
    llm.register_function("place_order", on_place_order, cancel_on_interruption=False, timeout_secs=20)
    llm.register_function("end_call", on_end_call)

    @transport.event_handler("on_client_connected")
    async def on_client_connected(transport, client):
        logger.info("call {} connected from {}", call_control_id, caller_number or "unknown")
        # Speak the fixed greeting at once, then let Claude fetch the menu in the background.
        await task.queue_frames([TTSSpeakFrame(greeting()), LLMRunFrame()])

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(transport, client):
        logger.info("call {} disconnected", call_control_id)
        await task.cancel()

    runner = PipelineRunner(handle_sigint=False)
    await runner.run(task)
