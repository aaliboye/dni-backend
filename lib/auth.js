const crypto = require('crypto');

// Token admin signé HMAC-SHA256 (format : payloadBase64url.signatureBase64url).
// Pas de dépendance externe : on utilise le module crypto de Node.

const TOKEN_TTL_SECONDS = Number(process.env.ADMIN_TOKEN_TTL_SECONDS) || 8 * 60 * 60; // 8 h

function getSecret() {
  const secret = process.env.ADMIN_TOKEN_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('ADMIN_TOKEN_SECRET manquant ou trop court (32 caractères minimum)');
  }
  return secret;
}

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

function sign(data) {
  return crypto.createHmac('sha256', getSecret()).update(data).digest('base64url');
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) {
    // comparaison factice pour garder un temps constant
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function createToken() {
  const now = Math.floor(Date.now() / 1000);
  const payload = b64url(JSON.stringify({ role: 'admin', iat: now, exp: now + TOKEN_TTL_SECONDS }));
  return { token: `${payload}.${sign(payload)}`, expiresIn: TOKEN_TTL_SECONDS };
}

function verifyToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature || !safeEqual(sign(payload), signature)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.role !== 'admin' || !data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}

function getBearer(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
}

function isAdmin(req) {
  try {
    return Boolean(verifyToken(getBearer(req)));
  } catch {
    return false;
  }
}

// Middleware : bloque la requête si le token admin est absent ou invalide.
function requireAdmin(req, res, next) {
  let data = null;
  try {
    data = verifyToken(getBearer(req));
  } catch (err) {
    console.error('Configuration auth invalide:', err.message);
    return res.status(500).json({ error: 'Authentification non configurée sur le serveur' });
  }
  if (!data) return res.status(401).json({ error: 'Authentification requise' });
  req.admin = data;
  next();
}

module.exports = { createToken, verifyToken, requireAdmin, isAdmin, safeEqual };
