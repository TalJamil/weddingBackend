const { Client, LocalAuth } = require("whatsapp-web.js");
const qrcode = require("qrcode-terminal");
const fs = require("fs");
const path = require("path");
const { toWhatsAppNumber } = require("../utils/phone");

let client = null;
let isReady = false;
let isAuthenticated = false;
let lastQR = null;
// state: "init" | "qr" | "scanning" | "syncing" | "ready" | "disconnected" | "error"
let connectionState = "init";
let lastStateAt = Date.now();
let reconnectAttempts = 0;
let reconnectTimer = null;
let isInitializing = false;
let userLogoutInProgress = false;

function setState(state) {
  connectionState = state;
  lastStateAt = Date.now();
  console.log(`[WA state] → ${state}`);
}

function scheduleReconnect(delayMs) {
  if (reconnectTimer) return;
  const delay = Math.min(60000, delayMs || (5000 * Math.pow(2, reconnectAttempts)));
  reconnectAttempts++;
  console.log(`[WA] ניסיון התחברות מחדש בעוד ${Math.round(delay / 1000)}s (ניסיון #${reconnectAttempts})`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    initWhatsApp();
  }, delay);
}

function initWhatsApp() {
  // מניעת אתחול כפול
  if (isInitializing) {
    console.log("[WA] אתחול כבר בתהליך — מדלג");
    return;
  }
  isInitializing = true;

  // אם יש לקוח קיים — ננסה לסגור אותו לפני יצירה חדשה
  if (client) {
    try { client.removeAllListeners(); } catch {}
    try { client.destroy().catch(() => {}); } catch {}
    client = null;
  }

  try {
    setState("init");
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
        // 🔑 הקריטי: protocolTimeout — ברירת מחדל ב-Puppeteer היא 180s.
        // ב-Docker/VM חלשים הטעינה הראשונה של WhatsApp Web (Runtime.callFunctionOn)
        // חורגת → "Target closed" ולולאת reconnect אינסופית. 5 דק' = מספיק זמן.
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
          // ⚠️ אין להוסיף --js-flags=--max-old-space-size=XXX או --renderer-process-limit=1 —
          // זה חונק את V8 וגורם לסנכרון WhatsApp לקחת דקות ארוכות אחרי סריקת ה-QR.
          // WhatsApp Web צריך 300-500MB ל-cold-start.
        ],
      },
    });

    client.on("qr", (qr) => {
      // אם כבר אומתנו — מתעלמים מ-QRs נוספים (קורה לפעמים בזמן סנכרון)
      if (isAuthenticated || connectionState === "syncing" || connectionState === "ready") {
        console.log("[WA] התקבל QR אבל כבר אומתנו — מתעלם");
        return;
      }
      lastQR = qr;
      setState("qr");
      console.log("📱 סרוק את ה-QR Code הבא עם WhatsApp:");
      qrcode.generate(qr, { small: true });
    });

    // נורה ברגע שהסריקה זוהתה והמכשיר מתחיל לסנכרן — מאפס QR מיד
    client.on("loading_screen", (percent, message) => {
      lastQR = null;
      isAuthenticated = true;
      setState("syncing");
      console.log(`⏳ מסנכרן WhatsApp... ${percent}% ${message || ""}`);
    });

    client.on("authenticated", () => {
      isAuthenticated = true;
      lastQR = null;
      setState("scanning"); // אומת — ממתין לסנכרון/ready
      reconnectAttempts = 0;
      console.log("🔐 WhatsApp אומת בהצלחה — ממתין לסנכרון...");
    });

    client.on("ready", () => {
      isReady = true;
      isAuthenticated = true;
      lastQR = null;
      setState("ready");
      reconnectAttempts = 0;
      console.log("✅ WhatsApp מחובר ומוכן!");
    });

    client.on("auth_failure", (msg) => {
      isReady = false;
      isAuthenticated = false;
      lastQR = null;
      setState("error");
      console.error("❌ שגיאת אימות WhatsApp:", msg);
      // ננסה להתחבר מחדש
      scheduleReconnect();
    });

    client.on("disconnected", (reason) => {
      isReady = false;
      isAuthenticated = false;
      lastQR = null;
      setState("disconnected");
      console.log("🔌 WhatsApp התנתק:", reason);
      // אם זה logout מכוון של המשתמש — אין reconnect (logout() ידאג לאתחל מחדש)
      const isUserLogout = userLogoutInProgress || reason === "LOGOUT" || reason === "NAVIGATION";
      if (!isUserLogout) {
        scheduleReconnect();
      }
    });

    client.on("change_state", (state) => {
      // אירוע פנימי של whatsapp-web.js — שימושי ל-debug
      console.log(`[WA internal state] ${state}`);
    });

    client.initialize()
      .then(() => { isInitializing = false; })
      .catch(async (err) => {
        isInitializing = false;
        setState("error");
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
        } catch {}
        client = null;
        isReady = false;
        isAuthenticated = false;
        lastQR = null;
        scheduleReconnect();
      });
  } catch (err) {
    isInitializing = false;
    setState("error");
    console.error("⚠️ WhatsApp setup failed:", err.message);
    console.log("⚠️ השרת ממשיך לעבוד בלי WhatsApp");
    scheduleReconnect();
  }
}

