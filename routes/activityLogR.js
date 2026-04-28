const express = require("express");
const router = express.Router();
const ActivityLog = require("../models/activityLogModel");
const { requireAuth, requireSuperAdmin } = require("./authR");

// קבלת כל הפעילויות (מהחדש לישן) — דורש אימות
router.get("/", requireAuth, async (req, res) => {
  try {
    const { type, limit } = req.query;
    const filter = {};
    if (type && type !== "all") filter.type = type;

    const logs = await ActivityLog.find(filter)
      .sort({ createdAt: -1 })
      .limit(parseInt(limit) || 100);

    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// מחיקת רשומת פעילות — סופר-אדמין בלבד (מניעת מחיקת מעקבים)
router.delete("/:id", requireSuperAdmin, async (req, res) => {
  try {
    await ActivityLog.findByIdAndDelete(req.params.id);
    res.json({ message: "נמחק" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
