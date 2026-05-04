const express = require("express");
const router = express.Router();
const Guest = require("../models/guestModel");
const ActivityLog = require("../models/activityLogModel");
const { requireAuth } = require("./authR");
const { normalizePhone } = require("../utils/phone");

// עזר ללוג שגיאות מה-ActivityLog במקום להבליע אותן
const logActivity = (data) => ActivityLog.create(data).catch((err) => console.error("[ActivityLog] failed:", err?.message));

// הוספת מוזמן חדש — דורש אימות
router.post("/", requireAuth, async (req, res) => {
  try {
    const { fullName, phone, numberOfGuests, side, status, language, category, categoryDescription } = req.body;

    // בדיקת כפילות טלפון
    if (phone && phone.toString().trim()) {
      const normalized = normalizePhone(phone, language || "he");
      if (normalized) {
        const existing = await Guest.findOne({ phone: normalized });
        if (existing) {
          return res.status(409).json({
            error: `מספר הטלפון כבר קיים במערכת (משויך ל-${existing.fullName})`,
          });
        }
      }
    }

    const guest = new Guest({ fullName, phone, numberOfGuests, side, status, language, category, categoryDescription });
    await guest.save();

    logActivity({
      type: "add",
      title: "נוסף מוזמן חדש",
      description: `${fullName} נוסף לרשימת המוזמנים — ${numberOfGuests || 1} אורחים, צד ${side || "חתן"}`,
    });

    res.status(201).json(guest);
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: "מספר הטלפון כבר קיים במערכת" });
    }
    console.error("[POST /guests]", err);
    res.status(400).json({ error: err.message });
  }
});

