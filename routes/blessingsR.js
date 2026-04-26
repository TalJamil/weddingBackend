const express = require("express");
const router = express.Router();
const Guest = require("../models/guestModel");
const { requireAuth } = require("./authR");

// רק מחיקה דורשת אימות — קבלת הברכות פתוחה לתצוגה באתר ההזמנה

// קבלת כל הברכות (רק אורחים שכתבו ברכה)
router.get("/", async (req, res) => {
  try {
    const guests = await Guest.find(
      { blessing: { $exists: true, $ne: "" } },
      { fullName: 1, blessing: 1, side: 1, createdAt: 1, updatedAt: 1 }
    ).sort({ updatedAt: -1 });
    res.json(guests);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// מחיקת ברכה (ריקון השדה) — דורש אימות
router.delete("/:id", requireAuth, async (req, res) => {
  try {
    const guest = await Guest.findByIdAndUpdate(
      req.params.id,
      { blessing: "" },
      { returnDocument: "after" }
    );
    if (!guest) return res.status(404).json({ error: "מוזמן לא נמצא" });
    res.json({ message: "הברכה נמחקה בהצלחה" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
