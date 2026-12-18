const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const BCRYPT_HASH_REGEX = /^\$2[aby]\$\d{2}\$/;

const userSchema = new mongoose.Schema({
  username: {
    type: String,
    required: true,
    trim: true,
  },
  email: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    lowercase: true,
  },
  password: {
    type: String,
    required: true,
  },
  phone: {
    type: String,
    required: false,
    trim: true,
  },
}, {
  timestamps: true,
});

// Exclude password hash when serializing user documents to JSON
userSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.password;
    return ret;
  },
});

// Hash password with bcrypt before saving so plain-text passwords are never stored
userSchema.pre('save', async function () {
  if (!this.isModified('password') || BCRYPT_HASH_REGEX.test(this.password)) {
    return;
  }

  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

// Compare entered password against stored bcrypt hash (and transparently upgrade legacy plain-text passwords)
userSchema.methods.matchPassword = async function (enteredPassword) {
  if (!this.password) {
    return false;
  }

  if (BCRYPT_HASH_REGEX.test(this.password)) {
    return bcrypt.compare(enteredPassword, this.password);
  }

  if (enteredPassword === this.password) {
    this.markModified('password');
    await this.save();
    return true;
  }

  return false;
};

module.exports = mongoose.model('User', userSchema);
