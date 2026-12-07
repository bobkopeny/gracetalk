// Names used on the AI consent screen and in the privacy policy.
// Update these if the app switches AI providers.
export const AI_PROVIDERS = {
  text: "OpenAI",            // typed chats, coaching feedback, suggested responses (GPT-4o)
  voice: "xAI",              // voice conversations (Grok realtime voice)
  voiceTransport: "LiveKit", // carries the live audio of voice calls
} as const;

export const AI_PROVIDER_SENTENCE =
  `Your messages and voice are sent to ${AI_PROVIDERS.text}, ${AI_PROVIDERS.voice} and ${AI_PROVIDERS.voiceTransport} to create the persona's replies.`;

export const PRIVACY_CONTACT_EMAIL = "bobkopeny@gmail.com";
export const LEGAL_LAST_UPDATED = "December 6, 2026";