// הוספת מוזמנים במרוכז (Bulk) — דורש אימות
router.post("/bulk", requireAuth, async (req, res) => {
  try {
    const { guests } = req.body;
    if (!Array.isArray(guests) || guests.length === 0) {
      return res.status(400).json({ error: "יש לספק מערך של מוזמנים" });
    }

    const allowedSides = ["חתן", "כלה"];
    const allowedStatuses = ["ממתין", "מאושר", "לא מגיע"];
    const allowedLangs = ["he", "en", "it"];
    const allowedCategories = ["משפחה", "חברים", "צבא", "עבודה", "אחר", ""];

    // נרמול טלפון להשוואה (השמטת תווים שאינם ספרות ו-+)
    const normalizePhone = (p) => (p || "").toString().replace(/[^\d]/g, "").replace(/^972/, "").replace(/^0/, "");

    const prepared = [];
    const skipped = [];
    const seenInRequest = new Map(); // key -> index

    guests.forEach((g, idx) => {
      const fullName = (g?.fullName || "").toString().trim();
      if (!fullName) {
        skipped.push({ row: idx + 1, reason: "חסר שם מלא" });
        return;
      }
      const phone = (g?.phone || "").toString().trim();
      let numberOfGuests = parseInt(g?.numberOfGuests, 10);
      if (!Number.isFinite(numberOfGuests) || numberOfGuests < 1) numberOfGuests = 1;
      const side = allowedSides.includes(g?.side) ? g.side : "חתן";
      const status = allowedStatuses.includes(g?.status) ? g.status : "ממתין";
      const language = allowedLangs.includes(g?.language) ? g.language : "he";
      const category = allowedCategories.includes(g?.category) ? g.category : "";
      const categoryDescription = (g?.categoryDescription || "").toString().trim();

      // בדיקת כפילות בתוך הבקשה עצמה — רק לפי טלפון מנורמל (אם קיים)
      const normPhone = normalizePhone(phone);
      if (normPhone) {
        const key = `phone:${normPhone}`;
        if (seenInRequest.has(key)) {
          skipped.push({
            row: idx + 1,
            fullName,
            phone,
            reason: `כפילות טלפון בתוך הבקשה — זהה לשורה ${seenInRequest.get(key) + 1}`,
          });
          return;
        }
        seenInRequest.set(key, idx);
      }

      prepared.push({ fullName, phone, numberOfGuests, side, status, language, category, categoryDescription, _row: idx + 1 });
    });

    // בדיקת כפילויות מול המסד — רק לפי טלפון
    if (prepared.length > 0) {
      const phones = prepared.map((p) => p.phone).filter(Boolean);
      if (phones.length) {
        const existing = await Guest.find({ phone: { $in: phones } }).select("phone").lean();
        if (existing.length) {
          const existingPhones = new Set(existing.map((e) => normalizePhone(e.phone)).filter(Boolean));
          for (let i = prepared.length - 1; i >= 0; i--) {
            const p = prepared[i];
            const np = normalizePhone(p.phone);
            if (np && existingPhones.has(np)) {
              skipped.push({
                row: p._row,
                fullName: p.fullName,
                phone: p.phone,
                reason: "טלפון כבר קיים במערכת",
              });
              prepared.splice(i, 1);
            }
          }
        }
      }
    }

    // הסרת שדה עזר _row
    const toInsert = prepared.map(({ _row, ...rest }) => rest);

    if (toInsert.length === 0) {
      return res.status(400).json({
        error: "לא ניתן היה להוסיף אף מוזמן",
        insertedCount: 0,
        skippedCount: skipped.length,
        skipped,
      });
    }

    let inserted = [];
    // שמירה פר-מסמך — חושף את סיבת הכשל המדויקת לכל שורה
    // (insertMany של Mongoose 9 משמיט בשקט מסמכים שלא עוברים ולידציה)
    const results = await Promise.allSettled(
      prepared.map((p) => {
        const { _row, ...data } = p;
        return new Guest(data).save().then((doc) => ({ doc, _row }));
      })
    );

    results.forEach((r, idx) => {
      const row = prepared[idx]?._row ?? idx + 1;
      const fullName = prepared[idx]?.fullName;
      const phone = prepared[idx]?.phone;
      if (r.status === "fulfilled") {
        inserted.push(r.value.doc);
      } else {
        const e = r.reason || {};
        let reason;
        if (e?.code === 11000) {
          const dupField = Object.keys(e?.keyPattern || e?.keyValue || {}).join(", ") || "שדה";
          reason = `כפילות במסד (${dupField})`;
        } else if (e?.name === "ValidationError" && e?.errors) {
          const fields = Object.entries(e.errors)
            .map(([k, v]) => `${k}: ${v.message}`)
            .join("; ");
          reason = `ולידציה נכשלה — ${fields}`;
        } else {
          reason = e?.message || "שגיאה לא ידועה";
        }
        console.error(`[bulk save row ${row}]`, { name: e?.name, code: e?.code, message: e?.message });
        skipped.push({ row, fullName, phone, reason });
      }
    });

    if (inserted.length > 0) {
      logActivity({
        type: "add",
        title: "הוספת מוזמנים במרוכז",
        description: `נוספו ${inserted.length} מוזמנים${skipped.length ? `, ${skipped.length} דולגו` : ""}`,
      });
    }

    const statusCode = skipped.length === 0 ? 201 : (inserted.length > 0 ? 207 : 400);
    return res.status(statusCode).json({
      inserted,
      insertedCount: inserted.length,
      skippedCount: skipped.length,
      skipped,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// קבלת כל המוזמנים — דורש אימות
router.get("/", requireAuth, async (req, res) => {
  try {
    const guests = await Guest.find();
    res.json(guests);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// קבלת מוזמן לפי ID — דורש אימות
router.get("/:id", requireAuth, async (req, res) => {
  try {
    const guest = await Guest.findById(req.params.id);
    if (!guest) return res.status(404).json({ error: "מוזמן לא נמצא" });
    res.json(guest);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// עדכון מוזמן — דורש אימות
router.put("/:id", requireAuth, async (req, res) => {
  try {
    const oldGuest = await Guest.findById(req.params.id);
    if (!oldGuest) return res.status(404).json({ error: "מוזמן לא נמצא" });

    // בדיקת כפילות טלפון (לא מול מוזמן אחר)
    if (req.body.phone && req.body.phone.toString().trim()) {
      const lang = req.body.language || oldGuest.language || "he";
      const normalized = normalizePhone(req.body.phone, lang);
      if (normalized) {
        const existing = await Guest.findOne({ phone: normalized, _id: { $ne: req.params.id } });
        if (existing) {
          return res.status(409).json({
            error: `מספר הטלפון כבר קיים במערכת (משויך ל-${existing.fullName})`,
          });
        }
      }
    }

    // ⚠️ status ו-numberOfGuests מנוהלים אך ורק דרך מסלול ה-RSVP (PATCH /:id/rsvp או PATCH /by-token/:token/rsvp).
    // שדות אלו מוחרגים מטופס העריכה הראשי כדי למנוע race condition שבו
    // אדמין שערך את הטופס דורס בשוגג אישור הגעה שהמוזמן עדכן מהאתר באותה דקה.
    const updateBody = { ...req.body };
    delete updateBody.status;
    delete updateBody.numberOfGuests;
    delete updateBody.rsvpToken;       // הגנה — אסור לשנות טוקן דרך טופס עריכה
    delete updateBody.whatsappSentCount; // הגנה — מונה פנימי
    delete updateBody.blessing;        // הברכה היא של המוזמן, לא של האדמין

    const guest = await Guest.findByIdAndUpdate(req.params.id, updateBody, {
      returnDocument: "after",
      runValidators: true,
    });
    if (!guest) return res.status(404).json({ error: "מוזמן לא נמצא" });

    // תיעוד השינויים
    const changes = [];
    if (updateBody.side && updateBody.side !== oldGuest.side) changes.push(`צד שונה ל"${updateBody.side}"`);
    if (updateBody.fullName && updateBody.fullName !== oldGuest.fullName) changes.push(`שם שונה ל"${updateBody.fullName}"`);
    if (updateBody.phone && updateBody.phone !== oldGuest.phone) changes.push(`טלפון עודכן`);
    if (updateBody.language && updateBody.language !== oldGuest.language) changes.push(`שפה שונתה ל"${updateBody.language}"`);
    if (updateBody.category && updateBody.category !== oldGuest.category) changes.push(`קטגוריה שונתה ל"${updateBody.category}"`);
    if (updateBody.tableNumber !== undefined && updateBody.tableNumber !== oldGuest.tableNumber) {
      changes.push(`שולחן שונה ל-${updateBody.tableNumber || "—"}`);
    }

    // אם המשתמש ניסה לשלוח status/numberOfGuests דרך הטופס הראשי — מתעדים אזהרה (לא נשמר)
    if (req.body.status !== undefined && req.body.status !== oldGuest.status) {
      console.warn(`[PUT /guests/${req.params.id}] ניסיון לשנות status מ"${oldGuest.status}" ל"${req.body.status}" דרך טופס עריכה — נחסם. השתמש ב-PATCH /:id/rsvp.`);
    }
    if (req.body.numberOfGuests !== undefined && req.body.numberOfGuests !== oldGuest.numberOfGuests) {
      console.warn(`[PUT /guests/${req.params.id}] ניסיון לשנות numberOfGuests דרך טופס עריכה — נחסם. השתמש ב-PATCH /:id/rsvp.`);
    }

    if (changes.length > 0) {
      logActivity({
        type: "edit",
        title: "עדכון פרטי מוזמן",
        description: `${guest.fullName} — ${changes.join(", ")}`,
      });
    }

    res.json(guest);
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: "מספר הטלפון כבר קיים במערכת" });
    }
    console.error("[PUT /guests/:id]", err);
    res.status(400).json({ error: err.message });
  }
});

// שליפת מוזמן לפי טוקן חד-פעמי (לדף ההזמנה הציבורי) — ללא אימות
router.get("/by-token/:token", async (req, res) => {
  try {
    const token = (req.params.token || "").trim();
    if (!token || token.length < 16) return res.status(400).json({ error: "טוקן לא תקין" });
    const guest = await Guest.findOne({ rsvpToken: token });
    if (!guest) return res.status(404).json({ error: "מוזמן לא נמצא" });
    // לא מחזירים טלפון מלא — רק מה שהדף צריך
    res.json({
      _id: guest._id,
      fullName: guest.fullName,
      numberOfGuests: guest.numberOfGuests,
      status: guest.status,
      language: guest.language,
      blessing: guest.blessing,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// עדכון אישור הגעה (RSVP) לפי טוקן — ללא אימות (הטוקן עצמו מהווה אימות)
router.patch("/by-token/:token/rsvp", async (req, res) => {
  try {
    const { status, numberOfGuests, blessing } = req.body;
    if (!status || !["מאושר", "לא מגיע", "ממתין"].includes(status)) {
      return res.status(400).json({ error: 'סטטוס חייב להיות "מאושר", "לא מגיע" או "ממתין"' });
    }
    const token = (req.params.token || "").trim();
    if (!token || token.length < 16) return res.status(400).json({ error: "טוקן לא תקין" });

    const guest = await Guest.findOne({ rsvpToken: token });
    if (!guest) return res.status(404).json({ error: "מוזמן לא נמצא" });

    guest.status = status;
    if (numberOfGuests && status === "מאושר") {
      const n = parseInt(numberOfGuests, 10);
      if (Number.isFinite(n) && n >= 1 && n <= 20) {
        guest.numberOfGuests = n;
      }
    }
    if (blessing !== undefined) {
      guest.blessing = (blessing || "").toString().slice(0, 1000);
    }
    await guest.save();

    ActivityLog.create({
      type: "edit",
      title: "אישור הגעה מהאתר",
      description: `${guest.fullName} ${status === "מאושר" ? "אישר/ה הגעה" : "לא מגיע/ה"} — ${guest.numberOfGuests} אורחים`,
    }).catch(() => {});

    res.json({
      _id: guest._id,
      fullName: guest.fullName,
      numberOfGuests: guest.numberOfGuests,
      status: guest.status,
      blessing: guest.blessing,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// עדכון אישור הגעה לפי ID — דורש אימות (לשימוש אדמין בלבד)
// תומך בכל שלושת הסטטוסים: "מאושר" | "לא מגיע" | "ממתין"
router.patch("/:id/rsvp", requireAuth, async (req, res) => {
  try {
    const { status, numberOfGuests, blessing } = req.body;
    if (!status || !["מאושר", "לא מגיע", "ממתין"].includes(status)) {
      return res.status(400).json({ error: 'סטטוס חייב להיות "מאושר", "לא מגיע" או "ממתין"' });
    }

    const updateData = { status };
    if (numberOfGuests !== undefined && status === "מאושר") {
      const n = parseInt(numberOfGuests, 10);
      if (!Number.isFinite(n) || n < 1 || n > 20) {
        return res.status(400).json({ error: "מספר אורחים חייב להיות בין 1 ל-20" });
      }
      updateData.numberOfGuests = n;
    }
    if (blessing !== undefined) {
      updateData.blessing = (blessing || "").toString().slice(0, 1000);
    }

    // שימוש ב-$set אטומי כדי למנוע race condition עם RSVP מהאתר
    const guest = await Guest.findByIdAndUpdate(
      req.params.id,
      { $set: updateData },
      { returnDocument: "after", runValidators: true }
    );
    if (!guest) return res.status(404).json({ error: "מוזמן לא נמצא" });

    logActivity({
      type: "edit",
      title: "עדכון סטטוס מוזמן",
      description: `${guest.fullName} — סטטוס שונה ל"${status}"${updateData.numberOfGuests ? ` (${updateData.numberOfGuests} אורחים)` : ""}`,
      user: req.user?.firstName || "מנהל",
    });

    res.json(guest);
  } catch (err) {
    console.error("[PATCH /guests/:id/rsvp]", err);
    res.status(400).json({ error: err.message });
  }
});

// מחיקה מרוכזת של מוזמנים לפי מערך IDs, או מחיקת כולם עם deleteAll=true
// עדכון מרובה של מוזמנים — דורש אימות
router.post("/bulk-update", requireAuth, async (req, res) => {
  try {
    const { ids, updates } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: "יש לספק רשימת ids" });
    }
    if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
      return res.status(400).json({ error: "יש לספק אובייקט updates" });
    }

    const allowed = ["side", "status", "language", "category", "categoryDescription", "tableNumber"];
    const set = {};
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(updates, key)) {
        set[key] = updates[key];
      }
    }
    if (Object.keys(set).length === 0) {
      return res.status(400).json({ error: "לא נבחרו שדות לעדכון" });
    }

    // ביטול תיאור חופשי כשקטגוריה אינה "אחר"
    if (Object.prototype.hasOwnProperty.call(set, "category") && set.category !== "אחר") {
      set.categoryDescription = "";
    }

    const result = await Guest.updateMany({ _id: { $in: ids } }, { $set: set });

    ActivityLog.create({
      type: "update",
      title: "עדכון מרובה של מוזמנים",
      description: `${result.modifiedCount} מוזמנים עודכנו (${Object.keys(set).join(", ")})`,
    }).catch(() => {});

    const updated = await Guest.find({ _id: { $in: ids } });
    res.json({ modifiedCount: result.modifiedCount, updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/bulk-delete", requireAuth, async (req, res) => {
  try {
    const { ids, deleteAll } = req.body;

    let filter;
    if (deleteAll === true) {
      filter = {};
    } else if (Array.isArray(ids) && ids.length > 0) {
      filter = { _id: { $in: ids } };
    } else {
      return res.status(400).json({ error: "יש לספק ids או deleteAll=true" });
    }

    const toDelete = await Guest.find(filter).select("fullName").lean();
    const result = await Guest.deleteMany(filter);

    ActivityLog.create({
      type: "delete",
      title: deleteAll ? "מחיקת כל המוזמנים" : "מחיקת מוזמנים במרוכז",
      description: `${result.deletedCount} מוזמנים הוסרו מהרשימה`,
    }).catch(() => {});

    res.json({ deletedCount: result.deletedCount, deletedNames: toDelete.map((g) => g.fullName) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// מחיקת מוזמן — דורש אימות
router.delete("/:id", requireAuth, async (req, res) => {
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
