import { useEffect, useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Mic } from "lucide-react";
import { cn } from "@/lib/utils";

type Mode = "realtime" | "budget";

const OPTIONS: Array<{ mode: Mode; title: string; detail: string }> = [
  { mode: "realtime", title: "Natural voice", detail: "Most lifelike and easiest to interrupt. About $0.08 per minute." },
  { mode: "budget", title: "Budget voice", detail: "Listen → Grok → speak. About $0.01 per minute; replies start a little later." },
];

/** Owner-only switch for which voice engine new voice calls use. */
export function VoiceModeSwitch() {
  const { toast } = useToast();
  const [mode, setMode] = useState<Mode | null>(null);
  const [saving, setSaving] = useState<Mode | null>(null);

  useEffect(() => {
    fetch("/api/admin/voice-mode", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : { mode: "realtime" }))
      .then((d) => setMode(d.mode));
  }, []);

  const choose = async (next: Mode) => {
    setSaving(next);
    try {
      const res = await fetch("/api/admin/voice-mode", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ mode: next }),
      });
      if (!res.ok) throw new Error();
      setMode((await res.json()).mode);
      toast({ title: "Voice engine updated", description: "New voice calls will use it." });
    } catch {
      toast({ title: "Could not change the voice engine", variant: "destructive" });
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="bg-card border border-border rounded-2xl p-5 space-y-3">
      <div className="flex items-center gap-2 font-semibold"><Mic className="w-5 h-5 text-primary" /> Voice engine</div>
      {mode === null ? (
        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
      ) : (
        <div className="grid sm:grid-cols-2 gap-3">
          {OPTIONS.map((o) => (
            <button
              key={o.mode}
              type="button"
              onClick={() => choose(o.mode)}
              disabled={saving !== null}
              className={cn(
                "text-left rounded-xl border p-4 transition-colors",
                mode === o.mode ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50",
              )}
            >
              <p className="font-semibold flex items-center gap-2">
                {o.title}
                {mode === o.mode && <span className="text-xs text-primary">(in use)</span>}
                {saving === o.mode && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              </p>
              <p className="text-sm text-muted-foreground mt-1">{o.detail}</p>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
