import { Heart, Sparkles, Briefcase, HeartCrack, Brain, DoorOpen, Landmark, Moon, ScrollText, Church, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { personaInitial } from "@shared/personaDisplay";

// Each built-in persona gets its own icon and color.
const BUILT_IN: Record<string, { icon: LucideIcon; className: string }> = {
  "the open heart":         { icon: Heart,      className: "bg-rose-100 text-rose-600" },
  "the spiritual agnostic": { icon: Sparkles,   className: "bg-violet-100 text-violet-600" },
  "the professional":       { icon: Briefcase,  className: "bg-sky-100 text-sky-700" },
  "hurt by the church":     { icon: HeartCrack, className: "bg-amber-100 text-amber-700" },
  "the skeptical atheist":  { icon: Brain,      className: "bg-slate-200 text-slate-700" },
  "the devout catholic":    { icon: Church,     className: "bg-red-100 text-red-700" },
  "the jewish neighbor":    { icon: ScrollText, className: "bg-blue-100 text-blue-700" },
  "the latter-day saint":   { icon: Landmark,   className: "bg-emerald-100 text-emerald-700" },
  "the jehovah's witness":  { icon: DoorOpen,   className: "bg-orange-100 text-orange-700" },
  "the devout muslim":      { icon: Moon,       className: "bg-teal-100 text-teal-700" },
};

const SIZES = {
  sm: { box: "w-8 h-8 text-sm", icon: "w-4 h-4" },
  md: { box: "w-10 h-10 text-base", icon: "w-5 h-5" },
  lg: { box: "w-14 h-14 text-xl", icon: "w-7 h-7" },
};

export function PersonaAvatar({ name, size = "md", className }: {
  name?: string | null;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const s = SIZES[size];
  const builtIn = BUILT_IN[(name ?? "").trim().toLowerCase()];
  if (builtIn) {
    const Icon = builtIn.icon;
    return (
      <div className={cn("rounded-full flex items-center justify-center shrink-0", s.box, builtIn.className, className)} aria-hidden="true">
        <Icon className={s.icon} />
      </div>
    );
  }
  return (
    <div className={cn("rounded-full bg-teal-100 text-teal-700 flex items-center justify-center font-bold shrink-0", s.box, className)} aria-hidden="true">
      {personaInitial(name)}
    </div>
  );
}
