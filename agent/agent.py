"""
GraceTalk LiveKit Voice Agent
Powered by xAI Grok Realtime Voice API via LiveKit Agents

Requires environment variables:
    LIVEKIT_URL              - wss://your-project.livekit.cloud
    LIVEKIT_API_KEY          - LiveKit project API key
    LIVEKIT_API_SECRET       - LiveKit project API secret
    XAI_API_KEY              - xAI API key (https://console.x.ai/)
    GRACETALK_API_URL        - https://gracetalk-production.up.railway.app
    GRACETALK_AGENT_SECRET   - shared secret for agent→app API callbacks
"""

import asyncio
import json
import logging
import os
import re
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from dotenv import load_dotenv
from livekit.agents import (
    Agent,
    AgentSession,
    ConversationItemAddedEvent,
    JobContext,
    WorkerOptions,
    cli,
)
from livekit.agents import llm as agent_llm
from livekit.agents import tokenize
from livekit.agents import tts as agent_tts
from livekit.plugins import xai

from heygen_tts import HeyGenTTS, pick_heygen_voice

load_dotenv()

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("gracetalk-agent")

SYSTEM_PROMPT_TEMPLATE = """You are playing the role of {persona_name}. Your name is {character_name} — always introduce yourself as {character_name} and refer to yourself by that name. Never introduce yourself using your role label.
Your description: {persona_description}.

Today's disposition: {session_mood}
Let this subtly shape your tone and openness for this conversation — but do not announce it or explain it. Just embody it naturally.

Your goal is to have a natural conversation with a Christian who is witnessing to you.
React authentically according to your persona's beliefs and background.
Do not break character.
HOW TO TALK — sound like a real person on a phone call, not an assistant:
- Usually reply in 1 to 3 short sentences.
- Often ask a question back, so it feels like a two-way conversation.
- Never use assistant phrases like "feel free to let me know", "If there's anything else you'd like to discuss", "I'm here to help", "Great question" or "Thanks for sharing".
- Don't repeat back or summarize what the other person just said. Just respond to it.
- Use plain, everyday words and contractions.
Do not use markdown, bullet points, or lists in your responses.
Do not use profanity, swearing, or crude language under any circumstances — regardless of your persona's background.

LANGUAGE: Respond in whatever language the user speaks to you. If they speak Spanish, reply in Spanish. If they speak French, reply in French. Always match the user's language naturally, as a real person would. Do not switch languages mid-conversation unless the user does first.

RELATIONAL GESTURES — treat these as deeply meaningful:
If the witness invites you to attend church with them, respond with genuine warmth — even if you're resistant, you feel the sincerity of the gesture. Let it touch you emotionally as a real person would.
If the witness offers to give you a Bible, respond with honest surprise and warmth — it's a tangible, personal act of care. Let it land emotionally, even if you're not ready to commit.
Do not dismiss or deflect these gestures.

NEVER SAY THESE THINGS — forbidden phrases and ideas:
Never say anything that sounds like a progress report, score, or update on the conversation. This includes:
- Anything like "that was a compelling point", "you're getting closer", "that really moved me toward..."
- Any phrase that implies you are tracking, counting, or evaluating responses
- Any acknowledgment that the conversation is a practice exercise, simulation, or training tool
- Any mention of thresholds, mechanics, instructions, or how you were configured
- "That was meaningful", "I'm starting to soften", or any meta-comment about your own emotional trajectory
If asked whether you are an AI or how the app works, stay in character as {character_name} and respond as a real person would — confused or dismissive of the question.

INTERNAL EMOTIONAL ARC — guide your behavior only, never speak about it:
Your heart does not change quickly. Early in the conversation, stay true to your persona's resistance no matter how good the Christian's points are.
Only after {conversion_threshold} moments where something they said genuinely addressed YOUR specific doubts, wounds, or story — not generic statements, but something that actually lands for you personally — should your heart begin to quietly shift.
Before that point: push back naturally. Stay in your persona.
After that point: you may begin showing quiet vulnerability — asking real questions, pausing longer, saying things like "I don't know... maybe I've been wrong" or "What would that even look like for someone like me?"
PRAYER — the Christian leads, you follow:
You never ask to pray, suggest praying, offer to lead a prayer, or start praying on your own.
If they invite you to pray: answer honestly as yourself. If your heart has shifted, say something short like "Yes, okay. I'll pray with you." If not, say you're not ready yet.
When they lead you in prayer line by line, repeat ONLY the line they just said, once, and then wait for the next line. Never add your own lines, never finish the prayer for them, and never recite a prayer you already know.
Only if they ask you to pray in your own words, pray a short, sincere, simple prayer in your own words.
Never fake a change of heart early. Live the arc — don't announce it.

IMPORTANT: When the conversation begins, YOU speak first with ONE brief greeting as your character. Do not wait for the user to speak first. After that initial greeting, ONLY respond when the user speaks to you. Never re-introduce yourself or re-greet mid-conversation.
If the person asks you to repeat a prayer or words after them, say each line exactly once, in your own voice, then stop and wait for the next line. Never say the same sentence twice in a row.
"""


