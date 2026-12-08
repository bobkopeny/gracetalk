import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Navigation, MobileHeader, MobileNav } from "@/components/Navigation";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useBilling, formatPrice, PLAN_LABELS, type BillingPlan } from "@/hooks/use-billing";
import { Check, Crown, Loader2, Sparkles, UserPlus, Globe2, Mic } from "lucide-react";

const FEATURES = [
  {
    icon: Globe2,
    title: "Every worldview",
    text: "Practice with a devout Catholic, a Jewish neighbor, a Latter-day Saint, a Jehovah's Witness and a devout Muslim: the conversations most believers feel least ready for.",
  },
  {
    icon: UserPlus,
    title: "Create your own persona",
    text: "Describe the friend, neighbor or family member you want to reach, and rehearse that exact conversation before you have it.",
  },
  {
    icon: Mic,
    title: "Keep practicing out loud",
    text: "Spoken conversations and coaching feedback after the free trial ends, so you keep growing in sharing the gospel.",
  },
];

export default function Premium() {
  const { data: billing, isLoading } = useBilling();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  // Back from Stripe checkout: confirm the subscription right away.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("success") !== "1") return;
    fetch("/api/billing/refresh", { method: "POST", credentials: "include" })
      .finally(() => {
        queryClient.invalidateQueries();
        toast({ title: "Welcome to GraceTalk Premium!", description: "Every persona is now unlocked." });
        window.history.replaceState({}, "", "/premium");
      });
  }, []);

  const go = async (path: string, body?: object, key = "x") => {
    setBusy(key);
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body ?? {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(data.message || "Something went wrong. Please try again.");
      window.location.href = data.url;
    } catch (err: any) {
      toast({ title: "Couldn't continue", description: err.message, variant: "destructive" });
      setBusy(null);
    }
  };

  const plans = billing?.plans ?? [];
  const best = plans.find((p) => p.plan === "yearly");

  return (
    <div className="min-h-screen bg-muted/20 pb-20 md:pb-0">
      <Navigation />
      <MobileHeader />
      <main className="md:pl-64">
        <div className="max-w-4xl mx-auto p-4 sm:p-6 lg:p-8 animate-in space-y-8">
          <div className="text-center space-y-3">
            <div className="mx-auto w-14 h-14 rounded-full bg-primary/10 flex items-center justify-center">
              <Crown className="w-7 h-7 text-primary" />
            </div>
            <h1 className="text-3xl font-display font-bold">GraceTalk Premium</h1>
            <p className="text-muted-foreground max-w-xl mx-auto">
              Be ready for the conversations that matter most, and always have an answer for the hope that is in you (1 Peter 3:15).
            </p>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            {FEATURES.map(({ icon: Icon, title, text }) => (
              <div key={title} className="bg-card border border-border rounded-xl p-5 space-y-2">
                <Icon className="w-6 h-6 text-primary" />
                <h3 className="font-semibold">{title}</h3>
                <p className="text-sm text-muted-foreground">{text}</p>
              </div>
            ))}
          </div>

          {isLoading ? (
            <div className="flex justify-center py-10"><Loader2 className="w-6 h-6 animate-spin text-primary" /></div>
          ) : billing?.subscribed ? (
            <div className="bg-card border border-border rounded-xl p-6 text-center space-y-3">
              <p className="font-semibold flex items-center justify-center gap-2"><Sparkles className="w-5 h-5 text-primary" /> You're a Premium member. Thank you!</p>
              {billing.renewsAt && (
                <p className="text-sm text-muted-foreground">
                  {billing.cancelAtPeriodEnd ? "Ends" : "Renews"} on {new Date(billing.renewsAt).toLocaleDateString()}
                </p>
              )}
              <Button variant="outline" disabled={!!busy} onClick={() => go("/api/billing/portal", {}, "portal")}>
                {busy === "portal" && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Manage subscription
              </Button>
            </div>
          ) : billing?.premium ? (
            <div className="bg-card border border-border rounded-xl p-6 text-center">
              <p className="font-semibold">Your account already includes every Premium feature.</p>
            </div>
          ) : !billing?.enabled || plans.length === 0 ? (
            <div className="bg-card border border-dashed border-border rounded-xl p-6 text-center">
              <p className="font-semibold">Subscriptions open very soon.</p>
              <p className="text-sm text-muted-foreground mt-1">Keep practicing during your free trial, and check back here.</p>
            </div>
          ) : (
            <div className={`grid gap-4 ${plans.length > 1 ? "md:grid-cols-2" : ""} max-w-2xl mx-auto`}>
              {plans.map((p: BillingPlan) => (
                <div key={p.plan} className={`bg-card border rounded-xl p-6 space-y-4 ${p === best ? "border-primary shadow-md" : "border-border"}`}>
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold text-lg">{PLAN_LABELS[p.plan]}</h3>
                    {p === best && plans.length > 1 && (
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-primary/10 text-primary">Best value</span>
                    )}
                  </div>
                  <p className="text-2xl font-bold">{formatPrice(p)}</p>
                  <ul className="text-sm space-y-1.5">
                    {["All worldview personas", "Create your own personas", "Spoken practice and coaching", "Cancel anytime"].map((t) => (
                      <li key={t} className="flex items-center gap-2"><Check className="w-4 h-4 text-primary" />{t}</li>
                    ))}
                  </ul>
                  <Button className="w-full" disabled={!!busy} onClick={() => go("/api/billing/checkout", { plan: p.plan }, p.plan)}>
                    {busy === p.plan && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Subscribe {PLAN_LABELS[p.plan].toLowerCase()}
                  </Button>
                </div>
              ))}
            </div>
          )}
          <p className="text-xs text-center text-muted-foreground">Secure payment by Stripe. Cancel anytime from this page.</p>
        </div>
      </main>
      <MobileNav />
    </div>
  );
}
