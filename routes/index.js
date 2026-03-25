const express = require("express"); // ייבוא express
const router = express.Router(); // יצירת router

// מסלול ראשי שמחזיר הודעה לבדיקה שהשרת פועל
router.get("/", async (req, res) => {
  res.json({ msg: "express work" });
});

module.exports = router; // ייצוא ה-router לשימוש באפליקציה
