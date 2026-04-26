const mongoose = require("mongoose");

const activityLogSchema = new mongoose.Schema({
  type: {
    type: String,
    required: true,
    enum: ["add", "edit", "delete", "design", "update", "whatsapp"],
  },
  title: {
    type: String,
    required: true,
  },
  description: {
    type: String,
    required: true,
  },
  user: {
    type: String,
    default: "מנהל",
  },
}, { timestamps: true });

const ActivityLog = mongoose.model("ActivityLog", activityLogSchema);

module.exports = ActivityLog;