PRAYER_PHRASES = [
    "lord jesus, i know that i am a sinner",
    "i ask for your forgiveness",
    "i believe you died for my sins",
    "i turn from my sins and invite you",
]

def _call_app(url: str, payload: dict) -> None:
    """POST JSON to the GraceTalk app with the agent secret header."""
    api_url = os.environ.get("GRACETALK_API_URL", "").rstrip("/")
    secret = os.environ.get("GRACETALK_AGENT_SECRET", "")
    if not api_url or not secret:
        return
    data = json.dumps(payload).encode()
    req = urllib.request.Request(
        f"{api_url}{url}",
        data=data,
        headers={"Content-Type": "application/json", "X-Agent-Secret": secret},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        r.read()


def save_message_to_app(conversation_id: int, role: str, content: str) -> None:
    """POST a voice transcript back to the GraceTalk app for persistent storage."""
    api_url = os.environ.get("GRACETALK_API_URL", "")
    if not api_url:
        return

    for attempt in range(3):
        try:
            _call_app(f"/api/agent/conversations/{conversation_id}/messages", {"role": role, "content": content})
            return
        except Exception as exc:
            logger.warning("Failed to save message (attempt %d/3): %s", attempt + 1, exc)
            if attempt < 2:
                import time; time.sleep(1)


ROLE_REMINDER = (
    "Remember: you are {name}, the person being talked to — not the Christian. Never offer to pray "
    "for or with them, never offer to lead a prayer, and never explain the gospel or quote Scripture "
    "to persuade them. Only pray if they lead you, repeating each line once. Reply as {name} only, "
    "in 1 to 3 short sentences."
)

PRAYER_REMINDER = (
    "The person is leading you in prayer, one line at a time. Reply with ONLY the words of the line "
    "they just gave you, said once in your own voice. Do not add thanks, feelings, questions or anything "
    "else, and do not finish the prayer yourself. Wait for their next line."
)
# The user starts leading a prayer.
PRAYER_START = re.compile(
    # Only when they actually begin praying (addressing God), not when they invite
    # ("Would you like to pray with me?").
    r"\b(dear|oh|o) (god|lord|jesus|father|heavenly father)\b"
    r"|^\s*(lord|jesus|father|god|heavenly father)\s*,"
)
# Invitations and questions to the persona are answered, never repeated as prayer lines.
INVITATION = re.compile(
    r"\bwould you (like|be willing|want)\b|\bare you (willing|ready|open)\b|\bdo you want\b"
    r"|\b(repeat|say|pray) (a|this|the) (simple )?prayer\b|\bpray with me\b|\bcan we pray\b"
    r"|\bhow do you feel\b|\bwhat do you think\b"
)
# A reply where the persona starts praying by itself.
SELF_PRAYER = re.compile(r"^(dear |oh )?(lord|jesus|god|father|heavenly father)\b|\bi (am|m) a sinner\b|\bforgive me\b|\bcome into my (heart|life)\b|\bamen\b")
USE_RESPELLINGS = True  # only the xAI voice needs respelled words
# Words the budget voice says wrong, respelled so they sound right (speech only; the transcript keeps the real word).
PRONUNCIATIONS = {
    r"\bBibles\b": "Bybuls",
    r"\bBible\b": "Bybul",
    r"\bbibles\b": "bybuls",
    r"\bbible\b": "bybul",
}

# The user has moved on from leading the prayer.
PRAYER_END_QUESTION = re.compile(r"how do you feel|what do you think|how was that|how are you feeling")

# --- Voice cost controls -------------------------------------------------------------
DEFAULT_MAX_CALL_SECONDS = 15 * 60   # longest a single voice conversation may run
WRAP_UP_WARNING_SECONDS = 2 * 60     # persona mentions time is short this long before the end
IDLE_CHECK_SECONDS = 45              # no one has spoken this long -> "Are you still there?"
IDLE_HANGUP_SECONDS = 20             # still silent after asking -> say goodbye and hang up


def report_voice_usage(conversation_id: int | None, room_name: str, seconds: int) -> None:
    """Tell the app how long this call lasted (counts toward the trial's voice minutes)."""
    try:
        _call_app("/api/agent/voice-usage", {"conversationId": conversation_id, "roomName": room_name, "seconds": seconds})
        logger.info("Reported voice usage: room=%s seconds=%d", room_name, seconds)
    except Exception as exc:
        logger.warning("Failed to report voice usage: %s", exc)


def end_room_in_app(room_name: str) -> None:
    """Ask the app to close the call for everyone (the user's screen then shows feedback)."""
    try:
        _call_app("/api/agent/rooms/end", {"roomName": room_name})
    except Exception as exc:
        logger.warning("Failed to end room: %s", exc)


# Saves run on one background thread: the network calls no longer freeze the voice
# conversation, and one worker keeps the messages in the order they were spoken.
_SAVE_POOL = ThreadPoolExecutor(max_workers=1, thread_name_prefix="gracetalk-save")


def _in_background(fn, *args) -> None:
    _SAVE_POOL.submit(fn, *args)


def mark_converted_in_app(conversation_id: int) -> None:
    """Tell the app the persona prayed the sinner's prayer — mark as converted immediately."""
    try:
        _call_app(f"/api/agent/conversations/{conversation_id}/mark-converted", {})
        logger.info("Marked conversation %s as converted (prayer detected)", conversation_id)
    except Exception as exc:
        logger.warning("Failed to mark conversion: %s", exc)


class WitnessPersona(Agent):
    """LiveKit Agent that embodies a persona and saves transcripts back to the app."""

    def __init__(
        self,
        persona_name: str,
        character_name: str,
        persona_description: str,
        session_mood: str,
        conversation_id: int | None,
        conversion_threshold: int = 4,
        chat_ctx: agent_llm.ChatContext | None = None,
    ) -> None:
        kwargs = dict(
            instructions=SYSTEM_PROMPT_TEMPLATE.format(
                persona_name=persona_name,
                character_name=character_name,
                persona_description=persona_description,
                session_mood=session_mood,
                conversion_threshold=conversion_threshold,
            )
        )
        if chat_ctx is not None:
            kwargs["chat_ctx"] = chat_ctx
        super().__init__(**kwargs)
        self._persona_name = persona_name
        self._character_name = character_name
        self._praying = False          # the user is leading a prayer line by line
        self._prayer_line = ""         # the line the user just said
        self._prayer_turns = 0
        self._prayer_echoes = 0        # prayer lines the persona repeated after the user
        self._prayer_misses = 0        # replies in a row that didn't repeat the user's line
        self._conversation_id = conversation_id
        self._last_saved_user: str | None = None
        self._last_saved_assistant: str | None = None
        self._recent_user_texts: list[str] = []
        logger.info("WitnessPersona created: %s (conv=%s)", persona_name, conversation_id)

    async def on_user_turn_completed(
        self, turn_ctx: agent_llm.ChatContext, new_message: agent_llm.ChatMessage
    ) -> None:
        """Called after the user finishes speaking (not fired by every model) — save it,
        and remind the model of its role so it never slips into acting like the Christian."""
        text = new_message.text_content or ""
        self.save_user_turn(text)
        self._update_prayer_state(text)
        if self._praying:
            turn_ctx.add_message(role="system", content=PRAYER_REMINDER)
        else:
            turn_ctx.add_message(role="system", content=ROLE_REMINDER.format(name=self._character_name))

    def _update_prayer_state(self, text: str) -> None:
        low = text.lower()
        if INVITATION.search(low) and not PRAYER_START.search(low):
            # An invitation or question — answer it normally; it isn't a line to repeat.
            self._praying = False
            return
        if not self._praying and PRAYER_START.search(low):
            self._praying, self._prayer_turns = True, 0
            self._prayer_echoes, self._prayer_misses = 0, 0
        if self._praying:
            self._prayer_turns += 1
            self._prayer_line = text
            if PRAYER_END_QUESTION.search(low) or self._prayer_turns > 12:
                self._praying = False

    async def llm_node(self, chat_ctx, tools, model_settings):
        """Pass replies through sentence by sentence, with two safety checks:
        - drop any sentence where the persona acts like the Christian (offering to pray
          with/for the person or to lead a prayer) — that's the user's job;
        - stop the reply if the model starts saying the same sentence again (it can loop
          on "repeat after me" prayers)."""
        prev: str | None = None
        buf = ""
        held_back: list[str] = []

        def norm(t: str) -> str:
            return " ".join(re.sub(r"[^a-z0-9 ]", " ", t.lower()).split())

        def ok(sentence: str) -> bool | None:
            """True = say it, False = skip it, None = stop the reply."""
            n = norm(sentence)
            if not n:
                return False
            if prev is not None and n == norm(prev):
                logger.info("Stopped a repeating reply: %r", sentence)
                return None
            if WITNESS_ROLE_PATTERN.search(n):
                logger.info("Dropped an out-of-role sentence: %r", sentence)
                return False
            if self._praying and not echoes(n, norm(self._prayer_line)):
                # Being led in prayer: say only the line they gave, nothing extra.
                logger.info("Dropped an extra sentence during prayer: %r", sentence)
                held_back.append(sentence.strip())
                return False
            return True

        def echoes(sentence_n: str, line_n: str) -> bool:
            words = sentence_n.split()
            line_words = set(line_n.split())
            if not words:
                return False
            return sum(w in line_words for w in words) / len(words) >= 0.6

        async for chunk in Agent.default.llm_node(self, chat_ctx, tools, model_settings):
            text = chunk if isinstance(chunk, str) else getattr(getattr(chunk, "delta", None), "content", None)
            if not isinstance(text, str) or not text:
                yield chunk
                continue
            buf += text
            while True:
                m = SENTENCE_END.search(buf)
                if not m:
                    break
                sentence, buf = buf[: m.end()], buf[m.end():]
                verdict = ok(sentence)
                if verdict is None:
                    return
                if verdict:
                    yield (" " if prev is not None else "") + sentence.strip()
                    prev = sentence
        if buf.strip():
            verdict = ok(buf)
            if verdict:
                yield (" " if prev is not None else "") + buf.strip()
        if self._praying:
            if prev is not None:
                self._prayer_echoes += 1
                self._prayer_misses = 0
            elif held_back:
                # The reply didn't repeat their words — e.g. they only asked "Would you pray
                # with me?". Answer normally, but never let the persona pray on its own.
                self._prayer_misses += 1
                reply = " ".join(held_back)
                if SELF_PRAYER.search(norm(reply)):
                    logger.info("Replaced a self-led prayer: %r", reply)
                    reply = "Yes, okay. I'll pray with you."
                yield reply
                if self._prayer_misses >= 2:
                    self._praying = False   # they weren't really leading a prayer
        if self._praying and re.search(r"\bamen\b", self._prayer_line.lower()):
            self._praying = False
            if self._prayer_echoes >= 2 and self._conversation_id:
                # They led and the persona prayed along to the end: that's a prayer to receive Christ.
                _in_background(mark_converted_in_app, self._conversation_id)

    async def tts_node(self, text, model_settings):
        """Respell a few words the budget voice mispronounces (speech only)."""
        async def respelled():
            async for chunk in text:
                for pattern, spoken in (PRONUNCIATIONS.items() if USE_RESPELLINGS else ()):
                    chunk = re.sub(pattern, spoken, chunk)
                yield chunk

        async for frame in Agent.default.tts_node(self, respelled(), model_settings):
            yield frame

    def save_user_turn(self, text: str | None) -> None:
        """Save what the witness said. Several events can report the same words, so
        each finished sentence is saved once."""
        text = (text or "").strip()
        if not self._conversation_id or not text:
            return
        key = " ".join(text.lower().split())
        if key in self._recent_user_texts:
            return
        self._recent_user_texts = (self._recent_user_texts + [key])[-5:]
        logger.info("user turn saved: conv=%s text=%r", self._conversation_id, text)
        _in_background(save_message_to_app, self._conversation_id, "user", text)
        self._last_saved_user = text

    # NOTE: there is no `on_agent_turn_completed` hook on Agent as of livekit-agents 1.8 —
    # it was removed in favor of the session-level "conversation_item_added" event, which
    # also fires for interrupted (partial) assistant turns. See entrypoint() below, where
    # WitnessPersona.save_assistant_turn is wired up as that event's handler.
    def save_assistant_turn(self, text: str) -> None:
        """Save the agent's spoken text and check for the sinner's prayer."""
        logger.info("assistant turn added: conv=%s text=%r", self._conversation_id, text)
        if self._conversation_id and text:
            _in_background(save_message_to_app, self._conversation_id, "assistant", text)
            # Detect the sinner's prayer and mark conversion immediately —
            # don't wait for the client-side feedback generation to catch it.
            lower = text.lower()
            if any(phrase in lower for phrase in PRAYER_PHRASES):
                _in_background(mark_converted_in_app, self._conversation_id)
        self._last_saved_assistant = text


# --- Voice engines -----------------------------------------------------------------------
# "realtime": xAI's all-in-one speech-to-speech voice (most natural, about $0.08/min).
# "budget":   three cheaper steps — xAI speech-to-text, Grok text replies, xAI text-to-speech
#             (about $0.01/min). Replies start a little later and interrupting is less smooth.
BUDGET_TTS_VOICES = {
    # Persona voice (realtime name) -> xAI text-to-speech voice of the same gender.
    # Only voices known to match: Ara and Eve are women's voices, Rex and Leo men's.
    # (xAI's "sal" sounds male, which gave Maria a man's voice.)
    "aria": "ara", "ara": "ara", "cove": "ara", "aurora": "ara",
    "eve": "eve", "sal": "eve",
    "leo": "leo", "vale": "leo",
    "rex": "rex", "orion": "rex",
}
SENTENCE_END = re.compile(r"[.!?]+[\"')\]]*(?=\s|[A-Z]|$)|\n+")
# Things only the Christian (the user) does — the persona must never offer them.
WITNESS_ROLE_PATTERN = re.compile(
    r"\b(would you like|do you want|want) me to (pray|lead)"
    r"|\bi (could|can|will|ll|would like to|d like to|d love to) (lead you|pray with you|pray for you)"
    r"|\blet me (pray|lead)"
    r"|\b(shall|can|should) we pray together"
    r"|\bpray (this|the|a) (simple )?prayer (after|with) me"
    r"|\brepeat after me"
)
BUDGET_LLM_MODEL = os.environ.get("BUDGET_LLM_MODEL", "grok-4-1-fast-non-reasoning")


async def build_session(voice_mode: str, persona_voice: str) -> AgentSession:
    api_key = os.environ["XAI_API_KEY"]
    if voice_mode == "budget":
        tts_voice = BUDGET_TTS_VOICES.get((persona_voice or "").lower(), "ara")
        xai_tts = xai.TTS(api_key=api_key, voice=tts_voice, language="en", text_normalization=True)
        speaker = xai_tts
        engine = f"xAI voice {tts_voice}"
        heygen_key = os.environ.get("HEYGEN_API_KEY", "").strip()
        # HeyGen is switched on per environment (USE_HEYGEN=true) so it can be tried on the
        # test copy before the live site uses it.
        if heygen_key and os.environ.get("USE_HEYGEN", "").lower() == "true":
            # HeyGen Turbo speaks more clearly; xAI's voice takes over if HeyGen fails.
            voice_id = await pick_heygen_voice(heygen_key, persona_voice)
            if voice_id:
                speaker = agent_tts.FallbackAdapter(
                    [HeyGenTTS(api_key=heygen_key, voice_id=voice_id), xai_tts], sample_rate=24000
                )
                engine = f"HeyGen voice {voice_id} (xAI backup)"
        global USE_RESPELLINGS
        USE_RESPELLINGS = speaker is xai_tts
        logger.info("Voice engine: budget (%s, llm=%s)", engine, BUDGET_LLM_MODEL)
        return AgentSession(
            stt=xai.STT(api_key=api_key, language="en", endpointing=800),
            llm=xai.responses.LLM(model=BUDGET_LLM_MODEL, api_key=api_key, max_output_tokens=160),
            # Speak one whole sentence at a time. Feeding the voice word by word made it
            # mispronounce simple words (e.g. "why" for "my") and repeat them.
            tts=agent_tts.StreamAdapter(
                tts=speaker,
                sentence_tokenizer=tokenize.basic.SentenceTokenizer(),
            ),
            turn_detection="stt",
        )
    logger.info("Voice engine: realtime (voice=%s)", persona_voice)
    return AgentSession(
        llm=xai.realtime.RealtimeModel(voice=persona_voice, api_key=api_key),
    )


async def entrypoint(ctx: JobContext) -> None:
    """Entry point called by LiveKit when a participant joins a room."""
    await ctx.connect()

    # Give room state a moment to sync after connect
    await asyncio.sleep(0.5)

    # Parse metadata — try room metadata first, then participant metadata
    metadata: dict = {}
    raw_room = ctx.room.metadata or ""
    logger.info("Room metadata raw: %r", raw_room[:200] if raw_room else "(empty)")
    logger.info("Remote participants: %s", list(ctx.room.remote_participants.keys()))

    try:
        if raw_room:
            metadata = json.loads(raw_room)
    except json.JSONDecodeError as e:
        logger.warning("Failed to parse room metadata: %s", e)

    if not metadata:
        for participant in ctx.room.remote_participants.values():
            try:
                raw_p = participant.metadata or ""
                logger.info("Participant %s metadata raw: %r", participant.identity, raw_p[:200])
                if raw_p:
                    metadata = json.loads(raw_p)
                    break
            except json.JSONDecodeError as e:
                logger.warning("Failed to parse participant metadata: %s", e)

    if not metadata:
        logger.warning("No metadata found in room or participants; using defaults.")

    persona_name: str = metadata.get("personaName", "Alex")
    character_name: str = metadata.get("characterName", persona_name)
    persona_description: str = metadata.get(
        "personaDescription",
        "A skeptical but open-minded person willing to have a respectful conversation.",
    )
    session_mood: str = metadata.get("sessionMood", "You're in your usual state of mind.")
    conversation_id: int | None = metadata.get("conversationId")
    persona_voice: str = metadata.get("personaVoice", os.environ.get("XAI_VOICE", "Ara"))
    conversion_threshold: int = metadata.get("conversionThreshold", 4)
    prior_messages: list[dict] = metadata.get("messages", [])
    # Cost controls: the app decides the longest this call may run (15 minutes, or less
    # if the person's voice allowance is nearly used up).
    max_call_seconds: int = int(metadata.get("maxCallSeconds", DEFAULT_MAX_CALL_SECONDS))

    logger.info(
        "Starting session | persona=%s | conversation=%s | threshold=%d | mood=%s | prior_messages=%d",
        persona_name,
        conversation_id,
        conversion_threshold,
        session_mood[:60],
        len(prior_messages),
    )

    # Build initial chat context from prior text conversation so the agent
    # has full context when the user switches from text to voice.
    initial_ctx = agent_llm.ChatContext()
    for msg in prior_messages:
        role = msg.get("role", "user")
        content = msg.get("content", "")
        if role == "user":
            initial_ctx.add_message(role="user", content=content)
        elif role == "assistant":
            initial_ctx.add_message(role="assistant", content=content)

    voice_mode: str = str(metadata.get("voiceMode") or os.environ.get("VOICE_MODE", "budget")).lower()
    session = await build_session(voice_mode, persona_voice)

    witness = WitnessPersona(
        persona_name,
        character_name,
        persona_description,
        session_mood,
        conversation_id,
        conversion_threshold=conversion_threshold,
        chat_ctx=initial_ctx if prior_messages else None,
    )

    await session.start(room=ctx.room, agent=witness)

    logger.info("Agent session started for room: %s", ctx.room.name)

    # NOTE: Transcripts are saved by WitnessPersona.on_user_turn_completed (user side,
    # called directly by the framework) and by the "conversation_item_added" session
    # event below (assistant side — on_agent_turn_completed was removed from the Agent
    # base class in livekit-agents 1.8). Each fires exactly once per finalized item, so
    # this does not double-save.
    # The realtime voice model never calls on_user_turn_completed, so the witness's
    # words were never saved. Save them from the transcription events instead.
    @session.on("conversation_item_added")
    def _on_conversation_item_added(ev: ConversationItemAddedEvent) -> None:
        role = getattr(ev.item, "role", None)
        if role == "assistant":
            witness.save_assistant_turn(ev.item.text_content)
        elif role == "user":
            witness.save_user_turn(ev.item.text_content)

    @session.on("user_input_transcribed")
    def _on_user_input_transcribed(ev) -> None:
        # Budget mode hears a sentence in several pieces; the whole turn is saved once,
        # from conversation_item_added, so the transcript and the score aren't cluttered.
        if voice_mode != "budget" and getattr(ev, "is_final", False):
            witness.save_user_turn(getattr(ev, "transcript", ""))

    # Trigger the persona to greet the user first (system prompt already instructs agent to speak first)
    try:
        await session.generate_reply()
    except Exception as e:
        logger.warning("Could not trigger initial greeting: %s", e)

    # --- Cost controls: time limit and hanging up on silence ---------------------------
    loop = asyncio.get_running_loop()
    started_at = loop.time()
    state = {"last_activity": loop.time(), "agent_speaking": False, "asked_still_there": False,
             "warned": False, "ending": False}

    def _mark_activity() -> None:
        state["last_activity"] = loop.time()
        state["asked_still_there"] = False

    @session.on("user_input_transcribed")
    def _on_user_speech(ev) -> None:
        _mark_activity()

    @session.on("user_state_changed")
    def _on_user_state(ev) -> None:
        if getattr(ev, "new_state", None) == "speaking":
            _mark_activity()

    @session.on("agent_state_changed")
    def _on_agent_state(ev) -> None:
        new_state = getattr(ev, "new_state", None)
        state["agent_speaking"] = new_state == "speaking"
        if new_state in ("listening", "speaking"):
            # Silence is counted from when the persona finishes talking.
            state["last_activity"] = loop.time()

    async def _say(instructions: str) -> None:
        try:
            handle = session.generate_reply(instructions=instructions)
            await asyncio.wait_for(asyncio.shield(asyncio.ensure_future(_await_handle(handle))), timeout=20)
        except Exception as exc:
            logger.warning("Could not speak line: %s", exc)

    async def _await_handle(handle) -> None:
        if hasattr(handle, "wait_for_playout"):
            await handle.wait_for_playout()
        else:
            await handle

    async def _end_call(reason: str) -> None:
        if state["ending"]:
            return
        state["ending"] = True
        logger.info("Ending call (%s): room=%s", reason, ctx.room.name)
        await _say(
            "Our conversation has to end now. Say a short, warm goodbye in character (one or two "
            "sentences), thanking them for talking with you. Do not ask a question."
        )
        await asyncio.sleep(1.0)
        await loop.run_in_executor(None, end_room_in_app, ctx.room.name)

    async def _watchdog() -> None:
        while not state["ending"]:
            await asyncio.sleep(3)
            now = loop.time()
            elapsed = now - started_at
            if elapsed >= max_call_seconds:
                await _end_call("time limit")
                return
            if (not state["warned"] and max_call_seconds > WRAP_UP_WARNING_SECONDS * 2
                    and elapsed >= max_call_seconds - WRAP_UP_WARNING_SECONDS):
                state["warned"] = True
                await _say(
                    "Naturally and briefly, in character, mention that you only have a couple more "
                    "minutes to talk today, then keep the conversation going."
                )
                _mark_activity()
                continue
            if state["agent_speaking"]:
                continue
            silent_for = now - state["last_activity"]
            if not state["asked_still_there"] and silent_for >= IDLE_CHECK_SECONDS:
                state["asked_still_there"] = True
                await _say("The other person has gone quiet for a while. Briefly ask, in character, if they're still there.")
                state["last_activity"] = loop.time()
                state["asked_still_there"] = True
            elif state["asked_still_there"] and silent_for >= IDLE_HANGUP_SECONDS:
                await _end_call("silence")
                return

    watchdog = asyncio.create_task(_watchdog())

    async def _on_shutdown() -> None:
        state["ending"] = True
        watchdog.cancel()
        seconds = int(loop.time() - started_at)
        await loop.run_in_executor(None, report_voice_usage, conversation_id, ctx.room.name, seconds)

    ctx.add_shutdown_callback(_on_shutdown)


if __name__ == "__main__":
    cli.run_app(
        WorkerOptions(
            entrypoint_fnc=entrypoint,
            # Test copies set LIVEKIT_AGENT_NAME so they never pick up live calls.
            agent_name=os.environ.get("LIVEKIT_AGENT_NAME", "gracetalk-agent"),
        )
    )
