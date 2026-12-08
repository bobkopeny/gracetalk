import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { Gift, Loader2, MessageSquareHeart, Clock } from "lucide-react";
import { cn } from "@/lib/utils";

type TrialStatus = {
  free?: boolean;
  days: number;
  endsAt: string;
  daysLeft: number;
  ended: boolean;
  exempt: boolean;
  feedbackBonusEarned: boolean;
  feedbackBonusDays: number;
  practices: number;
  surveyDue: boolean;
  voiceMinutesLeft: number;
};

export function useTrialStatus() {
  return useQuery<TrialStatus>({
    queryKey: ["/api/trial/status"],
    queryFn: async () => {
      const res = await fetch("/api/trial/status", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load trial status");
      return res.json();
    },
    refetchOnWindowFocus: true,
  });
}

function RatingRow({ label, value, onChange, min, max, lowLabel, highLabel }: {
  label: string; value: number | null; onChange: (n: number) => void;
  min: number; max: number; lowLabel: string; highLabel: string;
}) {
  const options = Array.from({ length: max - min + 1 }, (_, i) => min + i);
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      <div className="flex flex-wrap gap-1.5">
        {options.map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => onChange(n)}
            className={cn(
              "min-w-9 h-9 px-2 rounded-lg border text-sm font-semibold transition-colors",
              value === n ? "bg-primary text-primary-foreground border-primary" : "bg-card hover:bg-muted border-border",
            )}
            aria-pressed={value === n}
          >
            {n}
          </button>
        ))}
      </div>
      <div className="flex justify-between text-xs text-muted-foreground"><span>{lowLabel}</span><span>{highLabel}</span></div>
    </div>
  );
}

