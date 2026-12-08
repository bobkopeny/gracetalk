import { useQuery } from "@tanstack/react-query";

export type BillingPlan = {
  plan: "weekly" | "monthly" | "yearly";
  amount: number;
  currency: string;
  interval: "day" | "week" | "month" | "year" | null;
  intervalCount: number;
};

export type BillingStatus = {
  enabled: boolean;
  premium: boolean;
  subscribed: boolean;
  plan: string | null;
  status: string | null;
  renewsAt: string | null;
  cancelAtPeriodEnd: boolean;
  plans: BillingPlan[];
};

export function useBilling() {
  return useQuery<BillingStatus>({
    queryKey: ["/api/billing/status"],
    queryFn: async () => {
      const res = await fetch("/api/billing/status", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load subscription");
      return res.json();
    },
    staleTime: 60_000,
  });
}

export function formatPrice(p: BillingPlan) {
  const amount = new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: p.currency.toUpperCase(),
    minimumFractionDigits: p.amount % 100 === 0 ? 0 : 2,
  }).format(p.amount / 100);
  const unit = p.interval ?? "";
  return `${amount} / ${p.intervalCount > 1 ? `${p.intervalCount} ${unit}s` : unit}`;
}

export const PLAN_LABELS: Record<BillingPlan["plan"], string> = {
  weekly: "Weekly",
  monthly: "Monthly",
  yearly: "Yearly",
};
