const express = require('express');
const router = express.Router();
const { createToken, safeEqual } = require('../lib/auth');

// Limiteur simple en mémoire contre le brute-force du mot de passe admin.
// (En serverless il est remis à zéro à chaque démarrage à froid, c'est un garde-fou minimal.)
const attempts = new Map();
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000;

function tooManyAttempts(ip) {
  const now = Date.now();
  const entry = attempts.get(ip);
  if (!entry || now - entry.first > WINDOW_MS) {
    attempts.set(ip, { count: 0, first: now });
    return false;
  }
  return entry.count >= MAX_ATTEMPTS;
}

// POST /api/auth/login  { password } -> { token, expiresIn }
router.post('/login', (req, res) => {
  const ip = req.ip || req.headers['x-forwarded-for'] || 'inconnu';
  if (tooManyAttempts(ip)) {
    return res.status(429).json({ error: 'Trop de tentatives, réessayez plus tard' });
  }

  const expected = process.env.ADMIN_PASSWORD;
  if (!expected || expected.length < 12) {
    return res.status(500).json({ error: 'Authentification non configurée sur le serveur' });
  }

  const { password } = req.body || {};
  if (typeof password !== 'string' || !safeEqual(password, expected)) {
    attempts.get(ip).count += 1;
    return res.status(401).json({ error: 'Mot de passe incorrect' });
  }

  attempts.delete(ip);
  try {
    return res.json(createToken());
  } catch (err) {
    console.error('Erreur création token:', err.message);
    return res.status(500).json({ error: 'Authentification non configurée sur le serveur' });
  }
});

module.exports = router;
