const express = require("express");
const router = express.Router();
const Guest = require("../models/guestModel");
const ActivityLog = require("../models/activityLogModel");

// הוספת מוזמן חדש
router.post("/", async (req, res) => {
  try {
    const { fullName, phone, numberOfGuests, side, status } = req.body;
    const guest = new Guest({ fullName, phone, numberOfGuests, side, status });
    await guest.save();

    ActivityLog.create({
      type: "add",
      title: "נוסף מוזמן חדש",
      description: `${fullName} נוסף לרשימת המוזמנים — ${numberOfGuests || 1} אורחים, צד ${side || "חתן"}`,
    }).catch(() => {});

    res.status(201).json(guest);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// הוספת מוזמנים במרוכז (Bulk)
router.post("/bulk", async (req, res) => {
  try {
    const { guests } = req.body;
    if (!Array.isArray(guests) || guests.length === 0) {
      return res.status(400).json({ error: "יש לספק מערך של מוזמנים" });
    }

    const allowedSides = ["חתן", "כלה"];
    const allowedStatuses = ["ממתין", "מאושר", "לא מגיע"];
    const allowedLangs = ["he", "en", "it"];

    const prepared = [];
    const skipped = [];

    guests.forEach((g, idx) => {
      const fullName = (g?.fullName || "").toString().trim();
      if (!fullName) {
        skipped.push({ index: idx, reason: "חסר שם" });
        return;
      }
      const phone = (g?.phone || "").toString().trim();
      let numberOfGuests = parseInt(g?.numberOfGuests, 10);
      if (!Number.isFinite(numberOfGuests) || numberOfGuests < 1) numberOfGuests = 1;
      const side = allowedSides.includes(g?.side) ? g.side : "חתן";
      const status = allowedStatuses.includes(g?.status) ? g.status : "ממתין";
      const language = allowedLangs.includes(g?.language) ? g.language : "he";

      prepared.push({ fullName, phone, numberOfGuests, side, status, language });
    });

    if (prepared.length === 0) {
      return res.status(400).json({ error: "לא נמצאו מוזמנים תקינים", skipped });
    }

    let inserted = [];
    try {
      inserted = await Guest.insertMany(prepared, { ordered: false });
    } catch (bulkErr) {
      // ordered:false — חלק מהמסמכים עשויים להיכנס למרות השגיאה
      if (Array.isArray(bulkErr?.insertedDocs)) {
        inserted = bulkErr.insertedDocs;
      } else if (Array.isArray(bulkErr?.result?.insertedIds)) {
        inserted = [];
      }
      const failedCount = prepared.length - inserted.length;
      if (inserted.length === 0) {
        return res.status(400).json({
          error: bulkErr.message || "שגיאה בהוספת המוזמנים",
          insertedCount: 0,
          failedCount,
        });
      }
      ActivityLog.create({
        type: "add",
        title: "הוספת מוזמנים במרוכז",
        description: `נוספו ${inserted.length} מוזמנים, ${failedCount} נכשלו`,
      }).catch(() => {});
      return res.status(207).json({
        inserted,
        insertedCount: inserted.length,
        skippedCount: skipped.length + failedCount,
        skipped,
        warning: bulkErr.message,
      });
    }

    ActivityLog.create({
      type: "add",
      title: "הוספת מוזמנים במרוכז",
      description: `נוספו ${inserted.length} מוזמנים חדשים לרשימה`,
    }).catch(() => {});

    res.status(201).json({
      inserted,
      insertedCount: inserted.length,
      skippedCount: skipped.length,
      skipped,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// קבלת כל המוזמנים
router.get("/", async (req, res) => {
  try {
    const guests = await Guest.find();
    res.json(guests);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// קבלת מוזמן לפי ID
router.get("/:id", async (req, res) => {
  try {
    const guest = await Guest.findById(req.params.id);
    if (!guest) return res.status(404).json({ error: "מוזמן לא נמצא" });
    res.json(guest);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// עדכון מוזמן
router.put("/:id", async (req, res) => {
  try {
    const oldGuest = await Guest.findById(req.params.id);
    const guest = await Guest.findByIdAndUpdate(req.params.id, req.body, {
      returnDocument: "after",
      runValidators: true,
    });
    if (!guest) return res.status(404).json({ error: "מוזמן לא נמצא" });

    // תיעוד השינויים
    if (oldGuest) {
      const changes = [];
      if (req.body.status && req.body.status !== oldGuest.status) changes.push(`סטטוס שונה ל"${req.body.status}"`);
      if (req.body.numberOfGuests && req.body.numberOfGuests !== oldGuest.numberOfGuests) changes.push(`מספר אורחים שונה מ-${oldGuest.numberOfGuests} ל-${req.body.numberOfGuests}`);
      if (req.body.side && req.body.side !== oldGuest.side) changes.push(`צד שונה ל"${req.body.side}"`);
      if (req.body.fullName && req.body.fullName !== oldGuest.fullName) changes.push(`שם שונה ל"${req.body.fullName}"`);
      if (req.body.phone && req.body.phone !== oldGuest.phone) changes.push(`טלפון עודכן`);

      if (changes.length > 0) {
        ActivityLog.create({
          type: "edit",
          title: "עדכון פרטי מוזמן",
          description: `${guest.fullName} — ${changes.join(", ")}`,
        }).catch(() => {});
      }
    }

    res.json(guest);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// חיפוש מוזמן לפי מספר טלפון (לאישור הגעה מהאתר)
router.get("/by-phone/:phone", async (req, res) => {
  try {
    let phone = decodeURIComponent(req.params.phone).replace(/[-\s]/g, "");
    const guest = await Guest.findOne({ phone: { $regex: phone.replace(/^0/, "").replace(/^972/, ""), $options: "i" } });
    if (!guest) return res.status(404).json({ error: "מוזמן לא נמצא" });
    res.json(guest);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// עדכון אישור הגעה (RSVP) לפי מספר טלפון
router.patch("/by-phone/:phone/rsvp", async (req, res) => {
  try {
    const { status, numberOfGuests, blessing } = req.body;
    if (!status || !["מאושר", "לא מגיע"].includes(status)) {
      return res.status(400).json({ error: 'סטטוס חייב להיות "מאושר" או "לא מגיע"' });
    }
    let phone = decodeURIComponent(req.params.phone).replace(/[-\s]/g, "");
    const phoneDigits = phone.replace(/^0/, "").replace(/^972/, "");
    const guest = await Guest.findOne({ phone: { $regex: phoneDigits, $options: "i" } });
    if (!guest) return res.status(404).json({ error: "מוזמן לא נמצא" });

    guest.status = status;
    if (numberOfGuests && status === "מאושר") {
      guest.numberOfGuests = numberOfGuests;
    }
    if (blessing !== undefined) {
      guest.blessing = blessing;
    }
    await guest.save();

    ActivityLog.create({
      type: "edit",
      title: "אישור הגעה מהאתר",
      description: `${guest.fullName} ${status === "מאושר" ? "אישר/ה הגעה" : "לא מגיע/ה"} — ${guest.numberOfGuests} אורחים`,
    }).catch(() => {});

    res.json(guest);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// עדכון אישור הגעה (RSVP) מעמוד ההזמנה
router.patch("/:id/rsvp", async (req, res) => {
  try {
    const { status, numberOfGuests, blessing } = req.body;
    if (!status || !["מאושר", "לא מגיע"].includes(status)) {
      return res.status(400).json({ error: 'סטטוס חייב להיות "מאושר" או "לא מגיע"' });
    }
    const updateData = { status };
    if (numberOfGuests && status === "מאושר") {
      updateData.numberOfGuests = numberOfGuests;
    }
    if (blessing !== undefined) {
      updateData.blessing = blessing;
    }
    const guest = await Guest.findByIdAndUpdate(req.params.id, updateData, {
      returnDocument: "after",
      runValidators: true,
    });
    if (!guest) return res.status(404).json({ error: "מוזמן לא נמצא" });
    res.json(guest);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// מחיקת מוזמן
router.delete("/:id", async (req, res) => {
  try {
    const guest = await Guest.findByIdAndDelete(req.params.id);
    if (!guest) return res.status(404).json({ error: "מוזמן לא נמצא" });

    ActivityLog.create({
      type: "delete",
      title: "מוזמן הוסר",
      description: `${guest.fullName} הוסר מרשימת המוזמנים`,
    }).catch(() => {});

    res.json({ message: "מוזמן נמחק בהצלחה" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
