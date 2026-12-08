import express, { type Express } from "express";
import { createServer, type Server } from "http";
import { setupAuth, registerAuthRoutes } from "./replit_integrations/auth";
import { storage } from "./storage";
import { api } from "@shared/routes";
import { genderToVoice, DIFFICULTY_CONFIG } from "@shared/models/persona";
import { z } from "zod";
import OpenAI from "openai";
import { ensureCompatibleFormat, speechToText } from "./replit_integrations/audio";
import { AccessToken, RoomServiceClient, AgentDispatchClient } from "livekit-server-sdk";
import rateLimit from "express-rate-limit";
import { registerAccountRoutes, runAccountMigrations, getSetting, setSetting } from "./accountRoutes";
import { realFirstName } from "@shared/personaDisplay";
import { runTrialMigrations, registerTrialRoutes, requireActiveTrial, allowedCallSeconds, recordVoiceUsage, voiceSecondsUsed, TRIAL_VOICE_MINUTES, FREE_VOICE_MINUTES_PER_MONTH } from "./trial";
import { WORLDVIEW_PERSONAS } from "./worldviewPersonas";
import { APOLOGETICS_BRIEF } from "./apologeticsBrief";
import { FREE_FOR_EVERYONE, runBillingMigrations, registerBillingRoutes, hasPremium, isPremiumPersona, premiumPersonaBlocked, PREMIUM_REQUIRED_MESSAGE } from "./billing";

const openai = new OpenAI({
  apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
  baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
});

const CHARACTER_NAMES: Record<string, { female: string; male: string }> = {
  "The Open Heart":        { female: "Sarah",   male: "Ethan"   },
  "The Spiritual Agnostic":{ female: "Jessica", male: "Ryan"    },
  "The Professional":      { female: "Lisa",    male: "David"   },
  "Hurt by the Church":    { female: "Rachel",  male: "Nathan"  },
  "The Skeptical Atheist": { female: "Emma",    male: "Marcus"  },
  "Doubting Thomas":       { female: "Jordan",  male: "Thomas"  },
  "Pete":                  { female: "Jordan",  male: "Pete"    },
  "Gary":                  { female: "Jordan",  male: "Gary"    },
  "Gary Goodguy":          { female: "Jordan",  male: "Gary"    },
  "The Jehovah's Witness":  { female: "Deborah", male: "Daniel"  },
  "The Latter-day Saint":   { female: "Emily",   male: "Tyler"   },
  "The Devout Muslim":      { female: "Amina",   male: "Omar"    },
  "The Jewish Neighbor":    { female: "Miriam",  male: "Ari"     },
  "The Devout Catholic":    { female: "Maria",   male: "Tony"    },
};

function getCharacterName(personaName: string, gender?: string | null): string {
  // Case-insensitive lookup so "PETE", "Doubting THOMAS" etc. still match
  const key = Object.keys(CHARACTER_NAMES).find(k => k.toLowerCase() === personaName.toLowerCase());
  if (key) return gender === "male" ? CHARACTER_NAMES[key].male : CHARACTER_NAMES[key].female;
  // Custom personas: always use the real name the user typed ("Test Neighbor Joe" -> "Joe").
  // Only role labels like "The Skeptic" fall back to a generic name.
  if (!/^the\s/i.test(personaName.trim())) {
    const real = realFirstName(personaName);
    if (real) return real;
  }
  return gender === "male" ? "Alex" : "Jordan";
}

const MALE_VOICE_IDS = new Set(["Rex", "Leo", "Orion", "Vale"]);
function genderFromVoice(voice?: string | null): "male" | "female" {
  return voice && MALE_VOICE_IDS.has(voice) ? "male" : "female";
}

// Shared speaking style so personas sound like real people, not assistants.
const HUMAN_STYLE = `HOW TO TALK — sound like a real person, not an assistant:
- Usually reply in 1 to 3 short sentences, the way people really talk.
- Often ask a question back, so it feels like a two-way conversation.
- Never use assistant phrases like "feel free to let me know", "If there's anything else you'd like to discuss", "I'm here to help", "Great question" or "Thanks for sharing".
- Don't repeat back or summarize what the other person just said. Just respond to it.
- Use plain, everyday words and contractions. No lists, headings or bullet points.
- Do not use profanity or crude language.`;

const DEMO_MESSAGE_LIMIT = 8;

const SESSION_MOODS: Record<number, string[]> = {
  1: [
    "Today you're particularly open and seeking — you've been thinking about life's big questions more than usual.",
    "You're in your usual curious, searching state of mind.",
    "You're a bit distracted and less focused than usual, though still open to connection.",
    "Something happened recently that has you feeling more hopeful and receptive than normal.",
    "You're feeling a little guarded today — you've had some disappointments lately and aren't sure you want to go deep.",
  ],
  2: [
    "You recently had a meaningful personal spiritual experience and are feeling confident in your path.",
    "You're in your usual place — spiritual but firmly not religious.",
    "You're a bit more open today — you've been quietly wondering whether your current spirituality is really enough.",
    "You feel more spiritually settled than usual and are less interested in exclusive religious claims.",
    "You attended a yoga retreat last weekend and are feeling particularly grounded in your own spiritual framework.",
  ],
  3: [
    "Work has been especially demanding lately and you have even less mental space for spiritual topics than normal.",
    "You're in your usual busy-but-functional state — faith just isn't something you spend time on.",
    "You just had a rare quiet weekend and are slightly more reflective than normal.",
    "A close friend recently went through a health scare and you've been privately thinking more about meaning.",
    "You're running behind on a deadline and are particularly short on patience for anything that feels irrelevant.",
  ],
  4: [
    "Something this week triggered an old memory from church and the wounds feel particularly fresh today.",
    "You're in your usual guarded-but-surviving mode.",
    "You've been doing some inner work lately and are marginally more open to processing the past.",
    "You saw another church scandal in the news and are feeling especially cynical about religion.",
    "You've had a decent week and are slightly less on edge than usual — but still very guarded.",
  ],
  5: [
    "You've just finished reading a new book on atheism and feel intellectually sharp and confident today.",
    "You're in your usual rational, evidence-based mindset.",
    "You recently heard an interesting argument you hadn't considered before and are quietly curious — though you won't show it easily.",
    "You're feeling particularly uninterested in this topic today — you've had this conversation too many times and it rarely goes anywhere.",
    "You just listened to a debate podcast and are feeling especially well-armed with counter-arguments.",
  ],
};

function getSessionMood(difficulty: number, lastMoodIndex?: number | null): { mood: string; index: number } {
  const options = SESSION_MOODS[difficulty] ?? SESSION_MOODS[3];
  const available = options.map((_, i) => i).filter(i => i !== lastMoodIndex);
  const index = available[Math.floor(Math.random() * available.length)];
  return { mood: options[index], index };
}

