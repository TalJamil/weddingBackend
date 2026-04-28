const express = require("express");
const router = express.Router();
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const SiteConfig = require("../models/siteConfigModel");
const ActivityLog = require("../models/activityLogModel");
const { requireAuth, requireSuperAdmin } = require("./authR");

// הגדרת multer להעלאת תמונות
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(__dirname, "..", "uploads", "splash");
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `splash-${Date.now()}${ext}`);
  },
});

const fileFilter = (req, file, cb) => {
  const allowed = /\.(jpg|jpeg|png|gif|webp)$/i;
  if (allowed.test(path.extname(file.originalname))) {
    cb(null, true);
  } else {
    cb(new Error("סוג קובץ לא נתמך"), false);
  }
};

const upload = multer({ storage, fileFilter, limits: { fileSize: 5 * 1024 * 1024 } });

// קבלת הגדרות האתר (יוצר ברירות מחדל אם לא קיים)
router.get("/", async (req, res) => {
  try {
    let config = await SiteConfig.findOne();
    if (!config) {
      config = await SiteConfig.create({});
    }
    res.json(config);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// עדכון הגדרות האתר — דורש אימות
router.put("/", requireAuth, async (req, res) => {
  try {
    let config = await SiteConfig.findOne();
    if (!config) {
      config = await SiteConfig.create(req.body);
    } else {
      Object.assign(config, req.body);
      if (req.body.translations !== undefined) {
        config.markModified('translations');
      }
      await config.save();
    }

    const fields = Object.keys(req.body);
    if (fields.length > 0) {
      ActivityLog.create({
        type: "design",
        title: "עדכון הגדרות האתר",
        description: `עודכנו שדות: ${fields.join(", ")}`,
      }).catch(() => {});
    }

    res.json(config);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// איפוס לברירת מחדל — סופר-אדמין בלבד (פעולה הרסנית)
router.post("/reset", requireSuperAdmin, async (req, res) => {
  try {
    await SiteConfig.deleteMany();
    const config = await SiteConfig.create({});

    ActivityLog.create({
      type: "design",
      title: "איפוס הגדרות האתר",
      description: "כל הגדרות האתר אופסו לברירת מחדל",
    }).catch(() => {});

    res.json(config);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// העלאת תמונת Splash — דורש אימות
router.post("/upload-splash", requireAuth, upload.single("image"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "לא נבחר קובץ" });
    const imageUrl = `/uploads/splash/${req.file.filename}`;

    // מחיקת תמונה ישנה אם קיימת
    let config = await SiteConfig.findOne();
    if (config && config.splashImageUrl) {
      const oldPath = path.join(__dirname, "..", config.splashImageUrl);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }

    if (!config) {
      config = await SiteConfig.create({ splashImageUrl: imageUrl });
    } else {
      config.splashImageUrl = imageUrl;
      await config.save();
    }
    res.json({ imageUrl, config });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
