const mongoose = require("mongoose");

const siteConfigSchema = new mongoose.Schema(
  {
    // Hero Section
    groomName: { type: String, default: "טל ג׳מיל" },
    brideName: { type: String, default: "רבקה די פורטו" },
    heroSubtitle: { type: String, default: "בשעה טובה ומוצלחת" },
    weddingDate: { type: String, default: "31.05.2026" },
    weddingDay: { type: String, default: "יום ראשון | ט״ו בסיון תשפ״ו" },
    weddingDateISO: { type: String, default: "2026-05-31T18:00:00" },

    // Event Details
    receptionTime: { type: String, default: "18:00" },
    receptionTitle: { type: String, default: "קבלת פנים" },
    receptionDesc: { type: String, default: "קוקטייל וכיבוד קל" },
    ceremonyTime: { type: String, default: "19:30" },
    ceremonyTitle: { type: String, default: "חופה" },
    ceremonyDesc: { type: String, default: "טקס חופה וקידושין" },
    partyTime: { type: String, default: "20:00" },
    partyTitle: { type: String, default: "מסיבה" },
    partyDesc: { type: String, default: "ארוחה, ריקודים וחגיגות" },
    venueName: { type: String, default: "וואלי - אולם אירועים וכנסים בשרון" },
    venueAddress: { type: String, default: "כפר סבא" },
    venueMapUrl: {
      type: String,
      default:
        "https://www.google.com/maps/place/%D7%95%D7%95%D7%90%D7%9C%D7%99+-+%D7%90%D7%95%D7%9C%D7%9D+%D7%90%D7%99%D7%A8%D7%95%D7%A2%D7%99%D7%9D+%D7%95%D7%9B%D7%A0%D7%A1%D7%99%D7%9D+%D7%91%D7%A9%D7%A8%D7%95%D7%9F%E2%80%AD/@32.1882984,34.9553532,17z",
    },

    // Footer
    footerText: { type: String, default: "נשמח לראותכם חוגגים איתנו" },
    hashtag: { type: String, default: "#טלורבקה2026" },
    groomParents: { type: String, default: "יהורם וטוני" },
    brideParents: { type: String, default: "צ׳זרה ודפנה" },

    // Splash Screen
    splashEnabled: { type: Boolean, default: false },
    splashImageUrl: { type: String, default: "" },
    splashDuration: { type: Number, default: 3 },
    splashAnimation: { type: String, default: "curtain", enum: ["curtain", "fade", "zoom", "slide", "blur", "flip", "split", "spiral"] },
    splashConfetti: { type: Boolean, default: true },
    splashFireworks: { type: Boolean, default: false },

    // Translations for other languages
    translations: { type: Object, default: { en: {}, it: {} } },
  },
  { timestamps: true }
);

const SiteConfig = mongoose.model("SiteConfig", siteConfigSchema);

module.exports = SiteConfig;
