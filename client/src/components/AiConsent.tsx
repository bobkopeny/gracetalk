import { useState } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Sparkles } from "lucide-react";
import { AI_PROVIDER_SENTENCE } from "@shared/legal";

const KEY = "gracetalk_ai_consent_v1";

function readConsent(): boolean {
  try { return localStorage.getItem(KEY) === "agreed"; } catch { return false; }
}

/** Remembers (on this device) whether the person agreed to the AI notice. */
export function useAiConsent() {
  const [consented, setConsented] = useState<boolean>(readConsent);
  const agree = () => {
    try { localStorage.setItem(KEY, "agreed"); } catch { /* remember for this visit only */ }
    setConsented(true);
  };
  return { consented, agree };
}

/** One-time screen before the first conversation. Nothing is sent to the AI until they agree. */
export function AiConsentScreen({ onAgree, onCancel }: { onAgree: () => void; onCancel: () => void }) {
  return (
    <div className="min-h-screen bg-muted/20 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-card border border-border rounded-2xl shadow-sm p-6 sm:p-8 space-y-5 text-center">
        <div className="w-14 h-14 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto">
          <Sparkles className="w-7 h-7" />
        </div>
        <h1 className="text-xl font-bold text-foreground">Before you start</h1>
        <p className="text-foreground leading-relaxed">GRACE Talk uses AI. {AI_PROVIDER_SENTENCE}</p>
        <p className="text-sm text-muted-foreground">
          Read our <Link href="/privacy" className="text-primary underline font-medium">privacy policy</Link> to learn what we keep and how to delete it.
        </p>
        <div className="flex flex-col-reverse sm:flex-row gap-3 pt-2">
          <Button variant="outline" className="flex-1" onClick={onCancel}>Cancel</Button>
          <Button className="flex-1" onClick={onAgree}>Agree</Button>
        </div>
      </div>
    </div>
  );
}