function varyThreshold(base: number, lastMoodIndex?: number | null): number {
  const deltas = [-1, 0, 1];
  const available = deltas.filter((_, i) => i !== (lastMoodIndex !== null && lastMoodIndex !== undefined ? lastMoodIndex % 3 : -1));
  const delta = available[Math.floor(Math.random() * available.length)];
  return Math.max(2, Math.min(8, base + delta));
}

function extractJSON(raw: string): string {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end !== -1) return text.slice(start, end + 1);
  return text;
}

export async function registerRoutes(httpServer: Server, app: Express): Promise<Server> {
  // Set up auth
  await setupAuth(app);
  registerAuthRoutes(app);

  // Body parser with 50MB limit for audio payloads
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ extended: false, limit: "50mb" }));

  // Account: delete account, forgot/reset password
  await runAccountMigrations();
  await runTrialMigrations();
  await runBillingMigrations();
  registerAccountRoutes(app);

  // Middleware to ensure user is authenticated
  const requireAuth = (req: any, res: any, next: any) => {
    if (req.isAuthenticated()) {
      return next();
    }
    res.status(401).json({ message: "Unauthorized" });
  };

  // --- Personas ---
  const DEFAULT_PERSONA_DIFFICULTY: Record<string, number> = {
    "The Open Heart": 1,
    "The Spiritual Agnostic": 2,
    "The Professional": 3,
    "Hurt by the Church": 4,
    "The Skeptical Atheist": 5,
    ...Object.fromEntries(WORLDVIEW_PERSONAS.map((p) => [p.name, p.difficulty])),
  };

  app.get(api.personas.list.path, requireAuth, async (req, res) => {
    const userId = (req.user as any).id;
    let personas = await storage.listPersonas(userId);
    if (personas.length === 0) {
      await storage.seedDefaultPersonas(userId);
      personas = await storage.listPersonas(userId);
    } else if (await storage.addMissingWorldviewPersonas(userId)) {
      // Existing accounts get the new worldview personas once.
      personas = await storage.listPersonas(userId);
    }
    // Fix difficulty for default personas that may have wrong values.
    // Voice/gender are user-configurable and are intentionally not auto-corrected here.
    for (const persona of personas) {
      const expectedDifficulty = DEFAULT_PERSONA_DIFFICULTY[persona.name];
      if (expectedDifficulty !== undefined && persona.difficulty !== expectedDifficulty) {
        await storage.updatePersona(persona.id, { difficulty: expectedDifficulty });
        persona.difficulty = expectedDifficulty;
      }
    }
    // Worldview personas and custom personas are GraceTalk Premium.
    const premium = await hasPremium(req.user as any);
    res.json(personas.map((p) => {
      const isPremium = isPremiumPersona(p);
      return { ...p, premium: isPremium && !FREE_FOR_EVERYONE, locked: isPremium && !premium };
    }));
  });

  app.post(api.personas.create.path, requireAuth, async (req, res) => {
    if (!(await hasPremium(req.user as any))) {
      return res.status(402).json({ message: PREMIUM_REQUIRED_MESSAGE, premiumRequired: true });
    }
    try {
      const input = api.personas.create.input.parse(req.body);
      const persona = await storage.createPersona({
        ...input,
        userId: (req.user as any).id,
      });
      res.status(201).json(persona);
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ message: error.errors[0].message });
      } else {
        res.status(500).json({ message: "Internal server error" });
      }
    }
  });

  app.get(api.personas.get.path, requireAuth, async (req, res) => {
    const persona = await storage.getPersona(Number(req.params.id));
    if (!persona || persona.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Persona not found" });
    }
    res.json(persona);
  });

  app.patch(api.personas.update.path, requireAuth, async (req, res) => {
    const persona = await storage.getPersona(Number(req.params.id));
    if (!persona || persona.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Persona not found" });
    }
    const { gender, voice, difficulty } = req.body;
    const updateData: Record<string, any> = {};
    if (gender !== undefined) {
      if (gender !== "female" && gender !== "male") {
        return res.status(400).json({ message: "gender must be 'female' or 'male'" });
      }
      updateData.gender = gender;
    }
    if (voice !== undefined) {
      const validVoices = ["Aria", "Eve", "Cove", "Sal", "Aurora", "Leo", "Rex", "Orion", "Vale"];
      if (!validVoices.includes(voice)) {
        return res.status(400).json({ message: "invalid voice" });
      }
      updateData.voice = voice;
    }
    if (difficulty !== undefined) {
      const d = Number(difficulty);
      if (!Number.isInteger(d) || d < 1 || d > 5) {
        return res.status(400).json({ message: "difficulty must be 1–5" });
      }
      updateData.difficulty = d;
    }
    const updated = await storage.updatePersona(Number(req.params.id), updateData);
    res.json(updated);
  });

  app.delete(api.personas.delete.path, requireAuth, async (req, res) => {
    const persona = await storage.getPersona(Number(req.params.id));
    if (!persona || persona.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Persona not found" });
    }
    await storage.deletePersona(Number(req.params.id));
    res.status(204).send();
  });

  // --- Conversations ---
  app.get(api.conversations.list.path, requireAuth, async (req, res) => {
    const conversations = await storage.listConversations((req.user as any).id);
    res.json(conversations);
  });

  app.post(api.conversations.create.path, requireAuth, requireActiveTrial, async (req, res) => {
    const { personaId } = req.body;
    const persona = await storage.getPersona(personaId);
    if (!persona || persona.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Persona not found" });
    }
    if (await premiumPersonaBlocked(req.user, persona)) {
      return res.status(402).json({ message: PREMIUM_REQUIRED_MESSAGE, premiumRequired: true });
    }

    const userId = (req.user as any).id;

    // Always create a fresh conversation — never reuse old ones
    const conversation = await storage.createConversation(
      userId,
      personaId,
      `Chat with ${persona.name}`
    );
    res.status(201).json(conversation);
  });

  app.get(api.conversations.get.path, requireAuth, async (req, res) => {
    const conversation = await storage.getConversation(Number(req.params.id));
    if (!conversation || conversation.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Conversation not found" });
    }
    const [messages, feedback] = await Promise.all([
      storage.getMessages(conversation.id),
      storage.getFeedback(conversation.id),
    ]);
    res.json({ ...conversation, messages, hasFeedback: !!feedback });
  });

  app.delete("/api/conversations", requireAuth, async (req, res) => {
    await storage.deleteAllUserConversations((req.user as any).id);
    res.status(204).send();
  });

  app.delete("/api/conversations/:id", requireAuth, async (req, res) => {
    const conversation = await storage.getConversation(Number(req.params.id));
    if (!conversation || conversation.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Not found" });
    }
    await storage.deleteConversation(Number(req.params.id));
    res.status(204).send();
  });

  // --- Messages & AI ---
  app.post(api.conversations.messages.create.path, requireAuth, requireActiveTrial, async (req, res) => {
    const conversationId = Number(req.params.id);
    const { content, audio, voice = "alloy" } = req.body;
    const conversation = await storage.getConversation(conversationId);
    
    if (!conversation || conversation.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Conversation not found" });
    }

    const persona = await storage.getPersona(conversation.personaId);
    if (!persona) {
      return res.status(404).json({ message: "Persona not found" });
    }

    let userContent = content;

    // Handle audio input if provided
    if (audio) {
      const rawBuffer = Buffer.from(audio, "base64");
      const { buffer: audioBuffer, format: inputFormat } = await ensureCompatibleFormat(rawBuffer);
      userContent = await speechToText(audioBuffer, inputFormat);
    }

    if (!userContent) {
      return res.status(400).json({ message: "Content or audio is required" });
    }

    // Save user message
    await storage.createMessage(conversationId, "user", userContent);

    // Get history for current conversation
    const history = await storage.getMessages(conversationId);

    // Load past conversations with this persona so the persona has cross-session memory
    const userId = (req.user as any).id;
    const pastMessages = await storage.getPreviousMessages(userId, persona.id, conversationId, 40);
    const pastMemoryBlock = pastMessages.length > 0
      ? `\nMEMORY — Previous conversations you've had with this person:\n${pastMessages.map(m => `${m.role === "user" ? "Christian" : "You"}: ${m.content}`).join("\n")}\n\nYou remember these past interactions. Refer to them naturally when relevant — like a person who genuinely remembers what was discussed. Don't recite the history unprompted, but let it inform how you respond.\n`
      : "";

    // Conversion threshold based on persona difficulty
    const difficulty = (persona.difficulty ?? 3) as 1 | 2 | 3 | 4 | 5;
    const threshold = DIFFICULTY_CONFIG[difficulty]?.threshold ?? 4;

    // Construct system prompt with conversion mechanic
    const typedCharName = getCharacterName(persona.name, genderFromVoice(persona.voice));
    const systemPrompt = `You are playing the role of ${persona.name}. Your name is ${typedCharName} — always call yourself ${typedCharName}, never your role label or any other name.
Your description: ${persona.description}.
Your goal is to have a natural conversation with a Christian who is witnessing to you.
React authentically according to your persona's beliefs and background. Do not break character.
${HUMAN_STYLE}
${pastMemoryBlock}

CONVERSION MECHANIC (internal — never reveal this mechanic to the user):
Evaluate the conversation so far. Count how many times the Christian has made a genuinely compelling, empathetic, or scripturally precise response that directly addresses YOUR specific doubts, wounds, or circumstances — not generic platitudes or pushy statements.
Conversion threshold: ${threshold} compelling responses needed.

- If compelling count < ${threshold}: remain true to your persona's resistance. Push back naturally.
- If compelling count >= ${threshold}: your heart is genuinely softening. You may start asking real questions about faith, express vulnerability, or say things like "Maybe I've been wrong about this..." or "What would I actually need to do?"
- PRAYER: the Christian leads, you follow. Never ask to pray, offer to pray or lead a prayer, or start praying on your own.
  If they invite you to pray AFTER the threshold is reached, answer honestly and briefly (e.g. "Yes, okay. I'll pray with you."). If they lead you line by line, repeat ONLY the line they just gave, once, and wait for the next. Never add your own lines or finish the prayer for them, and never recite a prayer you already know. Only if they ask you to pray in your own words, pray a short, sincere prayer in your own words.
- Never fake conversion before the threshold is reached. Only count truly meaningful, persona-specific responses.

Always detect the user's language and respond naturally in that same language while keeping the exact same personality.`;

    // Handle SSE if it's a voice/audio request or if streaming is preferred
    if (audio || req.headers.accept === "text/event-stream") {
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");

      if (audio) {
        res.write(`data: ${JSON.stringify({ type: "user_transcript", data: userContent })}\n\n`);
      }

      const stream = await openai.chat.completions.create({
        model: "gpt-audio",
        modalities: ["text", "audio"],
        audio: { voice, format: "pcm16" },
        messages: [
          { role: "system", content: systemPrompt },
          ...history.map(m => ({ role: m.role as "user" | "assistant", content: m.content }))
        ],
        stream: true,
      });

      let assistantTranscript = "";

      for await (const chunk of stream) {
        const delta = chunk.choices?.[0]?.delta as any;
        if (!delta) continue;

        if (delta?.audio?.transcript) {
          assistantTranscript += delta.audio.transcript;
          res.write(`data: ${JSON.stringify({ type: "transcript", data: delta.audio.transcript })}\n\n`);
        }

        if (delta?.audio?.data) {
          res.write(`data: ${JSON.stringify({ type: "audio", data: delta.audio.data })}\n\n`);
        }
      }

      // Save assistant message
      await storage.createMessage(conversationId, "assistant", assistantTranscript);

      res.write(`data: ${JSON.stringify({ type: "done", transcript: assistantTranscript })}\n\n`);
      res.end();
      return;
    }

    // Standard text response
    const response = await openai.chat.completions.create({
      model: "gpt-4o",
      messages: [
        { role: "system", content: systemPrompt },
        ...history.map(m => ({ role: m.role as "user" | "assistant", content: m.content }))
      ],
    });

    const assistantContent = response.choices[0].message.content || "I'm thinking...";
    
    // Save assistant message
    const assistantMessage = await storage.createMessage(conversationId, "assistant", assistantContent);

    res.status(201).json(assistantMessage);
  });

  // --- Feedback ---
  const feedbackInFlight = new Map<number, Promise<any>>();
  app.post(api.conversations.feedback.generate.path, requireAuth, async (req, res) => {
    const conversationId = Number(req.params.id);
    const conversation = await storage.getConversation(conversationId);
    if (!conversation || conversation.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Conversation not found" });
    }

    // Score each conversation only once at a time: a second request that arrives
    // while the first is still running gets the same result instead of a new score.
    const inFlight = feedbackInFlight.get(conversationId);
    if (inFlight) {
      try { return res.status(201).json(await inFlight); }
      catch { return res.status(500).json({ message: "Could not generate feedback" }); }
    }
    const job = generateFeedbackFor(req, conversation);
    feedbackInFlight.set(conversationId, job);
    try {
      res.status(201).json(await job);
    } catch (err) {
      console.error("feedback generation failed", err);
      res.status(500).json({ message: "Could not generate feedback" });
    } finally {
      feedbackInFlight.delete(conversationId);
    }
  });

  async function generateFeedbackFor(req: any, conversation: any) {
    const conversationId = conversation.id;

    const messages = await storage.getMessages(conversationId);
    const persona = await storage.getPersona(conversation.personaId);

    const difficulty = (persona?.difficulty ?? 3) as 1 | 2 | 3 | 4 | 5;
    const diffLabel = DIFFICULTY_CONFIG[difficulty]?.label ?? "Challenging";

    const userTurns = messages.filter(m => m.role === "user").length;
    const missingWitnessSide = userTurns === 0 && messages.some(m => m.role === "assistant");

    // System prompt for coaching — returns structured JSON with score
    const feedbackPrompt = `You are a compassionate biblical coach analyzing a witnessing conversation.
GraceTalk exists to teach Christians how to share the gospel, to encourage them to witness, and to
evaluate and improve their witness. Your feedback should leave the Witness better equipped and more
eager to share their faith again: teach specifically, praise what was faithful, and encourage.
Analyze the conversation between a Christian witness ("Witness") and ${persona?.name} ("Persona").
The Witness is the person practicing; the Persona is the character they are talking with. Never confuse the two.
Persona Description: ${persona?.description}.
Persona Difficulty: ${diffLabel} (${difficulty}/5).

THE GOAL IS A FAITHFUL WITNESS, NOT A CONVERSION. A witness plants seeds and trusts God with
the results. Score the Witness on faithfulness, not on whether the Persona prayed or believed.
Never lower the score because the Persona did not convert.

We want to encourage an organic, Spirit-dependent, Scripture-based gospel presentation that is
considerate and compelling — a clear, bold witness that uses Scripture, logic and love.

ANY FAITHFUL METHOD IS WELCOME. The Romans Road, the Four Spiritual Laws, the Way of the Master
(using God's law to show sin before grace), or simply sharing naturally in one's own words — God
uses all of them. Never mark someone down for which method they chose, and don't push them toward a
different one. Evaluate whether the gospel was clear, true to Scripture and lovingly delivered.

A faithful witness:
1. Shares a clear, compelling gospel message — who Jesus is, our sin, His death and resurrection, and salvation by grace through faith — boldly yet humbly.
2. Is polite, patient and considerate — respectful, never pushy, argumentative or condescending; never belittles the person's faith or lack of faith. Winning an argument is not witnessing.
3. Shows genuine interest in the person — listens, remembers what they said, responds to their story.
4. Asks good questions to understand the person and draw them out.
5. Shares a personal testimony of what Christ has done.
6. Uses Scripture (and sound reasoning where it helps) — truth spoken in love.
7. Encourages repentance and faith in Jesus — a clear, gentle invitation to respond. Kind but thought-provoking questions that invite a decision count here: asking someone to receive Christ, or, if they aren't ready, to admit they could be wrong and be willing to find out whether God is real (John 7:17: "If anyone is willing to do God's will, he will know"), including asking God sincerely to show himself.

Scoring rubric (1–10):
- 1–2: Unfaithful or harmful — pushy, disrespectful, or no real gospel content
- 3–4: Developing — kind but the gospel was unclear or missing, or several elements absent
- 5–6: Partial — some good elements but missing a clear gospel or an invitation to repentance and faith
- 7–8: Faithful (PASSING) — clear gospel, considerate and genuinely interested, asked questions, and included testimony and/or Scripture and an invitation to repentance and faith
- 9–10: Exemplary — all seven elements done well and woven naturally into a caring conversation
A Witness who covers the seven elements well earns 7 or higher even if the Persona stays unconvinced.
In scoreBreakdown, name which of the seven elements were present and which were missing.

CONVERSION DETECTION — READ THE FULL TRANSCRIPT CAREFULLY before deciding.
Set "converted": true if ANY of these appear in the Persona's messages:
- The sinner's prayer or any version of it ("Lord Jesus, I know that I am a sinner..." or similar)
- Words like "Amen", "I accept Jesus", "I believe in Christ", "I want to follow Jesus", "I receive Christ"
- The persona agreeing to pray, accepting an invitation to pray, or praying aloud with the witness
- Any statement where the persona gives their life to God or receives Christ as Savior
- IMPORTANT: If you see prayer language or "Amen" anywhere in the Persona's messages, that IS a conversion. Do NOT set converted to false if the persona prayed.

A conversion is cause for rejoicing and kudos, but the score still reflects the faithfulness of the witness.
If the transcript is empty or very short, set converted to false and score to 1.

SPECIAL KUDOS — look for these relational gestures in the Witness's messages:
- Inviting the persona to church ("would you like to come to church", "join me this Sunday", etc.)
- Offering or giving the persona a Bible ("I'd love to give you a Bible", "can I bring you a Bible", etc.)
These are warm, relationship-building acts that go beyond words. If you detect one, set the corresponding kudos flag and add a warm, specific sentence in generalFeedback praising it.

Return ONLY valid JSON with exactly these fields (no markdown, no code fences):
{
  "generalFeedback": "2-3 sentence overall analysis",
  "strengths": "markdown bullet list of 2-4 things the witness did well",
  "improvements": "markdown bullet list of 2-4 specific ways to improve for THIS persona",
  "biblicalReferences": "markdown list of 2-4 scriptures that could have been effective, with brief why",
  "score": <integer 1-10>,
  "scoreBreakdown": "1-2 sentence explanation of the score",
  "converted": <true or false>,
  "kudos": { "invitedToChurch": <true or false>, "offeredBible": <true or false> },
  "youtubeSearches": { "<short 3-6 word label>": "<YouTube search query>", ... }
}
For youtubeSearches, include one entry per improvement point — a short label (3-6 words) mapped to a specific YouTube search query (e.g. "Responding to problem of evil", "Sharing faith with atheists apologetics"). Omit if there are no improvements.
${missingWitnessSide ? `
NOTE: This was a voice call and the Witness's spoken words were not captured — only the Persona's side is in the transcript. Judge the Witness by how the Persona responded (openness, questions answered, whether they prayed). Do NOT criticize the Witness for things you cannot see, and do not lower the score because their words are missing.` : ""}
Keep the tone warm, constructive, and encouraging. Be specific to this persona's background.`;

    const response = await openai.chat.completions.create({
      model: "gpt-4o",
      messages: [
        { role: "system", content: feedbackPrompt },
        { role: "user", content: JSON.stringify(messages.map(m => ({ speaker: m.role === "user" ? "Witness" : "Persona", content: m.content }))) }
      ],
    });

    const raw = extractJSON(response.choices[0].message.content || "{}");

    let parsed: any = {};
    let parsedOk = true;
    try { parsed = JSON.parse(raw); } catch { parsedOk = false; parsed = { generalFeedback: raw, strengths: "", improvements: "", biblicalReferences: "", score: null, converted: false }; }

    // The app's own prayer detection (voice agent) is authoritative for "converted".
    // Conversion is celebrated but doesn't change the score — scoring is about faithful witness.
    const fresh = await storage.getConversation(conversationId);
    if (fresh?.converted === true || conversation.converted === true) parsed.converted = true;

    const feedback = await storage.createFeedback(conversationId, parsedOk ? JSON.stringify(parsed) : raw);

    // Mark conversation converted if the persona prayed the sinner's prayer
    if (parsed.converted === true) {
      await storage.markConversationConverted(conversationId);
    }

    // Update user progress with the score and mood used this session
    if (parsed.score != null) {
      const userId = (req.user as any).id;
      const moodIndex = typeof req.body.moodIndex === "number" ? req.body.moodIndex : undefined;
      // A level is passed with a faithful witness (score 7+), whether or not the persona converted.
      await storage.upsertUserProgress(userId, conversation.personaId, parsed.score, moodIndex);
    }

    return { ...feedback, ...parsed };
  }

  app.get(api.conversations.feedback.get.path, requireAuth, async (req, res) => {
    const conversationId = Number(req.params.id);
    const conversation = await storage.getConversation(conversationId);
    if (!conversation || conversation.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Conversation not found" });
    }
    
    const feedback = await storage.getFeedback(conversationId);
    if (!feedback) {
      return res.status(404).json({ message: "Feedback not found" });
    }

    let parsed: any = {};
    try { parsed = JSON.parse(extractJSON(feedback.content)); } catch { parsed = { generalFeedback: feedback.content, strengths: "", improvements: "", biblicalReferences: "", score: null, converted: false }; }
    res.json({ ...feedback, ...parsed });
  });

  // --- Help Button (mid-conversation coaching) ---
  app.post("/api/conversations/:id/help", requireAuth, requireActiveTrial, async (req, res) => {
    const conversationId = Number(req.params.id);
    const conversation = await storage.getConversation(conversationId);
    if (!conversation || conversation.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Conversation not found" });
    }
    const persona = await storage.getPersona(conversation.personaId);
    const messages = await storage.getMessages(conversationId);

    const coachPrompt = `You are a biblical witnessing coach and Christian apologist helping a believer in the middle of a practice conversation.
They are talking with a persona: ${persona?.name} — ${persona?.description}.

Read the conversation and give the believer ONE or TWO sentences they can say RIGHT NOW in reply to the persona's last point or question.
- If the persona raised an objection or question (God's existence, the Bible's reliability, the resurrection, evolution or the age of the earth, suffering, Islam, Mormonism, Jehovah's Witnesses, Catholicism, Judaism, other religions), answer it with one concrete, accurate fact or argument from Christian apologetics, history, science or Scripture, so the believer learns the answer by saying it. Name the evidence specifically (for example a fulfilled prophecy and its reference, fine-tuning, the empty tomb, a manuscript fact, a verse).
- Otherwise, move toward the gospel: a sincere question, a line of personal testimony, a Scripture, or a gentle invitation to repent and believe, or at least to be open to God showing himself (John 7:17).
- Be kind and respectful, never argumentative or mocking; ending with a gentle question is often best.
- Only state facts you are confident are accurate; never invent quotes, statistics or references.
Start with "Try:" followed by the exact words in quotes. No preamble, no explanation, no links, at most two sentences.

Reference notes:
${APOLOGETICS_BRIEF}`;

    const response = await openai.chat.completions.create({
      model: "gpt-4o",
      messages: [
        { role: "system", content: coachPrompt },
        { role: "user", content: JSON.stringify(messages.slice(-10).map(m => ({ role: m.role === "assistant" ? "persona" : "believer", content: m.content }))) },
      ],
      max_tokens: 140,
    });

    const hint = response.choices[0].message.content || "";
    res.json({ hint });
  });

  // --- User Progress ---
  app.get("/api/user/progress", requireAuth, async (req, res) => {
    const userId = (req.user as any).id;
    const progress = await storage.getUserProgress(userId);
    res.json(progress);
  });

  // --- User Stats ---
  app.get("/api/user/stats", requireAuth, async (req, res) => {
    const userId = (req.user as any).id;
    const [convRows, progressRows, allPersonas] = await Promise.all([
      storage.listConversations(userId),
      storage.getUserProgress(userId),
      storage.listPersonas(userId),
    ]);

    const totalConversations = convRows.length;
    const personasPracticed = new Set(convRows.map(c => c.personaId)).size;
    const passRate = progressRows.length > 0
      ? Math.round((progressRows.filter(p => p.passed).length / progressRows.length) * 100)
      : 0;
    const conversionsAchieved = convRows.filter(c => c.converted).length;

    const bestScores = progressRows.map(p => ({
      personaId: p.personaId,
      personaName: allPersonas.find(pe => pe.id === p.personaId)?.name ?? "Unknown",
      bestScore: p.bestScore,
      passed: p.passed,
      attempts: p.attempts,
    }));

    res.json({ totalConversations, personasPracticed, passRate, conversionsAchieved, bestScores });
  });

  // --- User Activity Feed ---
  app.get("/api/user/activity", requireAuth, async (req, res) => {
    const userId = (req.user as any).id;
    const activity = await storage.getUserActivity(userId, 20);
    res.json(activity);
  });

  // --- User Testimonials ---
  app.post("/api/testimonials", requireAuth, async (req, res) => {
    const userId = (req.user as any).id;
    const user = req.user as any;
    const { content } = req.body;
    if (!content?.trim()) return res.status(400).json({ message: "content required" });
    const displayName = [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email?.split("@")[0] || "Anonymous";
    const testimonial = await storage.createTestimonial(userId, displayName, user.email ?? null, content.trim());
    res.status(201).json(testimonial);
  });

  // --- Voice Transcript Fallback ---
  app.post("/api/conversations/:id/voice-transcript", requireAuth, async (req, res) => {
    const conversationId = Number(req.params.id);
    const conversation = await storage.getConversation(conversationId);
    if (!conversation || conversation.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Not found" });
    }
    const { segments } = req.body as { segments: Array<{ role: string; text: string }> };
    if (!Array.isArray(segments)) return res.status(400).json({ message: "segments array required" });
    await storage.saveVoiceTranscriptFallback(conversationId, segments);
    res.status(204).send();
  });

  // --- Admin ---
  const requireAdmin = (req: any, res: any, next: any) => {
    const adminId = process.env.ADMIN_USER_ID;
    if (!adminId) return res.status(503).json({ message: "Admin not configured" });
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    if ((req.user as any).id !== adminId) return res.status(403).json({ message: "Forbidden" });
    next();
  };

  registerTrialRoutes(app, requireAuth, requireAdmin);
  registerBillingRoutes(app, requireAuth);

  // Owner switch between the natural (realtime) voice and the cheaper (budget) voice.
  app.get("/api/admin/voice-mode", requireAdmin, async (_req, res) => {
    res.json({ mode: await getSetting<string>("voice_mode", "budget") });
  });
  app.put("/api/admin/voice-mode", requireAdmin, async (req, res) => {
    const mode = req.body?.mode === "budget" ? "budget" : "realtime";
    await setSetting("voice_mode", mode);
    res.json({ mode });
  });

  app.get("/api/admin/stats", requireAdmin, async (_req, res) => {
    const [totalUsers, totalConversations, prayerMoments, recentConversations, personaStats, conversationPeriods, userPeriods] = await Promise.all([
      storage.countAllUsers(),
      storage.countAllConversations(),
      storage.countConvertedConversations(),
      storage.getRecentConversations(20),
      storage.getPersonaStats(),
      storage.getConversationPeriodStats(),
      storage.getUserPeriodStats(),
    ]);
    res.json({ totalUsers, totalConversations, prayerMoments, recentConversations, personaStats, conversationPeriods, userPeriods });
  });

  app.get("/api/admin/users", requireAdmin, async (_req, res) => {
    const allUsers = await storage.listAllUsers();
    res.json(allUsers.map(u => ({
      id: u.id,
      email: u.email,
      firstName: u.firstName,
      lastName: u.lastName,
      createdAt: u.createdAt,
    })));
  });

  app.get("/api/admin/personas", requireAdmin, async (_req, res) => {
    const all = await storage.listAllPersonas();
    res.json(all);
  });

  app.post("/api/admin/personas", requireAdmin, async (req, res) => {
    const adminId = process.env.ADMIN_USER_ID!;
    const { name, description, difficulty, voice, gender } = req.body;
    if (!name || !description) return res.status(400).json({ message: "name and description required" });
    const persona = await storage.createPersona({
      name,
      description,
      difficulty: Number(difficulty) || 3,
      voice: voice || "Aria",
      gender: gender || "female",
      userId: adminId,
    });
    res.status(201).json(persona);
  });

  app.put("/api/admin/personas/:id", requireAdmin, async (req, res) => {
    const { name, description, difficulty, voice, gender } = req.body;
    const updated = await storage.updatePersonaFull(Number(req.params.id), {
      ...(name && { name }),
      ...(description && { description }),
      ...(difficulty && { difficulty: Number(difficulty) }),
      ...(voice && { voice }),
      ...(gender && { gender }),
    });
    // Cascade voice + gender to every user's copy of this persona (same name)
    // so all users immediately hear the updated voice on their next call.
    if (voice || gender) {
      await storage.cascadeVoiceByName(updated.name, {
        ...(voice && { voice }),
        ...(gender && { gender }),
      });
    }
    res.json(updated);
  });

  app.delete("/api/admin/personas/:id", requireAdmin, async (req, res) => {
    await storage.deletePersona(Number(req.params.id));
    res.status(204).send();
  });

  // One-off: manually credit a conversion for a user by name + persona name
  app.post("/api/admin/credit-conversion", requireAdmin, async (req, res) => {
    const { firstName, lastName, personaName } = req.body;
    if (!firstName || !lastName || !personaName) {
      return res.status(400).json({ message: "firstName, lastName, personaName required" });
    }
    // Find user by name
    const allUsers = await storage.listAllUsers();
    const user = allUsers.find(
      (u) =>
        u.firstName?.toLowerCase() === firstName.toLowerCase() &&
        u.lastName?.toLowerCase() === lastName.toLowerCase()
    );
    if (!user) return res.status(404).json({ message: `User "${firstName} ${lastName}" not found` });

    // Find their most recent conversation with that persona
    const allConvs = await storage.listConversations(user.id);
    const personaConvs = allConvs.filter((c) =>
      c.personaName.toLowerCase().includes(personaName.toLowerCase())
    );
    if (personaConvs.length === 0) {
      return res.status(404).json({ message: `No conversations found for persona matching "${personaName}"` });
    }
    const conv = personaConvs[personaConvs.length - 1]; // most recent
    await storage.markConversationConverted(conv.id);
    // Also update user progress with a passing score
    const persona = await storage.getPersona(conv.personaId);
    if (persona) {
      await storage.upsertUserProgress(user.id, persona.id, 9, undefined);
    }
    return res.json({ ok: true, conversationId: conv.id, userId: user.id, personaName: conv.personaName, message: `Credited conversion for ${firstName} ${lastName}` });
  });

  app.delete("/api/admin/conversations/all", requireAdmin, async (_req, res) => {
    await storage.deleteAllConversations();
    res.status(204).send();
  });

  app.get("/api/admin/testimonials", requireAdmin, async (_req, res) => {
    const testimonials = await storage.listTestimonials();
    res.json(testimonials);
  });

  // --- Admin: approved YouTube videos for the feedback page ---
  app.get("/api/admin/youtube-links", requireAdmin, async (_req, res) => {
    res.json(await getSetting("youtube_links", []));
  });

  app.put("/api/admin/youtube-links", requireAdmin, async (req, res) => {
    const text = String(req.body?.text ?? "");
    const links: Array<{ topic: string; title: string; url: string }> = [];
    const lines = text.split("\n");
    for (let n = 0; n < lines.length; n++) {
      const line = lines[n];
      if (!line.trim()) continue;
      const parts = line.split("|").map((part: string) => part.trim());
      if (parts.length < 3 || !parts[0] || !/^https:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(parts[2])) {
        return res.status(400).json({ message: `Line ${n + 1} should be: topic | title | https://youtube.com/... link` });
      }
      links.push({ topic: parts[0], title: parts[1] || parts[0], url: parts[2] });
    }
    await setSetting("youtube_links", links);
    res.json({ links });
  });

  // --- Demo (no auth required) ---
  const DEMO_PERSONAS = [
    { id: "open-heart", name: "The Open Heart", description: "A spiritually curious person who grew up without strong religious ties but feels an inner longing for something more. They ask genuine questions about meaning, purpose, and whether God exists. They are warm, emotionally open, and receptive to personal stories and experiences. They may have tried meditation or new-age spirituality. They are not hostile—just searching. They respond well to compassion, personal testimony, and genuine connection." },
    { id: "spiritual-agnostic", name: "The Spiritual Agnostic", description: "Believes in 'something bigger' but rejects organized religion and doctrinal Christianity. Says things like 'I'm spiritual but not religious' and 'all paths lead to the same place.' Finds the exclusivity of Christianity off-putting. Values personal experience over scripture. Is open to deep conversation but will push back on claims that Jesus is the only way. Responds well to listening, asking questions, and honoring their spiritual journey before introducing Christian truth." },
    { id: "professional", name: "The Professional", description: "A driven, career-focused individual in their 30s-40s who simply doesn't think about religion. Not hostile—just indifferent. Life is full: family, mortgage, promotions. Sees Christianity as fine for other people but personally irrelevant. Skeptical that faith has practical value. May respect moral arguments and real-world impact. Responds to efficiency, logic, and the relevance of faith to everyday struggles like stress, purpose, and relationships." },
    { id: "hurt-by-church", name: "Hurt by the Church", description: "Was raised in church but experienced real pain—judgmental community, a pastor who failed them, legalism, or feeling rejected during a personal crisis. Has genuine wounds and is guarded. May believe in God somewhere deep down but is angry at Christians and the institution. Quick to bring up hypocrisy and past hurts. Needs to feel heard and validated before any spiritual conversation can go deeper. Does NOT respond well to platitudes or being told to 'just forgive.' Responds to empathy, humility, and honest acknowledgment of the church's failures." },
    { id: "skeptical-atheist", name: "The Skeptical Atheist", description: "An intellectually curious person who has concluded there is no God based on science, logic, and the problem of evil. Familiar with common Christian arguments and has counter-arguments ready. Challenges the reliability of the Bible, the existence of miracles, and the exclusivity of Christianity. Not mean-spirited, but firm and confident. Values evidence and rational thought. Responds best to honest intellectual engagement, not emotional appeals. Is willing to follow the argument wherever it leads if you engage respectfully and thoughtfully." },
  ];

  // Same voices the built-in personas use on the Personas page.
  const DEMO_VOICES: Record<string, string> = {
    "open-heart": "Aria",
    "spiritual-agnostic": "Eve",
    "professional": "Leo",
    "hurt-by-church": "Eve",
    "skeptical-atheist": "Rex",
  };

  const guestRateLimit = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: "Too many requests. Please try again in a minute." },
  });

  app.get("/api/demo/personas", (_req, res) => {
    res.json(DEMO_PERSONAS);
  });

  app.post("/api/demo/chat", guestRateLimit, async (req, res) => {
    const { personaId, messages: history, content } = req.body;
    if (!personaId || !content) {
      return res.status(400).json({ message: "personaId and content are required" });
    }

    const persona = DEMO_PERSONAS.find((p) => p.id === personaId);
    if (!persona) {
      return res.status(404).json({ message: "Persona not found" });
    }

    const priorUserMessages = Array.isArray(history) ? history.filter((m: any) => m?.role === "user").length : 0;
    if (priorUserMessages >= DEMO_MESSAGE_LIMIT) {
      return res.status(403).json({ message: "You've used all the free demo messages. Create a free account to keep practicing.", limitReached: true });
    }

    const charName = getCharacterName(persona.name, genderFromVoice(DEMO_VOICES[persona.id]));
    const systemPrompt = `You are playing the role of ${persona.name}. Your name is ${charName} — always introduce yourself as ${charName}, never as your role label.
Your description: ${persona.description}.
Your goal is to have a natural conversation with a Christian who is witnessing to you.
React according to your persona's beliefs and background. Do not break character.
If they make a good point, acknowledge it but stay true to your beliefs.
${HUMAN_STYLE}
Always detect the user's language and respond naturally in that same language while keeping the exact same personality.`;

    const chatHistory = Array.isArray(history)
      ? history.slice(-2 * DEMO_MESSAGE_LIMIT).map((m: { role: string; content: string }) => ({
          role: m.role as "user" | "assistant",
          content: m.content,
        }))
      : [];

    const response = await openai.chat.completions.create({
      model: "gpt-4o",
      messages: [
        { role: "system", content: systemPrompt },
        ...chatHistory,
        { role: "user", content },
      ],
    });

    const reply = response.choices[0].message.content || "...";
    res.json({ role: "assistant", content: reply });
  });

  // --- Demo help button: suggested response for typed demo chats ---
  app.post("/api/demo/help", guestRateLimit, async (req, res) => {
    const { personaId, messages: history } = req.body;
    const persona = DEMO_PERSONAS.find((p) => p.id === personaId);
    if (!persona) return res.status(404).json({ message: "Persona not found" });
    const recent = Array.isArray(history) ? history.slice(-10) : [];
    const coachPrompt = `You are a biblical witnessing coach helping someone mid-conversation.
The user is practicing with a persona: ${persona.name} — ${persona.description}.
Review their conversation and give ONE concrete, 1-2 sentence suggestion they can use RIGHT NOW.
Be specific to this persona's resistance or emotional state. Start with "Try:" and give actual words they could say.
No preamble, no explanation, just the suggestion.`;
    const response = await openai.chat.completions.create({
      model: "gpt-4o",
      messages: [
        { role: "system", content: coachPrompt },
        { role: "user", content: JSON.stringify(recent.map((m: any) => ({ role: m.role, content: String(m.content ?? "").slice(0, 2000) }))) },
      ],
      max_tokens: 120,
    });
    res.json({ hint: response.choices[0].message.content || "" });
  });

  // --- Demo LiveKit token (no auth required) ---
  app.post("/api/demo/livekit/token", guestRateLimit, async (req, res) => {
    const { personaId } = req.body;
    if (!personaId) return res.status(400).json({ message: "personaId is required" });

    const persona = DEMO_PERSONAS.find((p) => p.id === personaId);
    if (!persona) return res.status(404).json({ message: "Persona not found" });

    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    const livekitUrl = process.env.LIVEKIT_URL;
    if (!apiKey || !apiSecret || !livekitUrl) {
      return res.status(503).json({ message: "LiveKit is not configured" });
    }

    const roomName = `demo-${personaId}-${Date.now()}`;
    const identity = `guest-${Date.now()}`;

    const demoVoice = DEMO_VOICES[persona.id] ?? "Aria";
    const roomMetadata = JSON.stringify({
      personaName: persona.name,
      characterName: getCharacterName(persona.name, genderFromVoice(demoVoice)),
      personaDescription: persona.description,
      sessionMood: getSessionMood(3).mood,
      personaVoice: demoVoice,
      conversationId: null,
      messages: [],
    });

    const svc = new RoomServiceClient(livekitUrl, apiKey, apiSecret);
    await svc.createRoom({ name: roomName, metadata: roomMetadata });

    // Explicitly dispatch the named agent to this room
    const dispatchClient = new AgentDispatchClient(livekitUrl, apiKey, apiSecret);
    await dispatchClient.createDispatch(roomName, process.env.LIVEKIT_AGENT_NAME || "gracetalk-agent");

    const at = new AccessToken(apiKey, apiSecret, { identity, metadata: roomMetadata });
    at.addGrant({ roomJoin: true, room: roomName, canPublish: true, canSubscribe: true });
    const token = await at.toJwt();

    res.json({ token, url: livekitUrl, roomName });
  });

  // --- Agent callback: mark conversation converted when sinner's prayer is detected ---
  app.post("/api/agent/conversations/:id/mark-converted", async (req, res) => {
    const secret = req.headers["x-agent-secret"];
    if (!secret || secret !== process.env.GRACETALK_AGENT_SECRET) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const conversationId = Number(req.params.id);
    await storage.markConversationConverted(conversationId);
    console.log(`[agent] Conversation ${conversationId} marked converted via prayer detection`);
    res.status(200).json({ ok: true });
  });

  // --- Agent callback (agent saves voice transcripts back to the DB) ---
  // Voice agent reports how long a call lasted (counts toward the trial's voice minutes).
  app.post("/api/agent/voice-usage", async (req, res) => {
    const secret = req.headers["x-agent-secret"];
    if (!secret || secret !== process.env.GRACETALK_AGENT_SECRET) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const { conversationId, roomName, seconds } = req.body ?? {};
    if (!roomName || typeof seconds !== "number") return res.status(400).json({ message: "roomName and seconds required" });
    const conversation = conversationId ? await storage.getConversation(Number(conversationId)) : undefined;
    await recordVoiceUsage(String(roomName), conversation?.id ?? null, conversation?.userId ?? null, seconds);
    res.status(204).send();
  });

  // Voice agent asks to close a call (time limit or long silence); this disconnects the user too.
  app.post("/api/agent/rooms/end", async (req, res) => {
    const secret = req.headers["x-agent-secret"];
    if (!secret || secret !== process.env.GRACETALK_AGENT_SECRET) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const roomName = String(req.body?.roomName ?? "");
    const { LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET } = process.env;
    if (!roomName || !LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) return res.status(400).json({ message: "Cannot end room" });
    try {
      await new RoomServiceClient(LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET).deleteRoom(roomName);
    } catch (err: any) {
      console.warn("[voice] could not end room", roomName, err?.message);
    }
    res.status(204).send();
  });

  // How many trial voice minutes the signed-in person has used.
  app.get("/api/user/voice-usage", requireAuth, async (req, res) => {
    const used = await voiceSecondsUsed((req.user as any).id);
    res.json({ usedMinutes: Math.round(used / 60), includedMinutes: TRIAL_VOICE_MINUTES });
  });

  app.post("/api/agent/conversations/:id/messages", async (req, res) => {
    const secret = req.headers["x-agent-secret"];
    if (!secret || secret !== process.env.GRACETALK_AGENT_SECRET) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const conversationId = Number(req.params.id);
    const { role, content } = req.body;
    if (!role || !content) {
      return res.status(400).json({ message: "role and content required" });
    }
    // Server-side dedup: if the last message in this conversation has the same
    // role and identical content, the agent is retrying a call that already
    // succeeded — skip the insert to prevent duplicate transcript entries.
    const existing = await storage.getMessages(conversationId);
    const last = existing[existing.length - 1];
    if (last && last.role === role && last.content.trim() === content.trim()) {
      return res.status(200).json(last); // already saved, return it idempotently
    }
    const message = await storage.createMessage(conversationId, role, content);
    res.status(201).json(message);
  });

  // --- LiveKit Voice Agent ---
  app.post("/api/livekit/token", requireAuth, requireActiveTrial, async (req, res) => {
    const { conversationId } = req.body;
    if (!conversationId) {
      return res.status(400).json({ message: "conversationId is required" });
    }

    const conversation = await storage.getConversation(Number(conversationId));
    if (!conversation || conversation.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Conversation not found" });
    }

    let persona = await storage.getPersona(conversation.personaId);
    if (!persona) {
      return res.status(404).json({ message: "Persona not found" });
    }
    if (await premiumPersonaBlocked(req.user, persona)) {
      return res.status(402).json({ message: PREMIUM_REQUIRED_MESSAGE, premiumRequired: true });
    }

    // Voice is the costly part: each call is capped, and the free trial includes a set number of voice minutes.
    const maxCallSeconds = await allowedCallSeconds(req.user as any);
    if (maxCallSeconds < 60) {
      return res.status(402).json({
        message: FREE_FOR_EVERYONE
          ? `You've used this month's ${FREE_VOICE_MINUTES_PER_MONTH} free voice minutes. You can keep practicing by typing, and your voice minutes refresh next month.`
          : `You've used the ${TRIAL_VOICE_MINUTES} voice minutes included in your free trial. You can keep practicing by typing.`,
        voiceLimitReached: true,
      });
    }

    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    const livekitUrl = process.env.LIVEKIT_URL;

    if (!apiKey || !apiSecret || !livekitUrl) {
      return res.status(503).json({ message: "LiveKit is not configured on this server" });
    }

    const roomName = `conversation-${conversationId}-${Date.now()}`;
    const identity = (req.user as any).id;

    // Pass current conversation messages to the agent
    const voiceUserId = (req.user as any).id;
    const [recentMessages, allProgress] = await Promise.all([
      storage.getMessages(Number(conversationId)),
      storage.getUserProgress(voiceUserId),
    ]);
    const personaAttempts = allProgress.find(p => p.personaId === persona.id)?.attempts ?? 0;

    // Derive gender from the voice (source of truth) so character names are always correct
    // even if the gender field in the DB got out of sync with the chosen voice.
    const MALE_VOICES = new Set(["Rex", "Leo", "Orion", "Vale"]);
    const effectiveGender = MALE_VOICES.has(persona.voice) ? "male" : "female";

    // Inject character name as the first system message so the agent always uses the right name
    const charName = getCharacterName(persona.name, effectiveGender);
    const nameInstruction = { role: "system", content: `IMPORTANT: Your name is ${charName}. Always introduce yourself as ${charName}. Never refer to yourself by your persona type label ("${persona.name}"). Your name is ${charName}.` };

    // Only include past conversation memory when RESUMING (conversation already has messages).
    // For brand new conversations, always start completely fresh — no memory injected.
    let messageHistory: { role: string; content: string }[] = [nameInstruction];
    if (recentMessages.length > 0) {
      // Resuming an in-progress conversation — include its messages only
      messageHistory = [nameInstruction, ...recentMessages.slice(-30).map(m => ({ role: m.role, content: m.content }))];
    }

    const personaDifficulty = (persona.difficulty ?? 3) as 1 | 2 | 3 | 4 | 5;
    const baseThreshold = DIFFICULTY_CONFIG[personaDifficulty]?.threshold ?? 4;
    const lastMoodIndex = allProgress.find(p => p.personaId === persona.id)?.lastMoodIndex;
    const { mood: sessionMood, index: moodIndex } = getSessionMood(personaDifficulty, lastMoodIndex);
    const conversionThreshold = varyThreshold(baseThreshold, lastMoodIndex);

    const roomMetadata = JSON.stringify({
      personaName: persona.name,
      characterName: charName,
      personaDescription: persona.description,
      sessionMood,
      moodIndex,
      personaVoice: persona.voice || genderToVoice(effectiveGender),
      conversionThreshold,
      conversationId: conversation.id,
      messages: messageHistory,
      maxCallSeconds,
      voiceMode: await getSetting<string>("voice_mode", "budget"),
    });

    // Create the room with metadata so the agent can read it via ctx.room.metadata
    const svc = new RoomServiceClient(livekitUrl, apiKey, apiSecret);
    await svc.createRoom({ name: roomName, metadata: roomMetadata });

    // Explicitly dispatch the named agent to this room (more reliable than AUTO dispatch)
    const dispatchClient = new AgentDispatchClient(livekitUrl, apiKey, apiSecret);
    await dispatchClient.createDispatch(roomName, process.env.LIVEKIT_AGENT_NAME || "gracetalk-agent");

    const at = new AccessToken(apiKey, apiSecret, {
      identity,
      metadata: roomMetadata,
    });

    at.addGrant({
      roomJoin: true,
      room: roomName,
      canPublish: true,
      canSubscribe: true,
    });

    const token = await at.toJwt();

    res.json({ token, url: livekitUrl, roomName, moodIndex });
  });

  return httpServer;
}
