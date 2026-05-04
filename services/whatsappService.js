const { Client, LocalAuth } = require("whatsapp-web.js");
const qrcode = require("qrcode-terminal");
const fs = require("fs");
const path = require("path");
const { toWhatsAppNumber } = require("../utils/phone");

let client = null;
let isReady = false;
let isAuthenticated = false;
let lastQR = null;

function initWhatsApp() {
  try {
    client = new Client({
      authStrategy: new LocalAuth({ dataPath: process.env.WA_SESSION_PATH || ".wwebjs_auth" }),
      // קאש לגרסת WhatsApp Web — מונע הורדה מהאינטרנט בכל אתחול
      webVersionCache: {
        type: "remote",
        remotePath: "https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.3000.1023223821-alpha.html",
      },
      // השתלטות על סשן קיים אם יש קונפליקט — מקצר זמן חיבור
      takeoverOnConflict: true,
      takeoverTimeoutMs: 10000,
      // מגדיל את זמן ההמתנה לאתחול ראשוני (ברירת מחדל היא 0=ללא timeout)
      qrMaxRetries: 5,
      puppeteer: {
        headless: true,
        executablePath: process.env.CHROMIUM_PATH || undefined,
        // מגדיל את ה-timeout של פתיחת הדף (navigation) — בלעדיו לפעמים מתקשר אינסופית
        timeout: 180000,
        // 🔑 הקריטי: protocolTimeout — ברירת מחדל 180s. ב-Docker/VM חלשים
        // הטעינה הראשונה של WhatsApp Web (Runtime.callFunctionOn) חורגת.
        // 5 דקות = מספיק זמן גם ל-cold-start איטי.
        protocolTimeout: 300000,
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
          "--disable-gpu",
          "--disable-extensions",
          "--disable-background-networking",
          "--disable-default-apps",
          "--disable-sync",
          "--disable-translate",
          "--no-first-run",
          "--disable-software-rasterizer",
          // ⚠️ אין להוסיף --js-flags=--max-old-space-size=XXX או --renderer-process-limit=1 או --single-process —
          // זה חונק את V8 וגורם לסנכרון WhatsApp לקחת דקות ארוכות אחרי סריקת ה-QR או לקרוס.
          // WhatsApp Web צריך 300-500MB ל-cold-start.
        ],
      },
    });

    client.on("qr", (qr) => {
      lastQR = qr;
      console.log("📱 סרוק את ה-QR Code הבא עם WhatsApp:");
      qrcode.generate(qr, { small: true });
    });

    client.on("ready", () => {
      isReady = true;
      isAuthenticated = true;
      lastQR = null;
      console.log("✅ WhatsApp מחובר ומוכן!");
    });

    client.on("authenticated", () => {
      isAuthenticated = true;
      lastQR = null;
      console.log("🔐 WhatsApp אומת בהצלחה — ממתין לסנכרון...");
    });

    client.on("auth_failure", (msg) => {
      isReady = false;
      isAuthenticated = false;
      console.error("❌ שגיאת אימות WhatsApp:", msg);
    });

    client.on("disconnected", (reason) => {
      isReady = false;
      isAuthenticated = false;
      console.log("🔌 WhatsApp התנתק:", reason);
    });

    client.initialize().catch(async (err) => {
      console.error("⚠️ WhatsApp initialization failed:", err.message);
      console.log("⚠️ השרת ממשיך לעבוד בלי WhatsApp");
      // ניקוי הקליינט הכושל — אחרת תהליך Chromium נשאר תקוע ברקע
      // וה-retry הבא יוצר עוד אחד עד ש-RAM נגמר.
      try {
        if (client) {
          await Promise.race([
            client.destroy(),
            new Promise((resolve) => setTimeout(resolve, 5000)),
          ]);
        }
      } catch (e) {
        // נבלע — לא קריטי
      }
      client = null;
      isReady = false;
      isAuthenticated = false;
      lastQR = null;
    });
  } catch (err) {
    console.error("⚠️ WhatsApp setup failed:", err.message);
    console.log("⚠️ השרת ממשיך לעבוד בלי WhatsApp");
  }
}

