const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Otp = require('../models/Otp');
const sendOtpEmail = require('../utils/sendEmail');
const { recordOtpRequest, clearOtpRateLimit } = require('../middleware/otpRateLimiter');

// Simple email regex validation
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Generate JWT token
const generateToken = (id) => {
  return jwt.sign({ id }, process.env.JWT_SECRET || 'secret123', {
    expiresIn: '30d',
  });
};

// Shared helper to verify and consume a 6-digit OTP for a given purpose
const verifyAndConsumeOtp = async (email, otp, purpose) => {
  const query =
    purpose === 'register'
      ? { email, $or: [{ purpose: 'register' }, { purpose: { $exists: false } }] }
      : { email, purpose };

  const record = await Otp.findOne(query);
  if (!record) {
    return { ok: false, status: 400, message: 'Code expired. Request a new one.' };
  }

  if (record.attempts >= 5) {
    await record.deleteOne();
    return { ok: false, status: 429, message: 'Too many attempts. Request a new code.' };
  }

  const valid = await bcrypt.compare(String(otp).trim(), record.otpHash);
  if (!valid) {
    record.attempts += 1;
    await record.save();
    const remaining = 5 - record.attempts;
    return {
      ok: false,
      status: 400,
      message: remaining > 0 ? `Invalid code. ${remaining} attempts remaining.` : 'Invalid code.',
    };
  }

  await record.deleteOne();
  return { ok: true };
};

// @desc    Send registration verification OTP via Email
// @route   POST /api/auth/send-otp
// @access  Public
const sendOtp = async (req, res) => {
  try {
    const email = req.body.email?.toLowerCase().trim();

    if (!email) {
      return res.status(400).json({ success: false, message: 'Email required' });
    }

    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ success: false, message: 'Invalid email address format' });
    }

    // Check if user already exists
    const userExists = await User.findOne({ email });
    if (userExists) {
      return res.status(400).json({
        success: false,
        message: 'A user is already registered with this email address.',
      });
    }

    // Generate 6-digit numeric OTP and bcrypt hash
    const otp = crypto.randomInt(100000, 1000000).toString();
    const otpHash = await bcrypt.hash(otp, 10);

    // Remove old registration OTPs for this email and create new one
    await Otp.deleteMany({ email, $or: [{ purpose: 'register' }, { purpose: { $exists: false } }] });
    await Otp.create({ email, purpose: 'register', otpHash });

    // Send email via Gmail transporter
    await sendOtpEmail(email, otp, 'register');

    return res.json({
      success: true,
      message: 'Verification code sent to your email',
    });
  } catch (err) {
    console.error('[AUTH SYSTEM] Could not send OTP email:', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Could not send verification email. Please try again.',
    });
  }
};

// @desc    Verify OTP & Register user
// @route   POST /api/auth/verify-otp (and POST /api/auth/register)
// @access  Public
const verifyOtp = async (req, res) => {
  try {
    const email = req.body.email?.toLowerCase().trim();
    const { otp, username, password, phone } = req.body;

    if (!email || !otp) {
      return res.status(400).json({ success: false, message: 'Email and verification code are required' });
    }

    const verification = await verifyAndConsumeOtp(email, otp, 'register');
    if (!verification.ok) {
      return res.status(verification.status).json({
        success: false,
        message: verification.message,
      });
    }

    // If registration details are provided, create user and return JWT
    if (password) {
      const userExists = await User.findOne({ email });
      if (userExists) {
        return res.status(400).json({ success: false, message: 'A user is already registered with this email address.' });
      }

      const user = await User.create({
        username: username ? username.trim() : email.split('@')[0],
        email,
        password,
        phone: phone && typeof phone === 'string' && phone.trim() ? phone.trim() : undefined,
      });

      console.log(`[AUTH SYSTEM] User registered successfully: ${email}`);

      return res.status(201).json({
        success: true,
        _id: user._id,
        username: user.username,
        email: user.email,
        phone: user.phone,
        token: generateToken(user._id),
        message: 'Email verified & registered successfully',
      });
    }

    return res.json({ success: true, message: 'Email verified' });
  } catch (err) {
    console.error('[AUTH SYSTEM] Verify OTP error:', err);
    return res.status(500).json({ success: false, message: err.message || 'Server error' });
  }
};

// @desc    Validate credentials & send login verification OTP via Email
// @route   POST /api/auth/login-send-otp
// @access  Public
const sendLoginOtp = async (req, res) => {
  try {
    const email = req.body.email?.toLowerCase().trim();
    const { password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email and password are required.' });
    }

    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ success: false, message: 'Invalid email address format' });
    }

    const user = await User.findOne({ email });
    if (!user || !(await user.matchPassword(password))) {
      return res.status(401).json({ success: false, message: 'Invalid email or password.' });
    }

    // Generate 6-digit numeric OTP and bcrypt hash
    const otp = crypto.randomInt(100000, 1000000).toString();
    const otpHash = await bcrypt.hash(otp, 10);

    // Replace any previous login OTP for this email
    await Otp.deleteMany({ email, purpose: 'login' });
    await Otp.create({ email, purpose: 'login', otpHash });

    // Send login OTP email
    await sendOtpEmail(email, otp, 'login');
    await recordOtpRequest(email, req.ip);

    return res.json({
      success: true,
      otpRequired: true,
      message: 'Login verification code sent to your email.',
    });
  } catch (err) {
    console.error('[AUTH SYSTEM] Could not send login OTP email:', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Could not send verification email. Please try again.',
    });
  }
};

// @desc    Verify login OTP & return JWT token
// @route   POST /api/auth/login-verify-otp
// @access  Public
const verifyLoginOtp = async (req, res) => {
  try {
    const email = req.body.email?.toLowerCase().trim();
    const { password, otp } = req.body;

    if (!email || !password || !otp) {
      return res.status(400).json({
        success: false,
        message: 'Email, password, and verification code are required.',
      });
    }

    const user = await User.findOne({ email });
    if (!user || !(await user.matchPassword(password))) {
      return res.status(401).json({ success: false, message: 'Invalid email or password.' });
    }

    const verification = await verifyAndConsumeOtp(email, otp, 'login');
    if (!verification.ok) {
      return res.status(verification.status).json({
        success: false,
        message: verification.message,
      });
    }

    await clearOtpRateLimit(email);

    console.log(`[AUTH SYSTEM] User logged in with OTP: ${email}`);

    return res.json({
      success: true,
      _id: user._id,
      username: user.username,
      email: user.email,
      phone: user.phone,
      token: generateToken(user._id),
    });
  } catch (error) {
    console.error('[AUTH SYSTEM] Login OTP verification error:', error.message);
    return res.status(500).json({ success: false, message: error.message || 'Server error during login.' });
  }
};

// @desc    Auth user & get token (enforces OTP verification)
// @route   POST /api/auth/login
// @access  Public
const loginUser = async (req, res) => {
  const { email, password, otp } = req.body;

  try {
    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required.' });
    }

    if (otp) {
      return verifyLoginOtp(req, res);
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() });
    if (!user || !(await user.matchPassword(password))) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    return res.status(403).json({
      success: false,
      otpRequired: true,
      message: 'OTP verification is required to sign in.',
    });
  } catch (error) {
    console.error('[AUTH SYSTEM] Login error:', error.message);
    return res.status(500).json({ message: error.message || 'Server error during login.' });
  }
};

module.exports = {
  sendOtp,
  verifyOtp,
  registerUser: verifyOtp,
  sendLoginOtp,
  verifyLoginOtp,
  loginUser,
};
