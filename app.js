// ייבוא ספריית Express ליצירת שרת
const express = require("express");
// ייבוא ספריית path לעבודה עם נתיבי קבצים
const path = require("path");
// ייבוא ספריית http ליצירת שרת HTTP
const http = require("http");
// ייבוא ספריית cors לאפשר קריאות ממקורות שונים (CORS)
const cors = require("cors");

// טעינת משתני סביבה מקובץ .env (חייב להיות לפני mongoConnect)
require("dotenv").config({ quiet: true });

// חיבור למסד הנתונים MongoDB
require("./db/mongoConnect");

// ייבוא פונקציית אתחול הנתיבים (Routes)
const { routesInit } = require("./routes/configRoutes");

// אתחול WhatsApp (רק בסביבה מקומית)
const { initWhatsApp } = require("./services/whatsappService");
if (process.env.ENABLE_WHATSAPP === "true") {
  initWhatsApp();
}

// יצירת מופע של אפליקציית Express
const app = express();

// הגדרת CORS - מאפשר גישה מהפרונטנד
const allowedOrigins = process.env.CLIENT_URL
  ? process.env.CLIENT_URL.split(",")
  : ["http://localhost:5173", "http://localhost:3000"];

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  })
);

// הפעלת תמיכה בפרמטרים בפורמט JSON בבקשות
app.use(express.json());

// הגדרת תיקיית public כסטטית לשירות קבצים סטטיים
app.use(express.static(path.join(__dirname, "public")));

// הגדרת תיקיית uploads כסטטית לגישה לתמונות שהועלו
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// אתחול כל הנתיבים של האפליקציה
routesInit(app);

// יצירת שרת HTTP והאזנה לפורט
const server = http.createServer(app);
// הגדרת פורט (מהסביבה או ברירת מחדל 3001)
const port = process.env.PORT || 3001;
server.listen(port, () => {
  console.log(`Server is running on port ${port}`);
});
