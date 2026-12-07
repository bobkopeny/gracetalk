import type { Express } from "express";
import { createHash, randomBytes } from "crypto";
import rateLimit from "express-rate-limit";
import { pool } from "./db";
import { hashPassword } from "./replit_integrations/auth/replitAuth";

const RESET_TTL_MS = 60 * 60 * 1000; // reset links expire in 1 hour

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Sends an email through Resend when RESEND_API_KEY and EMAIL_FROM are set.
 * Without them, the email is written to the server log so the owner can still see it.
 */
export async function sendEmail(to: string, subject: string, text: string): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    console.warn(`[email] RESEND_API_KEY/EMAIL_FROM not set — email NOT sent. To: ${to} | Subject: ${subject}\n${text}`);
    return false;
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, text }),
    });
    if (!res.ok) {
      console.error("[email] send failed:", res.status, await res.text());
      return false;
    }
    return true;
  } catch (err: any) {
    console.error("[email] send error:", err?.message);
    return false;
  }
}

export async function runAccountMigrations() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id SERIAL PRIMARY KEY,
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TIMESTAMP NOT NULL,
        used_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    console.log("[db] Migration: password_reset_tokens + app_settings ready");
  } catch (err: any) {
    console.error("[db] Migration warning (non-fatal):", err?.message);
  }
}

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  try {
    const { rows } = await pool.query(`SELECT value FROM app_settings WHERE key = $1`, [key]);
    return rows.length ? (rows[0].value as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function setSetting(key: string, value: unknown) {
  await pool.query(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)],
  );
}

/** Permanently deletes a user and everything that belongs to them, in one transaction. */
export async function deleteUserCompletely(userId: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const convIds = (await client.query(`SELECT id FROM conversations WHERE user_id = $1`, [userId])).rows.map((r: any) => r.id);
    if (convIds.length) {
      await client.query(`DELETE FROM feedbacks WHERE conversation_id = ANY($1::int[])`, [convIds]);
      await client.query(`DELETE FROM messages WHERE conversation_id = ANY($1::int[])`, [convIds]);
      await client.query(`DELETE FROM conversations WHERE id = ANY($1::int[])`, [convIds]);
    }
    await client.query(`DELETE FROM user_progress WHERE user_id = $1`, [userId]);
    const personaIds = (await client.query(`SELECT id FROM personas WHERE user_id = $1`, [userId])).rows.map((r: any) => r.id);
    if (personaIds.length) {
      await client.query(`DELETE FROM user_progress WHERE persona_id = ANY($1::int[])`, [personaIds]);
      await client.query(`DELETE FROM personas WHERE id = ANY($1::int[])`, [personaIds]);
    }
    await client.query(`DELETE FROM user_testimonials WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM password_reset_tokens WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM sessions WHERE sess->'passport'->>'user' = $1`, [userId]);
    await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export function registerAccountRoutes(app: Express) {
  const resetLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: "Too many requests. Please try again later." },
  });

  // --- Delete my account ---
  app.delete("/api/account", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = req.user.id as string;
    if (process.env.ADMIN_USER_ID && userId === process.env.ADMIN_USER_ID) {
      return res.status(400).json({ message: "The owner account can't be deleted from the app." });
    }
    try {
      // When paid plans exist (Part C), cancel the Stripe subscription here first.
      await deleteUserCompletely(userId);
      req.logout(() => {
        req.session?.destroy?.(() => {});
        res.clearCookie("connect.sid");
        res.json({ ok: true });
      });
    } catch (err: any) {
      console.error("[account] delete failed:", err?.message);
      res.status(500).json({ message: "Could not delete your account. Please try again." });
    }
  });

  // --- Forgot password: email a reset link ---
  app.post("/api/forgot-password", resetLimit, async (req, res) => {
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    // Always give the same answer so nobody can check which emails have accounts.
    const done = () => res.json({ ok: true });
    if (!email) return done();
    try {
      const { rows } = await pool.query(`SELECT id, email FROM users WHERE LOWER(email) = $1 LIMIT 1`, [email]);
      if (!rows.length) return done();
      const user = rows[0];
      const token = randomBytes(32).toString("hex");
      await pool.query(`DELETE FROM password_reset_tokens WHERE user_id = $1`, [user.id]);
      await pool.query(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
        [user.id, sha256(token), new Date(Date.now() + RESET_TTL_MS)],
      );
      const base = process.env.APP_BASE_URL || `${req.protocol}://${req.get("host")}`;
      const link = `${base}/reset-password?token=${token}`;
      await sendEmail(
        user.email,
        "Reset your GRACE Talk password",
        `Someone asked to reset the password for your GRACE Talk account.\n\n` +
          `To choose a new password, open this link (it expires in 1 hour):\n${link}\n\n` +
          `If you didn't ask for this, you can ignore this email. Your password won't change.`,
      );
      done();
    } catch (err: any) {
      console.error("[account] forgot-password failed:", err?.message);
      done();
    }
  });

  // --- Reset password with the emailed token ---
  app.post("/api/reset-password", resetLimit, async (req, res) => {
    const token = String(req.body?.token ?? "");
    const password = String(req.body?.password ?? "");
    if (!token) return res.status(400).json({ message: "This reset link is invalid." });
    if (password.length < 8) return res.status(400).json({ message: "Password must be at least 8 characters." });
    try {
      const { rows } = await pool.query(
        `SELECT id, user_id FROM password_reset_tokens
         WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW() LIMIT 1`,
        [sha256(token)],
      );
      if (!rows.length) {
        return res.status(400).json({ message: "This reset link has expired or was already used. Please request a new one." });
      }
      const { id, user_id } = rows[0];
      await pool.query(`UPDATE users SET password = $1, updated_at = NOW() WHERE id = $2`, [await hashPassword(password), user_id]);
      await pool.query(`UPDATE password_reset_tokens SET used_at = NOW() WHERE id = $1`, [id]);
      // Sign out every existing session for this account, for safety.
      await pool.query(`DELETE FROM sessions WHERE sess->'passport'->>'user' = $1`, [user_id]);
      res.json({ ok: true });
    } catch (err: any) {
      console.error("[account] reset-password failed:", err?.message);
      res.status(500).json({ message: "Could not reset your password. Please try again." });
    }
  });
}
