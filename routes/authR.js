const express = require("express");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const User = require("../models/userModel");

const router = express.Router();

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error("Missing required JWT_SECRET environment variable");
}

console.log("📧 Email config:", process.env.BREVO_API_KEY ? "Brevo API key SET" : "❌ BREVO_API_KEY missing",
  process.env.EMAIL_USER ? `from=${process.env.EMAIL_USER}` : "❌ EMAIL_USER missing");

async function sendEmail(to, subject, html) {
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "accept": "application/json",
      "content-type": "application/json",
      "api-key": process.env.BREVO_API_KEY,
    },
    body: JSON.stringify({
      sender: { name: "ניהול חתונה", email: process.env.EMAIL_USER },
      to: [{ email: to }],
      subject,
      htmlContent: html,
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Brevo API error: ${res.status} ${err}`);
  }
  return res.json();
}

// הרשמה
router.post("/register", async (req, res) => {
  try {
    const { firstName, email, password } = req.body;

    if (!firstName || !email || !password) {
      return res.status(400).json({ error: "כל השדות הם חובה" });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: "הסיסמה חייבת להכיל לפחות 6 תווים" });
    }

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ error: "כתובת המייל כבר רשומה במערכת" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    // אם אין משתמשים במערכת — הראשון הופך לסופר-אדמין מאושר
    const userCount = await User.countDocuments();
    const isFirst = userCount === 0;

    const user = new User({
      firstName,
      email,
      password: hashedPassword,
      role: isFirst ? 'superadmin' : 'admin',
      approved: isFirst,
    });

    await user.save();

    if (!isFirst) {
      return res.status(201).json({
        pendingApproval: true,
        message: 'ההרשמה בוצעה בהצלחה! החשבון שלכם ממתין לאישור מנהל המערכת.',
      });
    }

    const token = jwt.sign(
      { userId: user._id, email: user.email, role: user.role },
      JWT_SECRET,
      { expiresIn: "7d" }
    );

    res.status(201).json({
      token,
      user: {
        id: user._id,
        firstName: user.firstName,
        email: user.email,
        role: user.role,
      },
    });
  } catch (err) {
    res.status(500).json({ error: "שגיאה בהרשמה" });
  }
});

// התחברות
router.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: "כל השדות הם חובה" });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(401).json({ error: "אימייל או סיסמה שגויים" });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ error: "אימייל או סיסמה שגויים" });
    }

    if (!user.approved) {
      return res.status(403).json({ error: "החשבון שלכם עדיין ממתין לאישור מנהל המערכת" });
    }

    const token = jwt.sign(
      { userId: user._id, email: user.email, role: user.role },
      JWT_SECRET,
      { expiresIn: "7d" }
    );

    res.json({
      token,
      user: {
        id: user._id,
        firstName: user.firstName,
        email: user.email,
        role: user.role,
      },
    });
  } catch (err) {
    res.status(500).json({ error: "שגיאה בהתחברות" });
  }
});

// בדיקת טוקן
router.get("/me", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "לא מחובר" });
    }

    const token = authHeader.split(" ")[1];
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await User.findById(decoded.userId).select("-password");

    if (!user) {
      return res.status(401).json({ error: "משתמש לא נמצא" });
    }

    res.json({
      id: user._id,
      firstName: user.firstName,
      email: user.email,
      role: user.role,
    });
  } catch (err) {
    res.status(401).json({ error: "טוקן לא תקין" });
  }
});

// שכחתי סיסמה — שליחת קוד למייל
router.post("/forgot-password", async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: "נא להזין כתובת אימייל" });

    const user = await User.findOne({ email });
    if (!user) {
      // לא חושפים אם המייל קיים או לא
      return res.json({ message: "אם הכתובת קיימת במערכת, נשלח קוד איפוס" });
    }

    // יצירת קוד 6 ספרות
    const resetCode = crypto.randomInt(100000, 999999).toString();
    user.resetToken = resetCode;
    user.resetTokenExpiry = new Date(Date.now() + 15 * 60 * 1000); // 15 דקות
    await user.save();

    await sendEmail(
      email,
      "קוד איפוס סיסמה — ניהול חתונה",
      `<div dir="rtl" style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px; background: #faf8f5; border-radius: 16px;">
        <h2 style="color: #2d2d2d; text-align: center;">💍 ניהול חתונה</h2>
        <p style="color: #6b7280; text-align: center;">קיבלנו בקשה לאיפוס סיסמה</p>
        <div style="background: white; border-radius: 12px; padding: 24px; text-align: center; margin: 20px 0; border: 1px solid #e5e1dc;">
          <p style="color: #6b7280; margin-bottom: 12px;">הקוד שלכם:</p>
          <div style="font-size: 32px; font-weight: bold; color: #c8a97e; letter-spacing: 8px;">${resetCode}</div>
        </div>
        <p style="color: #9ca3af; font-size: 13px; text-align: center;">הקוד תקף ל-15 דקות. אם לא ביקשתם איפוס, התעלמו מהודעה זו.</p>
      </div>`
    );

    res.json({ message: "אם הכתובת קיימת במערכת, נשלח קוד איפוס" });
  } catch (err) {
    console.error("Forgot password error:", err.message);
    res.status(500).json({ error: "שגיאה בשליחת המייל" });
  }
});

// איפוס סיסמה עם קוד
router.post("/reset-password", async (req, res) => {
  try {
    const { email, code, newPassword } = req.body;
    if (!email || !code || !newPassword) {
      return res.status(400).json({ error: "כל השדות הם חובה" });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ error: "הסיסמה חייבת להכיל לפחות 6 תווים" });
    }

    const user = await User.findOne({
      email,
      resetToken: code,
      resetTokenExpiry: { $gt: new Date() },
    });

    if (!user) {
      return res.status(400).json({ error: "קוד שגוי או שפג תוקפו" });
    }

    user.password = await bcrypt.hash(newPassword, 10);
    user.resetToken = null;
    user.resetTokenExpiry = null;
    await user.save();

    res.json({ message: "הסיסמה שונתה בהצלחה" });
  } catch (err) {
    res.status(500).json({ error: "שגיאה באיפוס הסיסמה" });
  }
});

// Middleware לבדיקת אימות בסיסי - משתמש מחובר ומאושר
const requireAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "לא מחובר" });
    }
    const token = authHeader.split(" ")[1];
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await User.findById(decoded.userId);
    if (!user) return res.status(401).json({ error: "משתמש לא נמצא" });
    if (!user.approved) return res.status(403).json({ error: "החשבון ממתין לאישור" });
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: "טוקן לא תקין" });
  }
};

// Middleware לבדיקת superadmin
const requireSuperAdmin = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "לא מחובר" });
    }
    const token = authHeader.split(" ")[1];
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await User.findById(decoded.userId);
    if (!user || user.role !== "superadmin") {
      return res.status(403).json({ error: "אין הרשאה — סופר-אדמין בלבד" });
    }
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: "טוקן לא תקין" });
  }
};

// קבלת כל המשתמשים (superadmin בלבד)
router.get("/users", requireSuperAdmin, async (req, res) => {
  try {
    const users = await User.find().select("-password -resetToken -resetTokenExpiry").sort({ createdAt: -1 });
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: "שגיאה בטעינת המשתמשים" });
  }
});

// אישור משתמש (superadmin בלבד)
router.patch("/users/:id/approve", requireSuperAdmin, async (req, res) => {
  try {
    const user = await User.findByIdAndUpdate(req.params.id, { approved: true }, { returnDocument: "after" }).select("-password");
    if (!user) return res.status(404).json({ error: "משתמש לא נמצא" });
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: "שגיאה באישור המשתמש" });
  }
});

// דחיית/ביטול אישור משתמש (superadmin בלבד)
router.patch("/users/:id/reject", requireSuperAdmin, async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: "משתמש לא נמצא" });
    if (user._id.toString() === req.user._id.toString()) {
      return res.status(400).json({ error: "לא ניתן לבטל אישור של עצמך" });
    }
    user.approved = false;
    await user.save();
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: "שגיאה בעדכון המשתמש" });
  }
});

// שינוי תפקיד משתמש (superadmin בלבד)
router.patch("/users/:id/role", requireSuperAdmin, async (req, res) => {
  try {
    const { role } = req.body;
    if (!["admin", "superadmin"].includes(role)) {
      return res.status(400).json({ error: "תפקיד לא תקין" });
    }
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: "משתמש לא נמצא" });
    if (user._id.toString() === req.user._id.toString()) {
      return res.status(400).json({ error: "לא ניתן לשנות את התפקיד של עצמך" });
    }
    user.role = role;
    await user.save();
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: "שגיאה בשינוי תפקיד" });
  }
});

// מחיקת משתמש (superadmin בלבד)
router.delete("/users/:id", requireSuperAdmin, async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: "משתמש לא נמצא" });
    if (user._id.toString() === req.user._id.toString()) {
      return res.status(400).json({ error: "לא ניתן למחוק את עצמך" });
    }
    await User.findByIdAndDelete(req.params.id);
    res.json({ message: "משתמש נמחק בהצלחה" });
  } catch (err) {
    res.status(500).json({ error: "שגיאה במחיקת המשתמש" });
  }
});

module.exports = router;
module.exports.requireAuth = requireAuth;
module.exports.requireSuperAdmin = requireSuperAdmin;
