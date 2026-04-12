const { Client, LocalAuth } = require("whatsapp-web.js");
const qrcode = require("qrcode-terminal");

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

// שליחת הודעה למספר טלפון
async function sendMessage(phone, message) {
  if (!isReady) {
    throw new Error("WhatsApp לא מחובר. סרוק את ה-QR Code קודם.");
  }

  // המרת מספר לפורמט בינלאומי
  let formattedPhone = phone.replace(/[-\s()+]/g, ""); // הסרת מקפים, רווחים, סוגריים ו-+
  if (formattedPhone.startsWith("0")) {
    formattedPhone = "972" + formattedPhone.slice(1);
  }

  const chatId = formattedPhone + "@c.us";
  const response = await client.sendMessage(chatId, message);
  return response;
}

// שליחת הודעה לרשימת מוזמנים עם הודעה מותאמת אישית
// ניתן להשתמש ב-{name} ו-{link} בתוך ההודעה
async function sendBulkMessages(guests, messageTemplate, invitationUrl) {
  const results = [];
  for (const guest of guests) {
    try {
      let personalMessage = messageTemplate.replace(/{name}/g, guest.fullName);
      if (invitationUrl) {
        const lang = guest.language || 'he';
        const link = `${invitationUrl}?phone=${encodeURIComponent(guest.phone)}&lang=${lang}`;
        personalMessage = personalMessage.replace(/{link}/g, link);
      }
      await sendMessage(guest.phone, personalMessage);
      guest.whatsappSentCount = (guest.whatsappSentCount || 0) + 1;
      await guest.save();
      results.push({ phone: guest.phone, name: guest.fullName, status: "sent", whatsappSentCount: guest.whatsappSentCount });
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
