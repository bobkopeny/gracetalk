import type { Express, Request, Response, NextFunction } from "express";
import express from "express";
import Stripe from "stripe";
import { pool } from "./db";
import { WORLDVIEW_PERSONAS } from "./worldviewPersonas";

/**
 * GraceTalk Premium, paid through Stripe.
 *
 * Premium unlocks the worldview personas (Catholic, Jewish, Latter-day Saint,
 * Jehovah's Witness, Muslim) and creating your own persona. Free and trial users
 * never get those, however many levels they pass.
 *
 * Setup (Railway variables on the gracetalk service):
 *   STRIPE_SECRET_KEY       sk_live_... (or sk_test_... on the test copy)
 *   STRIPE_WEBHOOK_SECRET   whsec_...  (from the Stripe webhook pointing at /api/stripe/webhook)
 *   STRIPE_PRICE_WEEKLY / STRIPE_PRICE_MONTHLY / STRIPE_PRICE_YEARLY   price_... ids (any you offer)
 * Prices are read from Stripe, so changing a price never needs a code change.
 */

/**
 * GraceTalk is free for everyone. Set GRACETALK_PAID=true on the gracetalk service to
 * bring back Premium and the paid features below (the Stripe code stays in place).
 */
export const FREE_FOR_EVERYONE = process.env.GRACETALK_PAID !== "true";

export const CORE_PERSONA_NAMES = new Set([
  "The Open Heart",
  "The Spiritual Agnostic",
  "The Professional",
  "Hurt by the Church",
  "The Skeptical Atheist",
]);
const WORLDVIEW_NAMES = new Set(WORLDVIEW_PERSONAS.map((p) => p.name));

/** Worldview personas and any persona a user made themselves are Premium. */
export function isPremiumPersona(persona: { name: string }): boolean {
  return WORLDVIEW_NAMES.has(persona.name) || !CORE_PERSONA_NAMES.has(persona.name);
}
export function isWorldviewPersona(persona: { name: string }): boolean {
  return WORLDVIEW_NAMES.has(persona.name);
}

export const PREMIUM_REQUIRED_MESSAGE =
  "This is a GraceTalk Premium feature. Subscribe to practice with every worldview and create your own personas.";

const PLAN_KEYS = ["weekly", "monthly", "yearly"] as const;
type PlanKey = (typeof PLAN_KEYS)[number];
const ACTIVE = new Set(["active", "trialing", "past_due"]);

let stripeClient: Stripe | null = null;
function stripe(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  if (!stripeClient) stripeClient = new Stripe(key);
  return stripeClient;
}

function priceIdFor(plan: PlanKey): string | undefined {
  return process.env[`STRIPE_PRICE_${plan.toUpperCase()}`] || undefined;
}