// ===== Anti-ban configuration =====
// כל הערכים ניתנים להגדרה דרך משתני סביבה
const WA_CONFIG = {
  minDelayMs: parseInt(process.env.WA_MIN_DELAY || "8000", 10),    // השהייה מינימלית בין הודעות
  maxDelayMs: parseInt(process.env.WA_MAX_DELAY || "20000", 10),   // השהייה מקסימלית
  batchSize: parseInt(process.env.WA_BATCH_SIZE || "25", 10),      // הודעות לאצווה
  batchPauseMs: parseInt(process.env.WA_BATCH_PAUSE || "120000", 10), // הפסקה בין אצוות (2 דק')
  typingMinMs: parseInt(process.env.WA_TYPING_MIN || "2000", 10),  // משך הקלדה מינימלי
  typingMaxMs: parseInt(process.env.WA_TYPING_MAX || "5000", 10),  // משך הקלדה מקסימלי
  dailyCap: parseInt(process.env.WA_DAILY_CAP || "300", 10),       // תקרה יומית
  activeHourStart: parseInt(process.env.WA_HOUR_START || "9", 10),       // 09:00
  activeHourEnd: parseInt(process.env.WA_HOUR_END || "22", 10),          // שעה מלאה לסיום השליחה
  activeMinuteStart: parseInt(process.env.WA_MINUTE_START || "0", 10),   // 0 לעגול
  activeMinuteEnd: parseInt(process.env.WA_MINUTE_END || "30", 10),      // 22:30
  enforceActiveHours: process.env.WA_ENFORCE_HOURS !== "false",
  shuffleOrder: process.env.WA_SHUFFLE !== "false",                 // ברירת מחדל: כן
};

// מונה יומי בזיכרון — מתאפס אוטומטית בכל יום
const dailyCounter = { date: null, count: 0 };
function getTodayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}
function incrementDailyCount() {
  const today = getTodayKey();
  if (dailyCounter.date !== today) {
    dailyCounter.date = today;
    dailyCounter.count = 0;
  }
  dailyCounter.count += 1;
  return dailyCounter.count;
}
function getDailyCount() {
  if (dailyCounter.date !== getTodayKey()) return 0;
  return dailyCounter.count;
}

function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function isWithinActiveHours() {
  if (!WA_CONFIG.enforceActiveHours) return true;
  const now = new Date();
  const minutes = now.getHours() * 60 + now.getMinutes();
  const start = WA_CONFIG.activeHourStart * 60 + (WA_CONFIG.activeMinuteStart || 0);
  const end = WA_CONFIG.activeHourEnd * 60 + (WA_CONFIG.activeMinuteEnd || 0);
  return minutes >= start && minutes < end;
}

