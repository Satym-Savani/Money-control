const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const connectDB = require('../config/db');
const User = require('../models/User');

const BCRYPT_HASH_REGEX = /^\$2[aby]\$\d{2}\$/;

async function migrateExistingPasswords() {
  await connectDB();

  try {
    const users = await User.find({});
    let updatedCount = 0;

    for (const user of users) {
      if (user.password && !BCRYPT_HASH_REGEX.test(user.password)) {
        user.markModified('password');
        await user.save();
        updatedCount += 1;
      }
    }

    console.log(`Checked ${users.length} user(s); hashed ${updatedCount} plain-text password(s).`);
  } finally {
    await mongoose.connection.close();
  }
}

migrateExistingPasswords().catch((err) => {
  console.error('Failed to hash existing passwords:', err);
  process.exit(1);
});
