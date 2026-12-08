import { useState } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { BookOpen, PenLine, Phone, LifeBuoy, Trophy, Crown, X, Map } from "lucide-react";

const STEPS = [
  { icon: BookOpen, title: "Read the Training Guide", text: "Five minutes on the gospel, your testimony, and sharing graciously.", href: "/training", cta: "Open the guide" },
  { icon: PenLine, title: "Write out your testimony", text: "Before you knew Jesus, how you came to faith, and how your life has changed. Keep it to about three minutes." },
  { icon: Phone, title: "Start at Level 1", text: "Begin with The Open Heart. Talk out loud or type, just like a real conversation.", href: "/personas", cta: "Choose a persona" },
  { icon: LifeBuoy, title: "Tap Help when you're stuck", text: "You'll get a sentence or two you can say, so you learn the answer by using it." },
  { icon: Trophy, title: "Read your coaching", text: "A faithful witness scores 7 or higher and unlocks the next level. The goal is faithfulness, not forcing a decision." },
  { icon: Crown, title: "Go further", text: "Practice with Catholic, Jewish, Latter-day Saint, Jehovah's Witness and Muslim friends, and create a persona of someone you want to reach. It's all free.", href: "/personas", cta: "See all personas" },
];

/** Step-by-step overview for new users; can be dismissed and reopened from the Training Guide. */
export function HowItWorks({ userId, force = false }: { userId?: string; force?: boolean }) {
  const key = `gracetalk_howitworks_hidden_${userId ?? "anon"}`;
  const [hidden, setHidden] = useState(() => {
    try { return !force && localStorage.getItem(key) === "1"; } catch { return false; }
  });
  if (hidden) return null;
  const hide = () => {
    try { localStorage.setItem(key, "1"); } catch {}
    setHidden(true);
  };
  return (
    <div className="bg-card border border-border rounded-2xl p-5 sm:p-6 shadow-sm">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div className="flex items-center gap-2">
          <Map className="w-5 h-5 text-primary" />
          <h2 className="text-lg font-semibold">How GraceTalk works</h2>
        </div>
        {!force && (
          <button onClick={hide} className="text-muted-foreground hover:text-foreground" aria-label="Hide this overview">
            <X className="w-5 h-5" />
          </button>
        )}
      </div>
      <ol className="space-y-4">
        {STEPS.map(({ icon: Icon, title, text, href, cta }, i) => (
          <li key={title} className="flex gap-3">
            <div className="shrink-0 w-8 h-8 rounded-full bg-primary/10 text-primary flex items-center justify-center text-sm font-semibold">
              {i + 1}
            </div>
            <div className="flex-1">
              <p className="font-medium flex items-center gap-1.5"><Icon className="w-4 h-4 text-primary" />{title}</p>
              <p className="text-sm text-muted-foreground">{text}</p>
              {href && (
                <Link href={href}>
                  <span className="text-sm text-primary font-medium hover:underline cursor-pointer">{cta} →</span>
                </Link>
              )}
            </div>
          </li>
        ))}
      </ol>
      {!force && (
        <p className="text-xs text-muted-foreground mt-4">You can always find this again at the top of the Training Guide.</p>
      )}
    </div>
  );
}
