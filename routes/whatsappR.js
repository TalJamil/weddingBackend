const express = require("express");
const router = express.Router();
const { sendMessage, sendBulkMessages, getStatus, getQR, logout, restart, getBulkConfig, startBulkJob, getJob, listJobs, cancelJob, clearJobs, deleteJob } = require("../services/whatsappService");
const Guest = require("../models/guestModel");
const ActivityLog = require("../models/activityLogModel");
const { requireAuth } = require("./authR");
const crypto = require("crypto");

// כל ה-WhatsApp endpoints דורשים אדמין מחובר
router.use(requireAuth);

// בדיקת סטטוס חיבור WhatsApp
router.get("/status", (req, res) => {
  res.json(getStatus());
});

// קבלת QR Code לסריקה
router.get("/qr", (req, res) => {
  const qr = getQR();
  if (!qr) {
    return res.json({ message: "אין QR — ייתכן שכבר מחובר או שהחיבור טרם אותחל" });
  }
  res.json({ qr });
});

// קבלת הגדרות שליחה מרובה + מכסה יומית
router.get("/bulk-config", (req, res) => {
  res.json(getBulkConfig());
});

// הערכת משך משוער לשליחת bulk — להציגה ב-UI לפני האישור
router.post("/bulk-estimate", (req, res) => {
  const cfg = getBulkConfig();
  const count = parseInt(req.body?.count, 10) || 0;
  if (count <= 0) return res.status(400).json({ error: "count חייב להיות מספר חיובי" });
  const avgDelay = (cfg.minDelayMs + cfg.maxDelayMs) / 2;
  const avgTyping = (cfg.typingMinMs + cfg.typingMaxMs) / 2;
  const avgBatchSize = (cfg.batchSizeMin + cfg.batchSizeMax) / 2;
  const avgBatchPause = (cfg.batchPauseMinMs + cfg.batchPauseMaxMs) / 2;
  const batches = Math.max(0, Math.ceil(count / avgBatchSize) - 1);
  const totalMs = count * (avgDelay + avgTyping) + batches * avgBatchPause;
  res.json({
    count,
    estimatedSeconds: Math.round(totalMs / 1000),
    estimatedMinutes: Math.round(totalMs / 60000),
    config: cfg,
  });
});