export async function runBillingMigrations() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS subscriptions (
        user_id VARCHAR PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        stripe_customer_id TEXT,
        stripe_subscription_id TEXT,
        plan TEXT,
        status TEXT,
        current_period_end TIMESTAMP,
        cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS subscriptions_customer_idx ON subscriptions (stripe_customer_id);`);
    console.log("[db] Migration: subscriptions ready");
  } catch (err: any) {
    console.error("[db] Billing migration warning (non-fatal):", err?.message);
  }
}

export async function getSubscription(userId: string) {
  const { rows } = await pool.query(`SELECT * FROM subscriptions WHERE user_id = $1`, [userId]);
  return rows[0] ?? null;
}

/** True while the user has a paid (or still-settling) Stripe subscription. */
export async function isSubscribed(userId: string): Promise<boolean> {
  const sub = await getSubscription(userId);
  if (!sub || !ACTIVE.has(sub.status)) return false;
  // A grace day after the period ends covers webhook delays.
  if (sub.current_period_end && new Date(sub.current_period_end).getTime() + 86_400_000 < Date.now()) return false;
  return true;
}

/**
 * Premium access: paying subscribers, the owner, and accounts that existed before the
 * free trial launched (those are being left as they were).
 */
export async function hasPremium(user: { id: string; createdAt?: Date | string | null }): Promise<boolean> {
  if (FREE_FOR_EVERYONE) return true;
  if (process.env.ADMIN_USER_ID && user.id === process.env.ADMIN_USER_ID) return true;
  if (await isSubscribed(user.id)) return true;
  const { getTrialStatus } = await import("./trial");
  return (await getTrialStatus(user)).grandfathered === true;
}

/** Blocks a Premium persona for users without Premium. */
export async function premiumPersonaBlocked(user: any, persona: { name: string }): Promise<boolean> {
  return isPremiumPersona(persona) && !(await hasPremium(user));
}

function planFromPrice(priceId?: string | null): PlanKey | null {
  if (!priceId) return null;
  return PLAN_KEYS.find((p) => priceIdFor(p) === priceId) ?? null;
}

async function saveSubscription(sub: Stripe.Subscription, fallbackUserId?: string | null) {
  const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  let userId = (sub.metadata?.userId as string) || fallbackUserId || null;
  if (!userId) {
    const { rows } = await pool.query(`SELECT user_id FROM subscriptions WHERE stripe_customer_id = $1 LIMIT 1`, [customerId]);
    userId = rows[0]?.user_id ?? null;
  }
  if (!userId) {
    console.warn("[billing] subscription without a known user:", sub.id);
    return;
  }
  const item = sub.items?.data?.[0];
  const periodEnd = (item as any)?.current_period_end ?? (sub as any).current_period_end;
  await pool.query(
    `INSERT INTO subscriptions (user_id, stripe_customer_id, stripe_subscription_id, plan, status, current_period_end, cancel_at_period_end, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       stripe_customer_id = EXCLUDED.stripe_customer_id,
       stripe_subscription_id = EXCLUDED.stripe_subscription_id,
       plan = EXCLUDED.plan, status = EXCLUDED.status,
       current_period_end = EXCLUDED.current_period_end,
       cancel_at_period_end = EXCLUDED.cancel_at_period_end, updated_at = NOW()`,
    [
      userId,
      customerId,
      sub.id,
      planFromPrice(item?.price?.id) ?? item?.price?.recurring?.interval ?? null,
      sub.status,
      periodEnd ? new Date(periodEnd * 1000) : null,
      !!sub.cancel_at_period_end,
    ],
  );
  console.log(`[billing] user ${userId} subscription ${sub.id} is ${sub.status}`);
}

let planCache: { at: number; plans: any[] } | null = null;
async function listPlans() {
  const s = stripe();
  if (!s) return [];
  if (planCache && Date.now() - planCache.at < 10 * 60_000) return planCache.plans;
  const plans: any[] = [];
  for (const plan of PLAN_KEYS) {
    const id = priceIdFor(plan);
    if (!id) continue;
    try {
      const price = await s.prices.retrieve(id);
      plans.push({
        plan,
        amount: price.unit_amount ?? 0,
        currency: price.currency,
        interval: price.recurring?.interval ?? null,
        intervalCount: price.recurring?.interval_count ?? 1,
      });
    } catch (err: any) {
      console.error(`[billing] could not load STRIPE_PRICE_${plan.toUpperCase()}:`, err?.message);
    }
  }
  planCache = { at: Date.now(), plans };
  return plans;
}

function appUrl(req: Request) {
  return process.env.APP_URL || `${req.protocol}://${req.get("host")}`;
}

/** Must be registered before express.json() so Stripe's signature can be checked on the raw body. */
export function registerStripeWebhook(app: Express) {
  app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), async (req: Request, res: Response) => {
    const s = stripe();
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!s || !secret) return res.status(503).send("Stripe is not set up");
    let event: Stripe.Event;
    try {
      event = s.webhooks.constructEvent(req.body, req.headers["stripe-signature"] as string, secret);
    } catch (err: any) {
      console.error("[billing] webhook signature failed:", err?.message);
      return res.status(400).send("Bad signature");
    }
    try {
      if (event.type === "checkout.session.completed") {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === "subscription" && session.subscription) {
          const sub = await s.subscriptions.retrieve(session.subscription as string);
          await saveSubscription(sub, session.client_reference_id);
        }
      } else if (event.type.startsWith("customer.subscription.")) {
        await saveSubscription(event.data.object as Stripe.Subscription);
      }
    } catch (err: any) {
      console.error("[billing] webhook handling failed:", err?.message);
      return res.status(500).send("Webhook error");
    }
    res.json({ received: true });
  });
}

