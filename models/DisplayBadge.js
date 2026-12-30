const mongoose = require('mongoose');

const displayBadgeSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  clientId: { type: String, required: true },
  threadId: { type: String, required: true },
  commentLink: { type: String, default: '' },
  title: { type: String, default: '' },
  imgSrc: { type: String, default: '' },
  category: { type: String, default: 'Other' },
  mediaType: { type: String, enum: ['anime', 'manga'], default: 'anime' },
  order: { type: Number, default: 0 }
}, { timestamps: true });

displayBadgeSchema.index({ userId: 1, clientId: 1 }, { unique: true });

module.exports = mongoose.models.DisplayBadge || mongoose.model('DisplayBadge', displayBadgeSchema);
