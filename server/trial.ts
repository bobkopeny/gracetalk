import type { Express, Request, Response, NextFunction } from "express";
import { pool } from "./db";
import { getSetting, setSetting } from "./accountRoutes";
import { isSubscribed, FREE_FOR_EVERYONE } from "./billing";

/**
 * Free trial: every account gets TRIAL_DAYS of full access, no card needed.
 * The clock starts at sign-up. Accounts that existed before the trial launched, and the
 * owner (ADMIN_USER_ID), are never limited.
 * The trial belongs to the signed-in account: there is no link or code that grants
 * free access, and the feedback bonus can only be earned once, so access always ends.
 */
export const DEFAULT_TRIAL_DAYS = 14;
/** Giving honest feedback (a completed survey, not a skip) adds this many days — once per account. */
export const FEEDBACK_BONUS_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

type TrialConfig = { launchedAt: string; days: number };

async function trialConfig(): Promise<TrialConfig> {
  const existing = await getSetting<TrialConfig | null>("trial", null);
  if (existing?.launchedAt) return { ...existing, days: existing.days ?? DEFAULT_TRIAL_DAYS };
  const fresh = { launchedAt: new Date().toISOString(), days: DEFAULT_TRIAL_DAYS };
  await setSetting("trial", fresh);
  return fresh;
}

export async function runTrialMigrations() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS trial_surveys (
        id SERIAL PRIMARY KEY,
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        enjoyment INTEGER,
        helpfulness INTEGER,
        recommend INTEGER,
        liked_most TEXT,
        improve TEXT,
        skipped BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await pool.query(`ALTER TABLE trial_surveys ADD COLUMN IF NOT EXISTS endorsement TEXT;`);
    await pool.query(`ALTER TABLE trial_surveys ADD COLUMN IF NOT EXISTS share_ok BOOLEAN NOT NULL DEFAULT FALSE;`);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS voice_usage (
        id SERIAL PRIMARY KEY,
        user_id VARCHAR REFERENCES users(id) ON DELETE CASCADE,
        conversation_id INTEGER,
        room_name TEXT UNIQUE,
        seconds INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await trialConfig();
    console.log("[db] Migration: trial_surveys + voice_usage ready");
  } catch (err: any) {
    console.error("[db] Trial migration warning (non-fatal):", err?.message);
  }
}

function isOwner(userId: string) {
  return !!process.env.ADMIN_USER_ID && userId === process.env.ADMIN_USER_ID;
}

async function hasGivenFeedback(userId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `SELECT 1 FROM trial_surveys WHERE user_id = $1 AND skipped = FALSE LIMIT 1`,
    [userId],
  );
  return (rowCount ?? 0) > 0;
}

export async function getTrialStatus(user: { id: string; createdAt?: Date | string | null }) {
  const cfg = await trialConfig();
  const launched = new Date(cfg.launchedAt).getTime();
  const created = user.createdAt ? new Date(user.createdAt).getTime() : Date.now();
  const startsAt = Math.max(launched, created);
  const feedbackBonus = await hasGivenFeedback(user.id);
  const endsAt = startsAt + (cfg.days + (feedbackBonus ? FEEDBACK_BONUS_DAYS : 0)) * DAY_MS;
  // Accounts created before the free trial launched keep their access unchanged.
  const grandfathered = !!user.createdAt && created < launched;
  const subscribed = await isSubscribed(user.id);
  const owner = isOwner(user.id) || grandfathered || subscribed;
  const msLeft = endsAt - Date.now();
  if (FREE_FOR_EVERYONE) {
    return {
      free: true,
      days: 0,
      endsAt: null as string | null,
      daysLeft: 0,
      ended: false,
      exempt: owner,
      grandfathered,
      subscribed,
      feedbackBonusEarned: false,
      feedbackBonusDays: 0,
    };
  }
  return {
    free: false,
    days: cfg.days,
    endsAt: new Date(endsAt).toISOString(),
    daysLeft: Math.max(0, Math.ceil(msLeft / DAY_MS)),
    ended: !owner && msLeft <= 0,
    exempt: owner,
    grandfathered,
    subscribed,
    feedbackBonusEarned: feedbackBonus,
    feedbackBonusDays: FEEDBACK_BONUS_DAYS,
  };
}

