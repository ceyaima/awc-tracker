const mongoose = require('mongoose');

const trackedCardSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  clientId: { type: String, required: true },
  threadId: { type: String, required: true },
  commentLink: { type: String, default: '' },
  title: { type: String, default: '' },
  badgeImg: { type: String, default: '' },
  status: {
    type: String,
    enum: ['planned', 'planning', 'construction', 'in progress', 'reviewing'],
    default: 'planned'
  },
  isReviewing: { type: Boolean, default: false },
  isCompletedTodo: { type: Boolean, default: false },
  hadTodos: { type: Boolean, default: false },
  challengeType: { type: String, default: 'single' },
  category: { type: String, default: 'Other' },
  mediaType: { type: String, enum: ['anime', 'manga'], default: 'anime' },
  mode: { type: String, default: '' },
  cutOffDate: { type: String, default: '' },
  order: { type: Number, default: 0 }
}, { timestamps: true });

trackedCardSchema.index({ userId: 1, clientId: 1 }, { unique: true });

module.exports = mongoose.models.TrackedCard || mongoose.model('TrackedCard', trackedCardSchema);
