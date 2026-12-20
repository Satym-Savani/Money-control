const express = require('express');
const router = express.Router();
const { sendOtp, verifyOtp, registerUser, sendLoginOtp, verifyLoginOtp, loginUser } = require('../controllers/authController');
const { otpRateLimiter } = require('../middleware/otpRateLimiter');

router.post('/send-otp', otpRateLimiter, sendOtp);
router.post('/verify-otp', verifyOtp);
router.post('/register', registerUser);
router.post('/login-send-otp', otpRateLimiter, sendLoginOtp);
router.post('/login-verify-otp', verifyLoginOtp);
router.post('/login', loginUser);

module.exports = router;