// ===== Anti-ban configuration =====
// כל הערכים ניתנים להגדרה דרך משתני סביבה
// מנגנון מעודכן (אחרי חסימה): הודעה אחת כל 30–60 שניות, אחרי כל 5–10 אנשים — הפסקה של 5–10 דקות
const WA_CONFIG = {
  minDelayMs: parseInt(process.env.WA_MIN_DELAY || "30000", 10),   // השהייה מינימלית בין הודעות (30 שנ')
  maxDelayMs: parseInt(process.env.WA_MAX_DELAY || "60000", 10),   // השהייה מקסימלית בין הודעות (60 שנ')
  batchSizeMin: parseInt(process.env.WA_BATCH_MIN || "5", 10),     // מינימום הודעות לאצווה
  batchSizeMax: parseInt(process.env.WA_BATCH_MAX || "10", 10),    // מקסימום הודעות לאצווה
  batchPauseMinMs: parseInt(process.env.WA_BATCH_PAUSE_MIN || "300000", 10), // הפסקה מינימלית (5 דק')
  batchPauseMaxMs: parseInt(process.env.WA_BATCH_PAUSE_MAX || "600000", 10), // הפסקה מקסימלית (10 דק')
  typingMinMs: parseInt(process.env.WA_TYPING_MIN || "2000", 10),  // משך הקלדה מינימלי
  typingMaxMs: parseInt(process.env.WA_TYPING_MAX || "5000", 10),  // משך הקלדה מקסימלי
  dailyCap: parseInt(process.env.WA_DAILY_CAP || "300", 10),       // תקרה יומית
  activeHourStart: parseInt(process.env.WA_HOUR_START || "9", 10),       // 09:00
  activeHourEnd: parseInt(process.env.WA_HOUR_END || "22", 10),          // שעה מלאה לסיום השליחה
  activeMinuteStart: parseInt(process.env.WA_MINUTE_START || "0", 10),   // 0 לעגול
  activeMinuteEnd: parseInt(process.env.WA_MINUTE_END || "30", 10),      // 22:30
  enforceActiveHours: process.env.WA_ENFORCE_HOURS !== "false",
  // אזור זמן לחישוב שעות פעילות (חשוב: בשרתי ענן/Docker ברירת המחדל היא UTC)
  timezone: process.env.WA_TIMEZONE || "Asia/Jerusalem",
  shuffleOrder: process.env.WA_SHUFFLE !== "false",                 // ברירת מחדל: כן
};

// מונה יומי בזיכרון — מתאפס אוטומטית בכל יום (לפי אזור הזמן המוגדר)
const dailyCounter = { date: null, count: 0 };
function getTodayKey() {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: WA_CONFIG.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date()); // YYYY-MM-DD
  } catch {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }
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

// התפלגות דמויה-גאוסיאנית (אמצע משתי מדגמים אחידים) — מחקה גים טבעי יותר מ-uniform
function humanRandomBetween(min, max) {
  const r = (Math.random() + Math.random()) / 2; // התפלגות משולשת מרכזה
  return Math.floor(r * (max - min + 1)) + min;
}