function SurveyDialog({ open, onOpenChange, status }: { open: boolean; onOpenChange: (o: boolean) => void; status?: TrialStatus }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [enjoyment, setEnjoyment] = useState<number | null>(null);
  const [helpfulness, setHelpfulness] = useState<number | null>(null);
  const [recommend, setRecommend] = useState<number | null>(null);
  const [likedMost, setLikedMost] = useState("");
  const [improve, setImprove] = useState("");
  const [endorsement, setEndorsement] = useState("");
  const [shareOk, setShareOk] = useState(true);
  const [saving, setSaving] = useState(false);
  const bonus = status?.feedbackBonusDays ?? 14;
  const ready = enjoyment !== null && helpfulness !== null && recommend !== null;

  const submit = async (skipped: boolean) => {
    setSaving(true);
    try {
      const res = await fetch("/api/trial/survey", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(skipped ? { skipped: true } : { enjoyment, helpfulness, recommend, likedMost, improve, endorsement, shareOk }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message ?? "Could not save your answers");
      if (!skipped) toast({ title: "Thank you for your honest feedback!", description: status?.free ? "It helps us make GraceTalk better for everyone." : `We've added ${bonus} more days to your free trial.` });
      await qc.invalidateQueries({ queryKey: ["/api/trial/status"] });
      onOpenChange(false);
    } catch (err: any) {
      toast({ title: err?.message ?? "Could not save your answers", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><MessageSquareHeart className="w-5 h-5 text-primary" /> How is GraceTalk working for you?</DialogTitle>
          <DialogDescription>
            {status?.free ? (
              <>Your honest answers help make GraceTalk better for everyone who uses it.</>
            ) : (
              <>Your honest answers help make GraceTalk better. As a thank-you, we'll add <strong>{bonus} more days</strong> to your free trial.</>
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-5 py-2">
          <RatingRow label="How much are you enjoying practicing?" value={enjoyment} onChange={setEnjoyment} min={1} max={5} lowLabel="Not at all" highLabel="Very much" />
          <RatingRow label="How helpful is it for learning to share your faith?" value={helpfulness} onChange={setHelpfulness} min={1} max={5} lowLabel="Not helpful" highLabel="Very helpful" />
          <RatingRow label="How likely are you to recommend GraceTalk to a friend?" value={recommend} onChange={setRecommend} min={0} max={10} lowLabel="Not likely" highLabel="Very likely" />
          <div className="space-y-2">
            <p className="text-sm font-medium">What do you like most? <span className="text-muted-foreground font-normal">(optional)</span></p>
            <Textarea value={likedMost} onChange={(e) => setLikedMost(e.target.value)} rows={3} />
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">What should we improve? <span className="text-muted-foreground font-normal">(optional)</span></p>
            <Textarea value={improve} onChange={(e) => setImprove(e.target.value)} rows={3} />
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">
              In a sentence or two, what would you tell a friend to encourage them to try GraceTalk?{" "}
              <span className="text-muted-foreground font-normal">(optional)</span>
            </p>
            <Textarea
              value={endorsement}
              onChange={(e) => setEndorsement(e.target.value)}
              rows={2}
              placeholder="GraceTalk helped me…"
            />
            {endorsement.trim() && (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={shareOk} onChange={(e) => setShareOk(e.target.checked)} />
                <span>GraceTalk may share this with my first name to encourage others.</span>
              </label>
            )}
          </div>
        </div>
        <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
          {!status?.ended && (
            <Button variant="ghost" onClick={() => submit(true)} disabled={saving}>Not now</Button>
          )}
          <Button onClick={() => submit(false)} disabled={!ready || saving}>
            {saving && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
            Send feedback
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Free-trial banner, end-of-trial screen and the short feedback survey. */
export function TrialGate() {
  const [location, setLocation] = useLocation();
  const { logout } = useAuth();
  const qc = useQueryClient();
  const { data: status } = useTrialStatus();
  const [surveyOpen, setSurveyOpen] = useState(false);

  // Refresh after each practice so the survey can appear on the feedback page.
  useEffect(() => {
    qc.invalidateQueries({ queryKey: ["/api/trial/status"] });
  }, [location, qc]);

  // Offer the survey once per visit, on a feedback page, when it's due.
  useEffect(() => {
    if (!status?.surveyDue || status.ended) return;
    if (!location.startsWith("/feedback/")) return;
    if (sessionStorage.getItem("gt-survey-offered")) return;
    sessionStorage.setItem("gt-survey-offered", "1");
    const t = setTimeout(() => setSurveyOpen(true), 2500);
    return () => clearTimeout(t);
  }, [status?.surveyDue, status?.ended, location]);

  // GraceTalk is free: no trial banner or end screen, just the occasional feedback survey.
  if (status?.free) return <SurveyDialog open={surveyOpen} onOpenChange={setSurveyOpen} status={status} />;
  if (!status || status.exempt) return null;

  if (status.ended && !location.startsWith("/premium")) {
    const canEarn = !status.feedbackBonusEarned;
    return (
      <>
        <div className="fixed inset-0 z-[60] bg-background/95 backdrop-blur-sm flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-card border border-border rounded-2xl shadow-lg p-8 text-center space-y-4">
            <div className="mx-auto w-14 h-14 rounded-full bg-primary/10 flex items-center justify-center">
              <Gift className="w-7 h-7 text-primary" />
            </div>
            <h2 className="text-2xl font-display font-bold">Your free trial has ended</h2>
            <p className="text-muted-foreground">
              Thank you so much for practicing with GraceTalk! Subscribe to GraceTalk Premium to keep practicing, with every worldview persona and your own custom personas.
            </p>
            {canEarn && (
              <p className="text-sm">
                Share a minute of honest feedback and we'll add <strong>{status.feedbackBonusDays} more days</strong> to your trial.
              </p>
            )}
            <div className="flex flex-col gap-2 pt-2">
              <Button onClick={() => setLocation("/premium")}>See GraceTalk Premium</Button>
              {canEarn && <Button variant="secondary" onClick={() => setSurveyOpen(true)}>Give feedback &amp; get {status.feedbackBonusDays} more days</Button>}
              <Button variant="outline" onClick={() => logout()}>Sign out</Button>
            </div>
          </div>
        </div>
        <SurveyDialog open={surveyOpen} onOpenChange={setSurveyOpen} status={status} />
      </>
    );
  }

  const hideBanner = location.startsWith("/chat/");
  return (
    <>
      {!hideBanner && (
        <div className="fixed bottom-20 md:bottom-4 right-4 z-40 flex items-center gap-2 bg-card border border-border shadow-md rounded-full pl-3 pr-1.5 py-1.5 text-sm">
          <Clock className="w-4 h-4 text-primary" />
          <span>
            Free trial: <strong>{status.daysLeft} day{status.daysLeft === 1 ? "" : "s"}</strong> left
            <span className="text-muted-foreground"> · {status.voiceMinutesLeft} voice min</span>
          </span>
          <Button size="sm" className="h-7 rounded-full text-xs" onClick={() => setLocation("/premium")}>
            Go Premium
          </Button>
          {!status.feedbackBonusEarned && (
            <Button size="sm" variant="secondary" className="h-7 rounded-full text-xs" onClick={() => setSurveyOpen(true)}>
              +{status.feedbackBonusDays} days for feedback
            </Button>
          )}
        </div>
      )}
      <SurveyDialog open={surveyOpen} onOpenChange={setSurveyOpen} status={status} />
    </>
  );
}
