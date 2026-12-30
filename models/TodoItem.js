const mongoose = require('mongoose');

const todoItemSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  clientId: { type: String, required: true },
  cardId: { type: String, default: '' },
  threadId: { type: String, default: '' },
  animeTitle: { type: String, required: true },
  coverImage: { type: String, default: '' },
  anilistId: { type: Number, default: null },
  mediaType: { type: String, enum: ['anime', 'manga'], default: 'anime' },
  order: { type: Number, default: 0 }
}, { timestamps: true });

todoItemSchema.index({ userId: 1, clientId: 1 }, { unique: true });

module.exports = mongoose.models.TodoItem || mongoose.model('TodoItem', todoItemSchema);
