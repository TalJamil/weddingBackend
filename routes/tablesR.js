const express = require("express");
const router = express.Router();
const Table = require("../models/tableModel");
const Guest = require("../models/guestModel");
const ActivityLog = require("../models/activityLogModel");
const { requireAuth } = require("./authR");

// כל נתיבי השולחנות דורשים אימות
router.use(requireAuth);

// קבלת כל השולחנות
router.get("/", async (req, res) => {
  try {
    const tables = await Table.find().sort({ number: 1 });
    res.json(tables);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// הוספת שולחן חדש
router.post("/", async (req, res) => {
  try {
    const { number, name } = req.body;
    const table = new Table({ number, name });
    await table.save();

    ActivityLog.create({
      type: "add",
      title: "שולחן חדש נוסף",
      description: `שולחן מספר ${number}${name ? ` (${name})` : ""} נוסף לסידור`,
    }).catch(() => {});

    res.status(201).json(table);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// עדכון שולחן (שם/תיאור)
router.put("/:number", async (req, res) => {
  try {
    const tableNumber = Number(req.params.number);
    const table = await Table.findOneAndUpdate(
      { number: tableNumber },
      { name: req.body.name },
      { returnDocument: "after" }
    );
    if (!table) return res.status(404).json({ error: "שולחן לא נמצא" });
    res.json(table);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// מחיקת שולחן + החזרת אורחים ללא שולחן
router.delete("/:number", async (req, res) => {
  try {
    const tableNumber = Number(req.params.number);
    const table = await Table.findOneAndDelete({ number: tableNumber });
    if (!table) return res.status(404).json({ error: "שולחן לא נמצא" });
    // החזרת כל האורחים מהשולחן הזה
    await Guest.updateMany({ tableNumber }, { tableNumber: null });

    ActivityLog.create({
      type: "delete",
      title: "שולחן הוסר",
      description: `שולחן מספר ${tableNumber} הוסר מהסידור`,
    }).catch(() => {});

    res.json({ message: "שולחן נמחק בהצלחה" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
