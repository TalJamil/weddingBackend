const mongoose = require("mongoose");
const crypto = require("crypto");
const { cleanPhone } = require("../utils/phone");

const guestSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
      required: true,
      trim: true,
    },
    phone: {
      type: String,
      trim: true,
      default: "",
    },
    numberOfGuests: {
      type: Number,
      default: 1,
      min: 1,
    },
    side: {
      type: String,
      enum: ["חתן", "כלה"],
      default: "חתן",
    },
    status: {
      type: String,
      enum: ["ממתין", "מאושר", "לא מגיע"],
      default: "ממתין",
    },
    whatsappSentCount: {
      type: Number,
      default: 0,
    },
    tableNumber: {
      type: Number,
      default: null,
    },
    blessing: {
      type: String,
      trim: true,
      default: "",
    },
    language: {
      type: String,
      enum: ["he", "en", "it"],
      default: "he",
    },
    category: {
      type: String,
      enum: ["משפחה", "חברים", "צבא", "עבודה", "אחר", ""],
      default: "",
    },
    categoryDescription: {
      type: String,
      trim: true,
      default: "",
    },
    rsvpToken: {
      type: String,
      unique: true,
      sparse: true,
      index: true,
    },
  },
  { timestamps: true }
);

// יצירת טוקן ייחודי + נירמול טלפון לפני שמירה
// משתמש בסגנון פרומיס (ללא next) כדי לתאום ל-Mongoose 8/9
guestSchema.pre("validate", function () {
  if (!this.rsvpToken) {
    this.rsvpToken = crypto.randomBytes(16).toString("hex"); // 32 תווים
  }
  if (this.phone) {
    try {
      // ניקוי בלבד: מסיר מקפים/רווחים/סוגריים. שומר את הקידומת שהמשתמש הקליד.
      this.phone = cleanPhone(this.phone);
    } catch (e) {
      // אם נירמול נכשל — נשמור את הטלפון כמו שהוא
    }
  }
});

const Guest = mongoose.model("Guest", guestSchema);

module.exports = Guest;