function formatActiveHours() {
  const pad = (n) => String(n).padStart(2, "0");
  const s = `${pad(WA_CONFIG.activeHourStart)}:${pad(WA_CONFIG.activeMinuteStart || 0)}`;
  const e = `${pad(WA_CONFIG.activeHourEnd)}:${pad(WA_CONFIG.activeMinuteEnd || 0)}`;
  return `${s}-${e}`;
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// עוטף לכל קריאה ל-whatsapp-web.js כדי למנוע תלייה אין-סופית
function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timeout after ${ms}ms: ${label || "operation"}`)), ms);
    Promise.resolve(promise)
      .then((v) => { clearTimeout(t); resolve(v); })
      .catch((e) => { clearTimeout(t); reject(e); });
  });
}

// שינה הניתן להתעורר — בדיקת ביטול כל למשל 200ms
async function interruptibleDelay(ms, shouldCancel) {
  const step = 200;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (typeof shouldCancel === "function" && shouldCancel()) return true;
    await new Promise((r) => setTimeout(r, Math.min(step, end - Date.now())));
  }
  return false;
}

// ===== End anti-ban config =====

// שליחת הודעה למספר טלפון. language לא משפיע על המספר — רק על תוכן ההודעה.
async function sendMessage(phone, message, language = "he") {
  if (!isReady) {
    throw new Error("WhatsApp לא מחובר. סרוק את ה-QR Code קודם.");
  }

  const formattedPhone = toWhatsAppNumber(phone);
  if (!formattedPhone) {
    throw new Error("מספר טלפון לא תקין");
  }

  const chatId = formattedPhone + "@c.us";
  const response = await client.sendMessage(chatId, message);
  return response;
}

// שליחה "אנושית" עם סימולציית הקלדה ובדיקת קיום מספר
async function sendMessageHumanLike(phone, message, language = "he") {
  if (!isReady) throw new Error("WhatsApp לא מחובר");

  const formattedPhone = toWhatsAppNumber(phone);
  if (!formattedPhone) {
    const err = new Error("מספר טלפון לא תקין");
    err.code = "INVALID_FORMAT";
    throw err;
  }

  const chatId = formattedPhone + "@c.us";

  // 1. בדיקה שהמספר רשום ב-WhatsApp (מוריד דרמטית את אחוז ה-failures)
  let registered = true;
  try {
    registered = await withTimeout(client.isRegisteredUser(chatId), 15000, "isRegisteredUser");
  } catch {
    // אם הבדיקה נכשלה או נתקעה — לא חוסמים, ננסה לשלוח
    registered = true;
  }
  if (!registered) {
    const err = new Error("המספר אינו רשום ב-WhatsApp");
    err.code = "NOT_REGISTERED";
    throw err;
  }

  // 2. סימולציית הקלדה (לא חוסמת — אם נתקע ממשיכים)
  try {
    const chat = await withTimeout(client.getChatById(chatId), 10000, "getChatById");
    await withTimeout(chat.sendStateTyping(), 5000, "sendStateTyping").catch(() => {});
    await new Promise((r) => setTimeout(r, randomBetween(WA_CONFIG.typingMinMs, WA_CONFIG.typingMaxMs)));
    try { await withTimeout(chat.clearState(), 5000, "clearState"); } catch {}
  } catch {
    // אם simulation נכשלה — נמשיך לשליחה רגילה
  }

  // 3. השליחה עצמה (עם timeout למה מדה)
  return await withTimeout(client.sendMessage(chatId, message), 30000, "sendMessage");
}

// שליחת הודעה לרשימת מוזמנים עם הודעה מותאמת אישית
// ניתן להשתמש ב-{name} ו-{link} בתוך ההודעה
// אם messageTemplate הוא אובייקט ממופה לשפה: { he, en, it } — תיבחר לפי שפת המוזמן
async function sendBulkMessages(guests, messageTemplate, invitationUrl, options = {}) {
  const Guest = require("../models/guestModel");
  const crypto = require("crypto");
  const results = [];

  // בדיקת שעות פעילות
  if (!isWithinActiveHours()) {
    throw new Error(
      `שליחה מרובה אסורה מחוץ לשעות הפעילות (${formatActiveHours()}). ` +
      `הגדר WA_ENFORCE_HOURS=false אם ברצונך לבטל.`
    );
  }

  // הסרת מוזמנים כפולים לפי טלפון מנורמל (מונע שליחה כפולה)
  const seen = new Set();
  let workingList = guests.filter((g) => {
    const key = toWhatsAppNumber(g.phone);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // ערבוב סדר — מקטין דפוסים זיהויים
  if (WA_CONFIG.shuffleOrder) {
    workingList = shuffleArray(workingList);
  }

  // בדיקת תקרה יומית
  const sentToday = getDailyCount();
  const remainingQuota = Math.max(0, WA_CONFIG.dailyCap - sentToday);
  if (remainingQuota === 0) {
    throw new Error(`הגעת לתקרה היומית של ${WA_CONFIG.dailyCap} הודעות. נסה שוב מחר.`);
  }

  let processed = 0;
  let quotaExceeded = false;
  const shouldCancel = typeof options.shouldCancel === "function" ? options.shouldCancel : () => false;
  const onResult = typeof options.onResult === "function" ? options.onResult : null;
  const pushResult = (r) => {
    results.push(r);
    if (onResult) { try { onResult(r); } catch {} }
  };

  for (let i = 0; i < workingList.length; i++) {
    if (shouldCancel()) break;
    const guest = workingList[i];

    // עצירה אם נגמרה המכסה היומית
    if (processed >= remainingQuota) {
      quotaExceeded = true;
      pushResult({
        phone: guest.phone,
        name: guest.fullName,
        status: "skipped",
        error: "הגעת לתקרה היומית",
      });
      continue;
    }

    try {
      // אם אין למוזמן טוקן — מייצרים ושומרים
      if (!guest.rsvpToken) {
        guest.rsvpToken = crypto.randomBytes(16).toString("hex");
        await guest.save();
      }
      const lang = guest.language || "he";
      const baseTemplate = (messageTemplate && typeof messageTemplate === "object" && !Array.isArray(messageTemplate))
        ? (messageTemplate[lang] || messageTemplate.he || messageTemplate.en || messageTemplate.it || "")
        : messageTemplate;
      let personalMessage = (baseTemplate || "").replace(/{name}/g, guest.fullName);
      if (invitationUrl) {
        const link = `${invitationUrl}?token=${encodeURIComponent(guest.rsvpToken || "")}&lang=${lang}`;
        personalMessage = personalMessage.replace(/{link}/g, link);
      }

      await sendMessageHumanLike(guest.phone, personalMessage, lang);
      await Guest.updateOne({ _id: guest._id }, { $inc: { whatsappSentCount: 1 } });
      incrementDailyCount();
      processed++;
      pushResult({ phone: guest.phone, name: guest.fullName, status: "sent" });

      // התקדמות לקובץ log/callback
      if (typeof options.onProgress === "function") {
        try { options.onProgress({ index: i + 1, total: workingList.length, sent: processed }); } catch {}
      }
    } catch (err) {
      const status = err.code === "NOT_REGISTERED" ? "invalid_number"
                   : err.code === "INVALID_FORMAT" ? "invalid_number"
                   : "failed";
      pushResult({
        phone: guest.phone,
        name: guest.fullName,
        status,
        error: err.message,
      });
      if (typeof options.onProgress === "function") {
        try { options.onProgress({ index: i + 1, total: workingList.length, sent: processed }); } catch {}
      }
    }

    // 4. השהייה אקראית בין הודעות (מחקה משתמש אנושי)
    if (i < workingList.length - 1 && !quotaExceeded) {
      const delay = randomBetween(WA_CONFIG.minDelayMs, WA_CONFIG.maxDelayMs);
      const cancelled = await interruptibleDelay(delay, shouldCancel);
      if (cancelled) break;

      // 5. הפסקה ארוכה בין אצוות (אחרי כל N הודעות)
      if (processed > 0 && processed % WA_CONFIG.batchSize === 0) {
        const pauseSeconds = Math.round(WA_CONFIG.batchPauseMs / 1000);
        console.log(`⏸  אצווה הושלמה (${processed} הודעות). הפסקה של ${pauseSeconds}s לפני האצווה הבאה...`);
        const cancelled2 = await interruptibleDelay(WA_CONFIG.batchPauseMs, shouldCancel);
        if (cancelled2) break;
      }
    }
  }

  return results;
}

function getBulkConfig() {
  return {
    ...WA_CONFIG,
    sentToday: getDailyCount(),
    remainingDailyQuota: Math.max(0, WA_CONFIG.dailyCap - getDailyCount()),
    withinActiveHours: isWithinActiveHours(),
  };
}

// ===== Jobs system =====
// שמירת ג'ובים בזיכרון. מאפשר להפעיל שליחה ברקע ולהסקור התקדמות.
const jobs = new Map(); // jobId -> job
const JOB_TTL_MS = 24 * 60 * 60 * 1000; // 24 שעות

function newJobId() {
  return `wa_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function pruneJobs() {
  const now = Date.now();
  for (const [id, j] of jobs) {
    if (j.finishedAt && now - j.finishedAt > JOB_TTL_MS) jobs.delete(id);
  }
}

// יצירת ג'וב שליחה ברקע. מחזיר jobId מיד.
function startBulkJob(guests, messageTemplate, invitationUrl, meta = {}) {
  pruneJobs();
  const jobId = newJobId();
  const job = {
    id: jobId,
    status: "running", // running | completed | failed | cancelled
    total: guests.length,
    sent: 0,
    failed: 0,
    invalid: 0,
    skipped: 0,
    currentName: null,
    currentPhone: null,
    startedAt: Date.now(),
    finishedAt: null,
    cancelRequested: false,
    error: null,
    target: meta.target || "כולם",
    user: meta.user || "מנהל",
    results: [],
  };
  jobs.set(jobId, job);

  // ריצה אסינכרונית
  (async () => {
    try {
      const results = await sendBulkMessages(guests, messageTemplate, invitationUrl, {
        onProgress: ({ index, total, sent }) => {
          const cur = guests[index - 1];
          if (cur) {
            job.currentName = cur.fullName;
            job.currentPhone = cur.phone;
          }
        },
        shouldCancel: () => job.cancelRequested,
        onResult: (r) => {
          job.results.push(r);
          if (r.status === "sent") job.sent++;
          else if (r.status === "failed") job.failed++;
          else if (r.status === "invalid_number") job.invalid++;
          else if (r.status === "skipped") job.skipped++;
        },
      });
      // אם sendBulkMessages החזיר results רגיל (לא דרך onResult), נסכם פעם אחת
      if (job.results.length === 0 && Array.isArray(results)) {
        job.results = results;
        job.sent = results.filter((r) => r.status === "sent").length;
        job.failed = results.filter((r) => r.status === "failed").length;
        job.invalid = results.filter((r) => r.status === "invalid_number").length;
        job.skipped = results.filter((r) => r.status === "skipped").length;
      }
      job.status = job.cancelRequested ? "cancelled" : "completed";
    } catch (err) {
      job.status = "failed";
      job.error = err.message;
      console.error("[WA job failed]", err);
    } finally {
      job.finishedAt = Date.now();
      job.currentName = null;
      job.currentPhone = null;
    }
  })();

  return jobId;
}

function getJob(jobId) {
  return jobs.get(jobId) || null;
}

function listJobs() {
  pruneJobs();
  return Array.from(jobs.values()).sort((a, b) => b.startedAt - a.startedAt);
}

function cancelJob(jobId) {
  const job = jobs.get(jobId);
  if (!job) return false;
  if (job.status === "running") {
    job.cancelRequested = true;
    return true;
  }
  return false;
}

// מחיקת כל הג'ובים שהסתיימו (לא running). מחזיר כמה נמחקו.
function clearJobs(scope = "finished") {
  let removed = 0;
  for (const [id, j] of jobs) {
    if (scope === "all" || j.status !== "running") {
      jobs.delete(id);
      removed++;
    }
  }
  return removed;
}

function deleteJob(jobId) {
  const j = jobs.get(jobId);
  if (!j) return false;
  if (j.status === "running") return false; // לא מוחקים רץ
  jobs.delete(jobId);
  return true;
}


function getStatus() {
  return { isReady, isAuthenticated, hasQR: !!lastQR };
}

function getQR() {
  return lastQR;
}

async function logout() {
  if (!client) {
    throw new Error("WhatsApp לא אותחל");
  }
  await client.logout();
  await client.destroy();
  isReady = false;
  isAuthenticated = false;
  lastQR = null;
  client = null;
  console.log("🚪 WhatsApp התנתק בהצלחה");
  // אתחול מחדש כדי לקבל QR חדש
  setTimeout(() => {
    console.log("🔄 מאתחל WhatsApp מחדש...");
    initWhatsApp();
  }, 3000);
}

// אתחול מחדש של הקליינט בלי למחוק את הסשן (לכפיית QR חדש כשהקליינט תקוע)
// אם wipeSession=true — גם מוחק את תיקיית האימות (יציאה מלאה).
async function restart({ wipeSession = false } = {}) {
  console.log(`🔄 בקשה לאתחל את WhatsApp מחדש (wipeSession=${wipeSession})...`);
  // משמידים את הקליינט הנוכחי, גם אם תקוע — בלי לזרוק שגיאה
  if (client) {
    try {
      await Promise.race([
        client.destroy(),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    } catch (err) {
      console.warn("⚠️ destroy נכשל — ממשיך בכל זאת:", err.message);
    }
  }
  client = null;
  isReady = false;
  isAuthenticated = false;
  lastQR = null;

  if (wipeSession) {
    const sessionPath = process.env.WA_SESSION_PATH || ".wwebjs_auth";
    try {
      const abs = path.resolve(sessionPath);
      if (fs.existsSync(abs)) {
        fs.rmSync(abs, { recursive: true, force: true });
        console.log(`🗑️ נמחקה תיקיית הסשן: ${abs}`);
      }
    } catch (err) {
      console.warn("⚠️ לא הצלחתי למחוק את תיקיית הסשן:", err.message);
    }
  }

  // המתנה קצרה כדי לתת ל-Puppeteer לסגור את הדפדפן לפני אתחול חדש
  await new Promise((resolve) => setTimeout(resolve, 1500));
  initWhatsApp();
  return { ok: true, wipedSession: !!wipeSession };
}

module.exports = { initWhatsApp, sendMessage, sendBulkMessages, getStatus, getQR, logout, restart, getBulkConfig, startBulkJob, getJob, listJobs, cancelJob, clearJobs, deleteJob };
