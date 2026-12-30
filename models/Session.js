const mongoose = require('mongoose');

const sessionSchema = new mongoose.Schema({
  sid: { type: String, required: true, unique: true, index: true },
  data: { type: String, required: true },
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } }
});

module.exports = mongoose.models.Session || mongoose.model('Session', sessionSchema);