export const TRIAL_ENDED_MESSAGE =
  "Your free trial of GraceTalk has ended. Thank you so much for trying it! Subscribe to GraceTalk Premium to keep practicing.";

/** Blocks starting or continuing practice once the free trial has ended. */
export async function requireActiveTrial(req: Request, res: Response, next: NextFunction) {
  try {
    const user = req.user as any;
    if (!user) return next();
    const status = await getTrialStatus(user);
    if (status.ended) {
      return res.status(402).json({ message: TRIAL_ENDED_MESSAGE, trialEnded: true });
    }
  } catch (err) {
    console.error("trial check failed (allowing):", err);
  }
  next();
}

async function completedPracticeCount(userId: string): Promise<number> {
  const { rows } = await pool.query(
    `SELECT COUNT(DISTINCT f.conversation_id)::int AS n
       FROM feedbacks f JOIN conversations c ON c.id = f.conversation_id
      WHERE c.user_id = $1`,
    [userId],
  );
  return rows[0]?.n ?? 0;
}

const SURVEY_AFTER_PRACTICES = 2;

function clampRating(v: unknown, min: number, max: number): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function cleanText(v: unknown): string | null {
  const s = String(v ?? "").trim().slice(0, 2000);
  return s || null;
}

export function registerTrialRoutes(app: Express, requireAuth: any, requireAdmin: any) {
  app.get("/api/trial/status", requireAuth, async (req, res) => {
    const user = req.user as any;
    const [status, practices, answered] = await Promise.all([
      getTrialStatus(user),
      completedPracticeCount(user.id),
      pool.query(`SELECT 1 FROM trial_surveys WHERE user_id = $1 LIMIT 1`, [user.id]),
    ]);
    const voiceMinutesLeft = FREE_FOR_EVERYONE
      ? Math.max(0, Math.floor((FREE_VOICE_MINUTES_PER_MONTH * 60 - (await voiceSecondsThisMonth(user.id))) / 60))
      : Math.max(0, Math.floor((TRIAL_VOICE_MINUTES * 60 - (await voiceSecondsUsed(user.id))) / 60));
    res.json({
      ...status,
      practices,
      voiceMinutesLeft,
      // Ask once after a couple of practices; if they skipped, offer it again when the
      // trial ends so they can still earn the feedback bonus.
      surveyDue: FREE_FOR_EVERYONE
        ? !isOwner(user.id) && (answered.rowCount ?? 0) === 0 && practices >= SURVEY_AFTER_PRACTICES
        : !status.exempt && !status.feedbackBonusEarned &&
        (((answered.rowCount ?? 0) === 0 && practices >= SURVEY_AFTER_PRACTICES) || status.ended),
    });
  });

  app.post("/api/trial/survey", requireAuth, async (req, res) => {
    const user = req.user as any;
    const b = req.body ?? {};
    const skipped = b.skipped === true;
    const prior = await pool.query(`SELECT skipped FROM trial_surveys WHERE user_id = $1`, [user.id]);
    if (prior.rows.some((r: any) => r.skipped === false)) {
      return res.status(409).json({ message: "Thanks — you've already shared your feedback." });
    }
    if (skipped && prior.rowCount) return res.status(201).json({ ok: true });
    const ratings = [clampRating(b.enjoyment, 1, 5), clampRating(b.helpfulness, 1, 5), clampRating(b.recommend, 0, 10)];
    if (!skipped && ratings.some((r) => r === null)) {
      return res.status(400).json({ message: "Please answer the three rating questions." });
    }
    if (!skipped) await pool.query(`DELETE FROM trial_surveys WHERE user_id = $1 AND skipped = TRUE`, [user.id]);
    await pool.query(
      `INSERT INTO trial_surveys (user_id, enjoyment, helpfulness, recommend, liked_most, improve, skipped, endorsement, share_ok)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        user.id,
        skipped ? null : ratings[0],
        skipped ? null : ratings[1],
        skipped ? null : ratings[2],
        skipped ? null : cleanText(b.likedMost),
        skipped ? null : cleanText(b.improve),
        skipped,
        skipped ? null : cleanText(b.endorsement),
        !skipped && b.shareOk === true && !!cleanText(b.endorsement),
      ],
    );
    res.status(201).json({ ok: true, bonusDays: skipped || FREE_FOR_EVERYONE ? 0 : FEEDBACK_BONUS_DAYS });
  });

  app.get("/api/admin/trial-surveys", requireAdmin, async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT s.id, s.enjoyment, s.helpfulness, s.recommend, s.liked_most AS "likedMost", s.improve,
              s.endorsement, s.share_ok AS "shareOk",
              s.created_at AS "createdAt", u.first_name AS "firstName", u.last_name AS "lastName", u.email
         FROM trial_surveys s JOIN users u ON u.id = s.user_id
        WHERE s.skipped = FALSE
        ORDER BY s.created_at DESC`,
    );
    const skipped = await pool.query(`SELECT COUNT(*)::int AS n FROM trial_surveys WHERE skipped = TRUE`);
    const avg = (key: "enjoyment" | "helpfulness" | "recommend") => {
      const vals = rows.map((r: any) => r[key]).filter((v: any) => typeof v === "number");
      return vals.length ? Math.round((vals.reduce((a: number, b: number) => a + b, 0) / vals.length) * 10) / 10 : null;
    };
    res.json({
      responses: rows,
      skippedCount: skipped.rows[0]?.n ?? 0,
      averages: { enjoyment: avg("enjoyment"), helpfulness: avg("helpfulness"), recommend: avg("recommend") },
    });
  });
}


