const mongoose = require('mongoose');

const appConfigSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true, index: true },
  value: { type: String, required: true }
}, { timestamps: true });

module.exports = mongoose.models.AppConfig || mongoose.model('AppConfig', appConfigSchema);
