// === פונקציות לטיפול במספרי טלפון ===
//
// הגישה: המשתמש מקליד את המספר עם הקידומת שהוא רוצה.
// אנחנו רק מנקים תווים מיוחדים (מקפים, רווחים, סוגריים) — לא מוסיפים שום דבר.
//
// בעת שליחה ל-WhatsApp ממירים לפורמט בינלאומי דיגיטלי בלבד.

// ניקוי שטחי: מסיר תווים שאינם ספרות או '+' (מקפים, רווחים, סוגריים).
// מחזיר את המחרוזת כמעט כפי שהמשתמש הקליד אותה.
function cleanPhone(phone) {
  if (!phone) return "";
  return phone.toString().replace(/[^\d+]/g, "");
}

// המרה לפורמט WhatsApp (ספרות בלבד, בינלאומי, ללא +)
//   +972548370092  ->  972548370092
//   0548370092     ->  972548370092   (מספר מקומי ישראלי - מתחיל ב-0)
//   00972548370092 ->  972548370092   (פורמט בינלאומי אירופאי)
//   3921754018     ->  3921754018     (כבר בינלאומי, נשמר כמו שהוא)
function toWhatsAppNumber(phone) {
  let digits = cleanPhone(phone);
  if (!digits) return "";

  if (digits.startsWith("+")) return digits.slice(1);
  if (digits.startsWith("00")) return digits.slice(2);
  // מספר מקומי ישראלי שמתחיל ב-0 — נמיר ל-+972
  if (digits.startsWith("0")) return "972" + digits.slice(1);

  // אחרת מניחים שכבר בפורמט בינלאומי (972..., 39..., 44..., וכו')
  return digits;
}

// תאימות לאחור — מי שעדיין קורא ל-normalizePhone(phone, lang) יקבל ניקוי בלבד.
// השפה כבר לא משפיעה על המספר.
function normalizePhone(phone /*, _language */) {
  return cleanPhone(phone);
}

module.exports = { normalizePhone, cleanPhone, toWhatsAppNumber };
