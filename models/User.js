const mongoose = require('mongoose');

const noteSchema = new mongoose.Schema({
  id: { type: String, required: true },
  title: { type: String, default: 'Note 1' },
  content: { type: String, default: '' }
}, { _id: false });

const userSchema = new mongoose.Schema({
  username: { type: String, required: true, trim: true },
  usernameLower: { type: String, required: true, unique: true, index: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true, select: false },
  profile: {
    place: { type: String, default: '#---' },
    rank: { type: String, default: 'Rank' },
    points: { type: String, default: '0 pts' }
  },
  notes: {
    type: [noteSchema],
    default: () => [{ id: 'note-1', title: 'Note 1', content: '' }]
  },
  activeNoteId: { type: String, default: 'note-1' }
}, { timestamps: true });

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
