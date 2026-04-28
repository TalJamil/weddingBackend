// נירמול מספרי טלפון לפי שפה/מדינה
// מחזיר מחרוזת ספרות בלבד בפורמט בינלאומי (ללא + ובלי מקפים/רווחים)
// he -> 972XXXXXXXXX  | it -> 39XXXXXXXXXX  | en/אחר -> כפי שהוקלד אם יש קידומת מדינה
//
// קידומות מדינה ידועות — אם המספר כבר מתחיל באחת מהן, מתעלמים משדה השפה
// (משתמש שבחר ידנית "+972" לא ייענש בגלל שפה=it וכד')
const KNOWN_COUNTRY_CODES = ["972", "39", "44", "1", "33", "49", "34", "351", "31", "32", "41", "43"];

function startsWithKnownCC(digits) {
  return KNOWN_COUNTRY_CODES.some((cc) => digits.startsWith(cc));
}

function normalizePhone(phone, language = "he") {
  if (!phone) return "";
  // הסרת כל תו שאינו ספרה או + (כולל מקפים, רווחים, סוגריים)
  let digits = phone.toString().replace(/[^\d+]/g, "");

  // אם יש + בהתחלה - מסמן בינלאומי, מסירים את ה-+
  if (digits.startsWith("+")) {
    return digits.slice(1);
  }

  // אם מתחיל ב-00 (פורמט בינלאומי אירופאי) - מסירים את ה-00
  if (digits.startsWith("00")) {
    return digits.slice(2);
  }

  // אם המספר כבר נראה בינלאומי (מתחיל בקידומת מדינה ידועה) — להחזיר כפי שהוא
  // וכך לא לטפס "39" לפני "972..." רק כי השפה מוגדרת it
  if (startsWithKnownCC(digits) && digits.length >= 10) {
    return digits;
  }

  // לפי שפה
  if (language === "he") {
    // ישראלי: הסרת 0 מוביל והוספת 972
    if (digits.startsWith("0")) return "972" + digits.slice(1);
    // 9 ספרות (ללא 0) — נניח ישראלי
    if (digits.length === 9) return "972" + digits;
    return digits;
  }

  if (language === "it") {
    // איטלקי: ניידים מתחילים ב-3, אין 0 מוביל בנייד.
    // אם משתמש הקליד 0 לפני (לא נכון באיטליה לניידים) - נסיר
    if (digits.startsWith("0")) digits = digits.slice(1);
    return "39" + digits;
  }

  // ברירת מחדל - השאר כפי שהוא (אחרי הסרת תווים מיוחדים)
  return digits;
}

module.exports = { normalizePhone };