// שליחת הודעה למספר בודד (עם תמיכה ב-{name} ו-{link})
// message יכול להיות מחרוזת או אובייקט { he, en, it }
router.post("/send", async (req, res) => {
  try {
    const { phone, message, invitationUrl } = req.body;
    if (!phone || !message) {
      return res.status(400).json({ error: "חובה לשלוח phone ו-message" });
    }
    const guest = await Guest.findOne({ phone });
    const lang = guest?.language || "he";

    // אם אין טוקן למוזמן — מייצרים אחד ושומרים
    if (guest && !guest.rsvpToken) {
      guest.rsvpToken = crypto.randomBytes(16).toString("hex");
      await guest.save();
    }

    let baseMessage = message;
    if (typeof message === "object" && !Array.isArray(message)) {
      baseMessage = message[lang] || message.he || message.en || message.it || "";
    }
    let personalMessage = baseMessage;
    if (guest) {
      personalMessage = personalMessage.replace(/{name}/g, guest.fullName);
    }
    if (invitationUrl) {
      const link = guest?.rsvpToken
        ? `${invitationUrl}?token=${encodeURIComponent(guest.rsvpToken)}&lang=${lang}`
        : `${invitationUrl}?lang=${lang}`;
      personalMessage = personalMessage.replace(/{link}/g, link);
    }
    await sendMessage(phone, personalMessage, lang);

    if (guest) {
      await Guest.updateOne({ _id: guest._id }, { $inc: { whatsappSentCount: 1 } });
    }

    ActivityLog.create({
      type: "whatsapp",
      title: "שליחת WhatsApp בודד",
      description: `נשלחה הודעה ל-${guest?.fullName || phone}`,
      user: req.user?.firstName || "מנהל",
    }).catch(() => {});

    res.json({ success: true, message: "ההודעה נשלחה בהצלחה" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// שליחת הודעה לכל המוזמנים או למוזמנים נבחרים — מתחיל ג'וב ברקע ומחזיר jobId מיד
router.post("/send-all", async (req, res) => {
  try {
    const { message, invitationUrl, guestIds, limit } = req.body;
    if (!message) {
      return res.status(400).json({ error: "חובה לשלוח message" });
    }
    // limit אופציונלי — אם לא נשלח, ברירת המחדל היא 189
    const DEFAULT_LIMIT = 189;
    const sendLimit = (typeof limit === "number" && limit > 0 && Number.isFinite(limit))
      ? Math.floor(limit)
      : DEFAULT_LIMIT;
    let guests;
    let target = "כולם";
    if (Object.prototype.hasOwnProperty.call(req.body, "guestIds")) {
      if (!Array.isArray(guestIds)) {
        return res.status(400).json({ error: "guestIds חייב להיות מערך" });
      }
      if (guestIds.length === 0) {
        return res.status(400).json({ error: "לא נבחרו מוזמנים לשליחה" });
      }
      const validIds = guestIds.filter((id) => /^[0-9a-fA-F]{24}$/.test(id));
      if (validIds.length === 0) {
        return res.status(400).json({ error: "אין IDs תקינים" });
      }
      guests = await Guest.find({ _id: { $in: validIds } });
      target = `נבחרים (${guests.length})`;
    } else {
      guests = await Guest.find();
    }
    if (guests.length === 0) {
      return res.status(404).json({ error: "אין מוזמנים ברשימה" });
    }

    // מניעת תחילת ג'וב נוסף אם יש כבר ג'וב רצים
    const running = listJobs().filter((j) => j.status === "running");
    if (running.length > 0) {
      return res.status(409).json({
        error: "יש כבר שליחה פעילה. המתן/י לסיומה או בטל/י אותה לפני ההשכה.",
        runningJobId: running[0].id,
      });
    }

    const jobId = startBulkJob(guests, message, invitationUrl, {
      target,
      user: req.user?.firstName || "מנהל",
      limit: sendLimit,
    });

    const effectiveTotal = sendLimit ? Math.min(sendLimit, guests.length) : guests.length;

    ActivityLog.create({
      type: "whatsapp",
      title: "התחילה שליחת WhatsApp מרובה",
      description: `יעד: ${target} | מוזמנים: ${guests.length}${sendLimit ? ` | הוגבל ל-${effectiveTotal}` : ""}`,
      user: req.user?.firstName || "מנהל",
    }).catch((err) => console.error("[ActivityLog]", err?.message));

    return res.status(202).json({
      success: true,
      jobId,
      total: effectiveTotal,
      message: "השליחה התחילה ברקע. עקוב/י אחר התקדמות בטאב 'WhatsApp ברקע'",
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// רשימת ג'ובים (לתצוגה בנאבבר ובעמודה יעודית)
router.get("/jobs", (req, res) => {
  const jobs = listJobs().map((j) => ({
    id: j.id,
    status: j.status,
    total: j.total,
    sent: j.sent,
    failed: j.failed,
    invalid: j.invalid,
    skipped: j.skipped,
    currentName: j.currentName,
    currentPhone: j.currentPhone,
    target: j.target,
    user: j.user,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
    error: j.error,
  }));
  res.json({ jobs });
});

// פרטי ג'וב יחיד (כולל תוצאות מלאות)
router.get("/jobs/:id", (req, res) => {
  const j = getJob(req.params.id);
  if (!j) return res.status(404).json({ error: "ג'וב לא נמצא" });
  res.json(j);
});

// ביטול ג'וב רץ
router.post("/jobs/:id/cancel", (req, res) => {
  const ok = cancelJob(req.params.id);
  if (!ok) return res.status(400).json({ error: "הג'וב לא רץ או לא נמצא" });

  ActivityLog.create({
    type: "whatsapp",
    title: "ביטול שליחת WhatsApp",
    description: "המשתמש ביקש לעצור את שליחת ה-WhatsApp הרצה",
    user: req.user?.firstName || "מנהל",
  }).catch((err) => console.error("[ActivityLog]", err?.message));

  res.json({ success: true });
});

// ניקוי לוגים: מחיקת כל הג'ובים שהסתיימו (ברירת מחדל) או הכל
router.delete("/jobs", (req, res) => {
  const scope = req.query.scope === "all" ? "all" : "finished";
  const removed = clearJobs(scope);
  ActivityLog.create({
    type: "whatsapp",
    title: "ניקוי לוגי שליחות WhatsApp",
    description: `נמחקו ${removed} רשומות (${scope === "all" ? "כולל פעילות" : "רק שהסתיימו"})`,
    user: req.user?.firstName || "מנהל",
  }).catch((err) => console.error("[ActivityLog]", err?.message));
  res.json({ success: true, removed });
});

// מחיקת ג'וב יחיד (רק אם לא רץ)
router.delete("/jobs/:id", (req, res) => {
  const ok = deleteJob(req.params.id);
  if (!ok) return res.status(400).json({ error: "לא ניתן למחוק ג'וב פעיל או שלא נמצא" });
  res.json({ success: true });
});

// התנתקות מ-WhatsApp
router.post("/logout", async (req, res) => {
  try {
    await logout();
    res.json({ success: true, message: "WhatsApp התנתק בהצלחה" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// אתחול מחדש של הקליינט — לשימוש כשה-QR תקוע/חסר ולא מחוברים.
// בלי מחיקת סשן כברירת מחדל — הסשן הקיים נשמר והחיבור מתחדש אוטומטית.
// עם ?wipe=true — גם מוחק את הסשן (יקפיץ QR חדש גם אם מחובר כרגע).
router.post("/restart", async (req, res) => {
  try {
    const wipeSession = req.query.wipe === "true" || req.body?.wipe === true;
    const result = await restart({ wipeSession });
    res.json({ success: true, ...result, message: wipeSession ? "WhatsApp אותחל מחדש והסשן נמחק — המתן ל-QR" : "WhatsApp אותחל מחדש — המתן להתחברות" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