// --- Voice minutes ---------------------------------------------------------------------
/** Longest single voice conversation. */
export const MAX_CALL_SECONDS = 15 * 60;
/** Voice minutes included in the free trial (typed practice stays unlimited). */
export const TRIAL_VOICE_MINUTES = 60;

export async function voiceSecondsUsed(userId: string): Promise<number> {
  const { rows } = await pool.query(`SELECT COALESCE(SUM(seconds), 0)::int AS s FROM voice_usage WHERE user_id = $1`, [userId]);
  return rows[0]?.s ?? 0;
}

/** Free voice minutes each person gets per calendar month (typed practice is unlimited). */
export const FREE_VOICE_MINUTES_PER_MONTH = Number(process.env.FREE_VOICE_MINUTES_PER_MONTH) || 60;

export async function voiceSecondsThisMonth(userId: string): Promise<number> {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(seconds), 0)::int AS s FROM voice_usage
      WHERE user_id = $1 AND created_at >= date_trunc('month', NOW())`,
    [userId],
  );
  return rows[0]?.s ?? 0;
}

/** How long the next voice call may run, or 0 if the voice minutes are used up. */
export async function allowedCallSeconds(user: { id: string; createdAt?: Date | string | null }): Promise<number> {
  if ((await getTrialStatus(user)).exempt) return MAX_CALL_SECONDS;
  if (FREE_FOR_EVERYONE) {
    const left = FREE_VOICE_MINUTES_PER_MONTH * 60 - (await voiceSecondsThisMonth(user.id));
    return Math.max(0, Math.min(MAX_CALL_SECONDS, left));
  }
  const remaining = TRIAL_VOICE_MINUTES * 60 - (await voiceSecondsUsed(user.id));
  return Math.max(0, Math.min(MAX_CALL_SECONDS, remaining));
}

export async function recordVoiceUsage(roomName: string, conversationId: number | null, userId: string | null, seconds: number) {
  await pool.query(
    `INSERT INTO voice_usage (user_id, conversation_id, room_name, seconds) VALUES ($1, $2, $3, $4)
     ON CONFLICT (room_name) DO UPDATE SET seconds = GREATEST(voice_usage.seconds, EXCLUDED.seconds)`,
    [userId, conversationId, roomName, Math.max(0, Math.min(Math.round(seconds), 4 * 3600))],
  );
}