export function registerBillingRoutes(app: Express, requireAuth: any) {
  app.get("/api/billing/status", requireAuth, async (req, res) => {
    const user = req.user as any;
    const sub = await getSubscription(user.id);
    res.json({
      free: FREE_FOR_EVERYONE,
      enabled: !FREE_FOR_EVERYONE && !!stripe(),
      premium: await hasPremium(user),
      subscribed: await isSubscribed(user.id),
      plan: sub?.plan ?? null,
      status: sub?.status ?? null,
      renewsAt: sub?.current_period_end ?? null,
      cancelAtPeriodEnd: !!sub?.cancel_at_period_end,
      plans: await listPlans(),
    });
  });

  app.post("/api/billing/checkout", requireAuth, async (req, res) => {
    const s = stripe();
    if (!s) return res.status(503).json({ message: "Subscriptions aren't open yet. Please check back soon." });
    const user = req.user as any;
    const plan = String(req.body?.plan ?? "") as PlanKey;
    const price = PLAN_KEYS.includes(plan) ? priceIdFor(plan) : undefined;
    if (!price) return res.status(400).json({ message: "Please choose a plan." });
    if (await isSubscribed(user.id)) return res.status(409).json({ message: "You're already subscribed." });
    try {
      const existing = await getSubscription(user.id);
      const base = appUrl(req);
      const session = await s.checkout.sessions.create({
        mode: "subscription",
        line_items: [{ price, quantity: 1 }],
        client_reference_id: user.id,
        ...(existing?.stripe_customer_id
          ? { customer: existing.stripe_customer_id }
          : { customer_email: user.email || undefined }),
        subscription_data: { metadata: { userId: user.id } },
        metadata: { userId: user.id },
        allow_promotion_codes: true,
        success_url: `${base}/premium?success=1`,
        cancel_url: `${base}/premium`,
      });
      res.json({ url: session.url });
    } catch (err: any) {
      console.error("[billing] checkout failed:", err?.message);
      res.status(500).json({ message: "Couldn't start checkout. Please try again." });
    }
  });

  app.post("/api/billing/portal", requireAuth, async (req, res) => {
    const s = stripe();
    const sub = await getSubscription((req.user as any).id);
    if (!s || !sub?.stripe_customer_id) return res.status(404).json({ message: "No subscription found." });
    try {
      const portal = await s.billingPortal.sessions.create({
        customer: sub.stripe_customer_id,
        return_url: `${appUrl(req)}/premium`,
      });
      res.json({ url: portal.url });
    } catch (err: any) {
      console.error("[billing] portal failed:", err?.message);
      res.status(500).json({ message: "Couldn't open subscription settings." });
    }
  });

  /** After checkout returns, confirm with Stripe directly in case the webhook is slow. */
  app.post("/api/billing/refresh", requireAuth, async (req, res) => {
    const s = stripe();
    const user = req.user as any;
    if (s) {
      try {
        const sub = await getSubscription(user.id);
        let customerId = sub?.stripe_customer_id as string | undefined;
        if (!customerId && user.email) {
          const found = await s.customers.list({ email: user.email, limit: 1 });
          customerId = found.data[0]?.id;
        }
        if (customerId) {
          const subs = await s.subscriptions.list({ customer: customerId, status: "all", limit: 5 });
          const mine = subs.data.find((x) => x.metadata?.userId === user.id) ?? subs.data[0];
          if (mine) await saveSubscription(mine, user.id);
        }
      } catch (err: any) {
        console.error("[billing] refresh failed:", err?.message);
      }
    }
    res.json({ premium: await hasPremium(user) });
  });
}

export function requirePremiumMiddleware(req: Request, res: Response, next: NextFunction) {
  hasPremium(req.user as any)
    .then((ok) => (ok ? next() : res.status(402).json({ message: PREMIUM_REQUIRED_MESSAGE, premiumRequired: true })))
    .catch(() => next());
}