// משך הקלדה "אנושי" לפי אורך ההודעה — ~120-220ms לתו + רעש אקראי
function humanTypingDuration(messageLength) {
  const perChar = randomBetween(80, 180);              // מ"ס לתו (הקלדה במובייל)
  const baseTime = randomBetween(800, 1500);            // זמן קבוע לפני התחלה
  const calculated = baseTime + (messageLength * perChar);
  // מגבילים — מינימם לפי typingMin, מקסימם לפי typingMax (*2 להודעה ארוכה)
  const min = WA_CONFIG.typingMinMs;
  const max = WA_CONFIG.typingMaxMs * 2;
  return Math.min(max, Math.max(min, calculated));
}

// מחזיר את השעה והדקה הנוכחיות באזור הזמן המוגדר (Asia/Jerusalem כברירת מחדל)
// לא תלוי באזור הזמן של השרת — חשוב כי בDocker/ענן בדרך כלל UTC
function getLocalTimeInTimezone() {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: WA_CONFIG.timezone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date());
    const hour = parseInt(parts.find((p) => p.type === "hour")?.value || "0", 10);
    const minute = parseInt(parts.find((p) => p.type === "minute")?.value || "0", 10);
    return { hour, minute };
  } catch {
    // נפילה חזרה לשעון השרת
    const now = new Date();
    return { hour: now.getHours(), minute: now.getMinutes() };
  }
}

