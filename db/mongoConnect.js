const mongoose = require("mongoose"); // ייבוא mongoose

main().catch((err) => console.log(err)); // התחלת החיבור למסד הנתונים

// פונקציה אסינכרונית לחיבור למסד הנתונים
async function main() {
  await mongoose.connect(process.env.DB_CONNECT); // התחברות ל-MongoDB
  console.log("db connect"); // הודעה על התחברות מוצלחת
}
