import { useState, useRef, useEffect } from "react";
import { useParams, Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Send, ArrowLeft, Shield, UserPlus, HelpCircle, Lightbulb, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { LiveKitVoiceCall } from "@/components/LiveKitVoiceCall";
import { useAuth } from "@/hooks/use-auth";
import { PersonaAvatar } from "@/components/PersonaAvatar";
import { useAiConsent, AiConsentScreen } from "@/components/AiConsent";

const DEMO_PERSONAS = [
  { id: "open-heart", name: "The Open Heart" },
  { id: "spiritual-agnostic", name: "The Spiritual Agnostic" },
  { id: "professional", name: "The Professional" },
  { id: "hurt-by-church", name: "Hurt by the Church" },
  { id: "skeptical-atheist", name: "The Skeptical Atheist" },
];

const DEMO_MESSAGE_LIMIT = 8;

interface Message {
  role: "user" | "assistant";
  content: string;
}

function cleanSuggestion(hint: unknown): string {
  return String(hint ?? "")
    .replace(/^\s*try:\s*/i, "")
    .trim()
    .replace(/^["“”']+|["“”']+$/g, "")
    .trim();
}

export default function GuestChat() {
  const { personaId } = useParams();
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const persona = DEMO_PERSONAS.find((p) => p.id === personaId);
  const { consented, agree } = useAiConsent();

  // Redirect logged-in users to the real dashboard so sessions are recorded
  useEffect(() => {
    if (user) setLocation("/dashboard");
  }, [user, setLocation]);

  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [hintLoading, setHintLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const sentCount = messages.filter((m) => m.role === "user").length;
  const limitReached = sentCount >= DEMO_MESSAGE_LIMIT;

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, isLoading]);

  const handleSend = async () => {
    if (!input.trim() || isLoading || !personaId || limitReached) return;
    const userMessage: Message = { role: "user", content: input.trim() };
    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setInput("");
    setHint(null);
    setIsLoading(true);
    try {
      const res = await fetch("/api/demo/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ personaId, messages, content: userMessage.content }),
      });
      if (!res.ok) throw new Error("Failed to get response");
      const data = await res.json();
      setMessages([...nextMessages, { role: "assistant", content: data.content }]);
    } catch {
      setMessages([...nextMessages, { role: "assistant", content: "Sorry, something went wrong. Please try again." }]);
    } finally {
      setIsLoading(false);
    }
  };

  // Help button: puts a suggested response in the message box so they can edit it first.
  const handleHelp = async () => {
    setHintLoading(true);
    try {
      const res = await fetch("/api/demo/help", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ personaId, messages }),
      });
      const data = await res.json();
      const suggestion = cleanSuggestion(data.hint);
      if (suggestion) {
        setInput(suggestion);
        setHint("Suggestion added to your message box — edit it, then tap send.");
      }
    } catch {
      setHint("Couldn't get a suggestion right now. Please try again.");
    } finally {
      setHintLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  if (!persona) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-muted-foreground">Persona not found. <Link href="/" className="text-primary underline">Go back</Link></p>
      </div>
    );
  }

  if (!consented) {
    return <AiConsentScreen onAgree={agree} onCancel={() => setLocation("/")} />;
  }

  return (
    <div className="min-h-screen bg-muted/20 flex flex-col h-screen overflow-hidden">
      {/* Header */}
      <div className="bg-card border-b border-border p-3 sm:p-4 flex items-center justify-between gap-2 shrink-0 shadow-sm">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
          <Link href="/">
            <Button variant="ghost" size="icon" className="shrink-0" aria-label="Back">
              <ArrowLeft className="w-4 h-4" />
            </Button>
          </Link>
          <PersonaAvatar name={persona.name} />
          <div className="min-w-0 flex-1">
            <h2 className="font-bold text-foreground leading-tight truncate">{persona.name}</h2>
            <p className="text-xs text-muted-foreground mt-0.5 truncate">
              Free demo: {sentCount} of {DEMO_MESSAGE_LIMIT} messages
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <LiveKitVoiceCall personaId={personaId} />
          <Link href="/register">
            <Button size="sm" variant="outline" className="gap-2 max-[429px]:px-2.5" aria-label="Sign up">
              <UserPlus className="w-4 h-4" />
              <span className="max-[429px]:hidden">Sign Up</span>
            </Button>
          </Link>
        </div>
      </div>

      {/* Sign-up banner */}
      <div className="bg-primary/5 border-b border-primary/10 px-4 py-2 text-center text-sm text-primary shrink-0">
        You're in demo mode — conversations aren't saved.{" "}
        <Link href="/register" className="font-semibold underline">Create a free account</Link>{" "}
        to track your progress and get AI coaching feedback.
      </div>

      {/* Chat Area */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6" ref={scrollRef}>
        <div className="flex justify-center mb-8">
          <div className="bg-primary/5 text-primary text-sm px-4 py-2 rounded-full border border-primary/10">
            Start the conversation by greeting {persona.name}.
          </div>
        </div>

        {messages.map((msg, i) => (
          <div key={i} className={cn("flex w-full max-w-3xl mx-auto", msg.role === "user" ? "justify-end" : "justify-start")}>
            <div className={cn(
              "max-w-[85%] sm:max-w-[75%] rounded-2xl px-5 py-3 shadow-sm text-sm sm:text-base leading-relaxed",
              msg.role === "user"
                ? "bg-primary text-primary-foreground rounded-tr-sm"
                : "bg-card text-card-foreground rounded-tl-sm border border-border/50"
            )}>
              <div className="whitespace-pre-wrap">{msg.content}</div>
            </div>
          </div>
        ))}

        {isLoading && (
          <div className="flex justify-start w-full max-w-3xl mx-auto">
            <div className="bg-card px-4 py-3 rounded-2xl rounded-tl-sm border border-border/50 flex items-center gap-2">
              <span className="w-2 h-2 bg-primary/40 rounded-full animate-bounce" style={{ animationDelay: "0ms" }} />
              <span className="w-2 h-2 bg-primary/40 rounded-full animate-bounce" style={{ animationDelay: "150ms" }} />
              <span className="w-2 h-2 bg-primary/40 rounded-full animate-bounce" style={{ animationDelay: "300ms" }} />
            </div>
          </div>
        )}

        {sentCount >= 3 && !isLoading && (
          <div className="max-w-3xl mx-auto">
            <div className="bg-primary/5 border border-primary/20 rounded-2xl p-5 text-center space-y-3">
              <Shield className="w-8 h-8 text-primary mx-auto" />
              <p className="font-semibold text-foreground">
                {limitReached ? `You've used all ${DEMO_MESSAGE_LIMIT} free demo messages` : "Ready to go deeper?"}
              </p>
              <p className="text-sm text-muted-foreground">
                Create a free account to keep practicing, get AI coaching feedback, and track your progress.
              </p>
              <Link href="/register">
                <Button className="rounded-full px-6">Create Free Account</Button>
              </Link>
            </div>
          </div>
        )}
      </div>

      {/* Suggested response */}
      {!limitReached && (
        <div className="bg-card border-t border-border px-4 pt-2 flex justify-center shrink-0">
          <Button variant="outline" size="sm" className="gap-2" onClick={handleHelp} disabled={hintLoading || isLoading}>
            {hintLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <HelpCircle className="w-4 h-4" />}
            Tap for a suggested response
          </Button>
        </div>
      )}
      {hint && !limitReached && (
        <div className="bg-amber-50 border-t border-amber-200 px-4 py-2 flex items-start gap-2 shrink-0">
          <Lightbulb className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
          <p className="text-xs text-amber-800 flex-1">{hint}</p>
          <button onClick={() => setHint(null)} className="text-amber-400 hover:text-amber-600" aria-label="Dismiss">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Input Area */}
      <div className={cn("bg-card p-4 shrink-0", limitReached && "border-t border-border")}>
        <div className="max-w-3xl mx-auto flex gap-3">
          <Textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={limitReached ? "Create a free account to keep practicing" : "Type your message..."}
            className="min-h-[50px] max-h-[150px] resize-none py-3 px-4 rounded-xl border-border focus:ring-primary/20"
            disabled={limitReached}
            autoFocus
          />
          <Button onClick={handleSend} disabled={!input.trim() || isLoading || limitReached} className="h-auto rounded-xl px-6" aria-label="Send">
            {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
          </Button>
        </div>
      </div>
    </div>
  );
}
