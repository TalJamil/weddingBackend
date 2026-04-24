const express = require("express");
const router = express.Router();
const { sendMessage, sendBulkMessages, getStatus, getQR, logout } = require("../services/whatsappService");
const Guest = require("../models/guestModel");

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

// שליחת הודעה למספר בודד (עם תמיכה ב-{name} ו-{link})
router.post("/send", async (req, res) => {
  try {
    const { phone, message, invitationUrl } = req.body;
    if (!phone || !message) {
      return res.status(400).json({ error: "חובה לשלוח phone ו-message" });
    }
    const guest = await Guest.findOne({ phone });
    let personalMessage = message;
    if (guest) {
      personalMessage = personalMessage.replace(/{name}/g, guest.fullName);
    }
    if (invitationUrl) {
      const lang = guest ? (guest.language || 'he') : 'he';
      const link = `${invitationUrl}?phone=${encodeURIComponent(phone)}&lang=${lang}`;
      personalMessage = personalMessage.replace(/{link}/g, link);
    }
    await sendMessage(phone, personalMessage);
    // עדכון מונה שליחות למוזמן לפי מספר טלפון
    if (guest) {
      guest.whatsappSentCount = (guest.whatsappSentCount || 0) + 1;
      await guest.save();
    }
    res.json({ success: true, message: "ההודעה נשלחה בהצלחה" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// שליחת הודעה לכל המוזמנים או למוזמנים נבחרים
// ניתן לשלוח invitationUrl ולהשתמש ב-{name} ו-{link} בתוך ה-message
// ניתן לשלוח guestIds (מערך) כדי לשלוח רק למוזמנים ספציפיים
router.post("/send-all", async (req, res) => {
  try {
    const { message, invitationUrl, guestIds } = req.body;
    if (!message) {
      return res.status(400).json({ error: "חובה לשלוח message" });
    }
    let guests;
    // אם נשלח השדה guestIds (גם אם כמערך ריק) — לא לחזור ל-"שליחה לכולם" כדי למנוע שליחה לא רצויה
    if (Object.prototype.hasOwnProperty.call(req.body, "guestIds")) {
      if (!Array.isArray(guestIds)) {
        return res.status(400).json({ error: "guestIds חייב להיות מערך" });
      }
      if (guestIds.length === 0) {
        return res.status(400).json({ error: "לא נבחרו מוזמנים לשליחה" });
      }
      guests = await Guest.find({ _id: { $in: guestIds } });
    } else {
      guests = await Guest.find();
    }
    if (guests.length === 0) {
      return res.status(404).json({ error: "אין מוזמנים ברשימה" });
    }
    const results = await sendBulkMessages(guests, message, invitationUrl);
    res.json({ success: true, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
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

module.exports = router;
