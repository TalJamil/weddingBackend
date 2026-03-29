const indexR = require("./index"); // ראוטר לדף הראשי
const guestsR = require("./guestsR"); // ראוטר למוזמנים
const whatsappR = require("./whatsappR"); // ראוטר ל-WhatsApp
const tablesR = require("./tablesR"); // ראוטר לשולחנות
const siteConfigR = require("./siteConfigR"); // ראוטר להגדרות האתר
const authR = require("./authR"); // ראוטר לאימות משתמשים
const activityLogR = require("./activityLogR"); // ראוטר ליומן פעילות
const blessingsR = require("./blessingsR"); // ראוטר לברכות

// אתחול כל הראוטרים באפליקציה
exports.routesInit = (app) => {
  app.use("/", indexR); // דף ראשי
  app.use("/auth", authR); // נתיבים לאימות
  app.use("/guests", guestsR); // נתיבים למוזמנים
  app.use("/whatsapp", whatsappR); // נתיבים ל-WhatsApp
  app.use("/tables", tablesR); // נתיבים לשולחנות
  app.use("/site-config", siteConfigR); // נתיבים להגדרות האתר
  app.use("/activity-log", activityLogR); // נתיבים ליומן פעילות
  app.use("/blessings", blessingsR); // נתיבים לברכות
};
