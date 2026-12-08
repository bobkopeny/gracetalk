import { useQuery } from "@tanstack/react-query";
import { Loader2, MessageSquareHeart } from "lucide-react";

type SurveyRow = {
  id: number;
  enjoyment: number | null;
  helpfulness: number | null;
  recommend: number | null;
  likedMost: string | null;
  improve: string | null;
  endorsement?: string | null;
  shareOk?: boolean;
  createdAt: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
};

type SurveyData = {
  responses: SurveyRow[];
  skippedCount: number;
  averages: { enjoyment: number | null; helpfulness: number | null; recommend: number | null };
};

/** Owner-only: free-trial feedback answers. */
export function TrialSurveysPanel() {
  const { data, isLoading } = useQuery<SurveyData>({
    queryKey: ["/api/admin/trial-surveys"],
    queryFn: async () => {
      const res = await fetch("/api/admin/trial-surveys", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load feedback");
      return res.json();
    },
  });

  const stat = (label: string, value: number | null, outOf: number) => (
    <div className="bg-muted/40 rounded-xl p-3 text-center">
      <p className="text-2xl font-bold">{value ?? "–"}<span className="text-sm text-muted-foreground font-normal">/{outOf}</span></p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );

  return (
    <div className="bg-card border border-border rounded-2xl p-5 space-y-4">
      <div className="flex items-center gap-2 font-semibold">
        <MessageSquareHeart className="w-5 h-5 text-primary" /> Free-trial feedback
      </div>
      {isLoading || !data ? (
        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3">
            {stat("Enjoyment", data.averages.enjoyment, 5)}
            {stat("Helpfulness", data.averages.helpfulness, 5)}
            {stat("Would recommend", data.averages.recommend, 10)}
          </div>
          <p className="text-sm text-muted-foreground">
            {data.responses.length} response{data.responses.length === 1 ? "" : "s"} · {data.skippedCount} chose "Not now"
          </p>
          <div className="space-y-3 max-h-[480px] overflow-y-auto">
            {data.responses.map((r) => (
              <div key={r.id} className="border border-border rounded-xl p-3 text-sm space-y-1">
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="font-semibold">{[r.firstName, r.lastName].filter(Boolean).join(" ") || r.email || "User"}</span>
                  <span className="text-xs text-muted-foreground">{new Date(r.createdAt).toLocaleDateString()}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Enjoyment {r.enjoyment}/5 · Helpful {r.helpfulness}/5 · Recommend {r.recommend}/10
                </p>
                {r.likedMost && <p><span className="font-medium">Liked most:</span> {r.likedMost}</p>}
                {r.improve && <p><span className="font-medium">Improve:</span> {r.improve}</p>}
                {r.endorsement && (
                  <p>
                    <span className="font-medium">For others:</span> "{r.endorsement}"{" "}
                    <span className={r.shareOk ? "text-green-700 text-xs font-semibold" : "text-muted-foreground text-xs"}>
                      {r.shareOk ? "OK to share with first name" : "Not for sharing"}
                    </span>
                  </p>
                )}
              </div>
            ))}
            {data.responses.length === 0 && <p className="text-sm text-muted-foreground">No feedback yet.</p>}
          </div>
        </>
      )}
    </div>
  );
}
