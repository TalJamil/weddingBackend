// נירמול מספרי טלפון לפי שפה/מדינה
// מחזיר מחרוזת ספרות בלבד בפורמט בינלאומי (ללא + ובלי מקפים/רווחים)
// he -> 972XXXXXXXXX  | it -> 39XXXXXXXXXX  | en/אחר -> כפי שהוקלד אם יש קידומת מדינה
function normalizePhone(phone, language = "he") {
  if (!phone) return "";
  // הסרת כל תו שאינו ספרה או +
  let digits = phone.toString().replace(/[^\d+]/g, "");

  // אם יש + בהתחלה - מסמן בינלאומי, מסירים את ה-+
  if (digits.startsWith("+")) {
    return digits.slice(1);
  }

  // אם מתחיל ב-00 (פורמט בינלאומי אירופאי) - מסירים את ה-00
  if (digits.startsWith("00")) {
    return digits.slice(2);
  }

  // לפי שפה
  if (language === "he") {
    // ישראלי: הסרת 0 מוביל והוספת 972
    if (digits.startsWith("972")) return digits;
    if (digits.startsWith("0")) return "972" + digits.slice(1);
    // 9 ספרות (ללא 0) — נניח ישראלי
    if (digits.length === 9) return "972" + digits;
    return digits;
  }

  if (language === "it") {
    // איטלקי: ניידים מתחילים ב-3, אין 0 מוביל בנייד. אם כבר עם 39 בהתחלה - השאר
    if (digits.startsWith("39")) return digits;
    // אם משתמש הקליד 0 לפני (לא נכון באיטליה לניידים) - נסיר
    if (digits.startsWith("0")) digits = digits.slice(1);
    return "39" + digits;
  }

  // ברירת מחדל - השאר כפי שהוא (אחרי הסרת תווים מיוחדים)
  return digits;
}

module.exports = { normalizePhone };