function isWithinActiveHours() {
  if (!WA_CONFIG.enforceActiveHours) return true;
  const { hour, minute } = getLocalTimeInTimezone();
  const minutes = hour * 60 + minute;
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

  // 2. סימולציית התנהגות אנושית (לא חוסמת — אם נתקע ממשיכים)
  try {
    const chat = await withTimeout(client.getChatById(chatId), 10000, "getChatById");

    // 2a. "קורא הודעות קודמות" — השהיה קצרה לפני התחלת הקלדה (מדמה "קריאה")
    await new Promise((r) => setTimeout(r, randomBetween(600, 2200)));

    // 2b. לפעמים (~10%) — "מהוסס" לפני שמתחילים להקליד (חושב מה לכתוב)
    if (Math.random() < 0.1) {
      await new Promise((r) => setTimeout(r, randomBetween(2500, 6000)));
    }

    await withTimeout(chat.sendStateTyping(), 5000, "sendStateTyping").catch(() => {});

    // 2c. משך הקלדה מבוסס על אורך ההודעה
    const typingMs = humanTypingDuration((message || "").length);
    await new Promise((r) => setTimeout(r, typingMs));

    // 2d. לפעמים (~8%) — "עצירה באמצע ההקלדה" (אדם גם חושב או מתחרט)
    if (Math.random() < 0.08) {
      try { await withTimeout(chat.clearState(), 3000, "clearState"); } catch {}
      await new Promise((r) => setTimeout(r, randomBetween(2000, 5000)));
      await withTimeout(chat.sendStateTyping(), 5000, "sendStateTyping").catch(() => {});
      await new Promise((r) => setTimeout(r, randomBetween(800, 2000)));
    }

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

  // הגבלת כמות לפי בקשה (limit) — מאפשר לשלוח רק ל-N מוזמנים
  if (typeof options.limit === "number" && options.limit > 0 && options.limit < workingList.length) {
    workingList = workingList.slice(0, options.limit);
  }

  // בדיקת תקרה יומית
  const sentToday = getDailyCount();
  const remainingQuota = Math.max(0, WA_CONFIG.dailyCap - sentToday);
  if (remainingQuota === 0) {
    throw new Error(`הגעת לתקרה היומית של ${WA_CONFIG.dailyCap} הודעות. נסה שוב מחר.`);
  }

  let processed = 0;
  let quotaExceeded = false;
  // יעד אצווה אקראי — מתעדכן אחרי כל הפסקה
  let nextBatchTarget = randomBetween(WA_CONFIG.batchSizeMin, WA_CONFIG.batchSizeMax);
  let processedInBatch = 0;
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
      processedInBatch++;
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

    // 4. השהייה אקראית בין הודעות (מחקה משתמש אנושי) — 30–60 שנ' התפלגות משולשת
    if (i < workingList.length - 1 && !quotaExceeded) {
      let delay = humanRandomBetween(WA_CONFIG.minDelayMs, WA_CONFIG.maxDelayMs);

      // 4a. לפעמים (~3%) — "התפרעתי / טלפון" — השהיה ארוכה במיוחד (1–3 דק')
      if (Math.random() < 0.03) {
        delay = randomBetween(60000, 180000);
        console.log(`⏰  התפרעות אנושית מדומה — המתנה ביניים של ${Math.round(delay/1000)}s`);
      }
      // 4b. לפעמים (~15%) — לחיצה מהירה — מינימום של הטווח
      else if (Math.random() < 0.15) {
        delay = randomBetween(WA_CONFIG.minDelayMs, Math.round((WA_CONFIG.minDelayMs + WA_CONFIG.maxDelayMs) / 2));
      }

      const cancelled = await interruptibleDelay(delay, shouldCancel);
      if (cancelled) break;

      // 5. הפסקה ארוכה אחרי אצווה אקראית (5–10 הודעות) — 5–10 דקות
      if (processedInBatch >= nextBatchTarget) {
        const pauseMs = randomBetween(WA_CONFIG.batchPauseMinMs, WA_CONFIG.batchPauseMaxMs);
        const pauseSeconds = Math.round(pauseMs / 1000);
        console.log(`⏸  אצווה של ${processedInBatch} הודעות הושלמה (סה"כ נשלחו ${processed}). הפסקה של ${pauseSeconds}s (${Math.round(pauseSeconds/60)} דק') לפני האצווה הבאה...`);
        const cancelled2 = await interruptibleDelay(pauseMs, shouldCancel);
        if (cancelled2) break;
        // איפוס מונה האצווה ובחירת יעד חדש
        processedInBatch = 0;
        nextBatchTarget = randomBetween(WA_CONFIG.batchSizeMin, WA_CONFIG.batchSizeMax);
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
  const limit = (typeof meta.limit === "number" && meta.limit > 0) ? meta.limit : null;
  const effectiveTotal = limit ? Math.min(limit, guests.length) : guests.length;
  const job = {
    id: jobId,
    status: "running", // running | completed | failed | cancelled
    total: effectiveTotal,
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
        limit,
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
  return {
    isReady,
    isAuthenticated,
    hasQR: !!lastQR,
    state: connectionState,        // init | qr | scanning | syncing | ready | disconnected | error
    stateChangedAt: lastStateAt,
    reconnectAttempts,
  };
}

function getQR() {
  // מחזירים QR רק אם באמת במצב qr — מונע הצגת QR מיושן בזמן סנכרון/חיבור
  if (connectionState !== "qr") return null;
  return lastQR;
}

async function logout() {
  if (!client) {
    throw new Error("WhatsApp לא אותחל");
  }
  userLogoutInProgress = true;
  // ביטול ניסיונות התחברות מחדש (אם יש)
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  reconnectAttempts = 0;
  try {
    await client.logout();
  } catch (err) {
    console.warn("[WA] logout warning:", err?.message);
  }
  try { await client.destroy(); } catch {}
  isReady = false;
  isAuthenticated = false;
  lastQR = null;
  client = null;
  setState("disconnected");
  console.log("🚪 WhatsApp התנתק בהצלחה");
  // אתחול מחדש כדי לקבל QR חדש
  setTimeout(() => {
    userLogoutInProgress = false;
    console.log("🔄 מאתחל WhatsApp מחדש...");
    initWhatsApp();
  }, 3000);
}

// אתחול מחדש של הקליינט בלי למחוק את הסשן (לכפיית QR חדש כשהקליינט תקוע)
// אם wipeSession=true — גם מוחק את תיקיית האימות (יציאה מלאה).
async function restart({ wipeSession = false } = {}) {
  console.log(`🔄 בקשה לאתחל את WhatsApp מחדש (wipeSession=${wipeSession})...`);
  // ביטול ניסיונות התחברות מחדש קיימים
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  reconnectAttempts = 0;
  isInitializing = false;

  // משמידים את הקליינט הנוכחי, גם אם תקוע — בלי לזרוק שגיאה
  if (client) {
    try { client.removeAllListeners(); } catch {}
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
  setState("init");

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
