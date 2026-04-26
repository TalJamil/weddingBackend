const { Client, LocalAuth } = require("whatsapp-web.js");
const qrcode = require("qrcode-terminal");
const { normalizePhone } = require("../utils/phone");

let client = null;
let isReady = false;
let lastQR = null;

function initWhatsApp() {
  try {
    client = new Client({
      authStrategy: new LocalAuth(),
      puppeteer: {
        headless: true,
        executablePath: process.env.CHROMIUM_PATH || undefined,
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
          "--renderer-process-limit=1",
          "--js-flags=--max-old-space-size=128",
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
      lastQR = null;
      console.log("✅ WhatsApp מחובר ומוכן!");
    });

    client.on("authenticated", () => {
      console.log("🔐 WhatsApp אומת בהצלחה");
    });

    client.on("auth_failure", (msg) => {
      isReady = false;
      console.error("❌ שגיאת אימות WhatsApp:", msg);
    });

    client.on("disconnected", (reason) => {
      isReady = false;
      console.log("🔌 WhatsApp התנתק:", reason);
    });

    client.initialize().catch((err) => {
      console.error("⚠️ WhatsApp initialization failed:", err.message);
      console.log("⚠️ השרת ממשיך לעבוד בלי WhatsApp");
    });
  } catch (err) {
    console.error("⚠️ WhatsApp setup failed:", err.message);
    console.log("⚠️ השרת ממשיך לעבוד בלי WhatsApp");
  }
}

// שליחת הודעה למספר טלפון. אם מועבר language המספר ינורמל בהתאם.
async function sendMessage(phone, message, language = "he") {
  if (!isReady) {
    throw new Error("WhatsApp לא מחובר. סרוק את ה-QR Code קודם.");
  }

  // המרת מספר לפורמט בינלאומי לפי השפה
  const formattedPhone = normalizePhone(phone, language);
  if (!formattedPhone) {
    throw new Error("מספר טלפון לא תקין");
  }

  const chatId = formattedPhone + "@c.us";
  const response = await client.sendMessage(chatId, message);
  return response;
}

// שליחת הודעה לרשימת מוזמנים עם הודעה מותאמת אישית
// ניתן להשתמש ב-{name} ו-{link} בתוך ההודעה
// אם messageTemplate הוא אובייקט ממופה לשפה: { he, en, it } — תיבחר לפי שפת המוזמן
async function sendBulkMessages(guests, messageTemplate, invitationUrl) {
  const Guest = require("../models/guestModel");
  const crypto = require("crypto");
  const results = [];
  for (const guest of guests) {
    try {
      // אם אין למוזמן טוקן (מוזמן ישן) — מייצרים ושומרים
      if (!guest.rsvpToken) {
        guest.rsvpToken = crypto.randomBytes(16).toString("hex");
        await guest.save();
      }
      const lang = guest.language || "he";
      // תמיכה בתבנית מרובת-שפות: { he, en, it }
      const baseTemplate = (messageTemplate && typeof messageTemplate === "object" && !Array.isArray(messageTemplate))
        ? (messageTemplate[lang] || messageTemplate.he || messageTemplate.en || messageTemplate.it || "")
        : messageTemplate;
      let personalMessage = (baseTemplate || "").replace(/{name}/g, guest.fullName);
      if (invitationUrl) {
        // שימוש ב-token במקום טלפון — למניעת גישה לרשומה של אחר
        const link = `${invitationUrl}?token=${encodeURIComponent(guest.rsvpToken || "")}&lang=${lang}`;
        personalMessage = personalMessage.replace(/{link}/g, link);
      }
      await sendMessage(guest.phone, personalMessage, lang);
      // עדכון אטומי של המונה (למניעת race conditions)
      await Guest.updateOne({ _id: guest._id }, { $inc: { whatsappSentCount: 1 } });
      results.push({ phone: guest.phone, name: guest.fullName, status: "sent" });
    } catch (err) {
      results.push({ phone: guest.phone, name: guest.fullName, status: "failed", error: err.message });
    }
    // השהייה של 2 שניות בין הודעות כדי לא להיחסם
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return results;
}

function getStatus() {
  return { isReady, hasQR: !!lastQR };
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
  lastQR = null;
  client = null;
  console.log("🚪 WhatsApp התנתק בהצלחה");
  // אתחול מחדש כדי לקבל QR חדש
  setTimeout(() => {
    console.log("🔄 מאתחל WhatsApp מחדש...");
    initWhatsApp();
  }, 3000);
}

module.exports = { initWhatsApp, sendMessage, sendBulkMessages, getStatus, getQR, logout };
