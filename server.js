require('dotenv').config();
const express = require('express');
const path = require('path');
const mongoose = require('mongoose');
const { connectDB } = require('./lib/db');

const app = express();
const isProd = process.env.NODE_ENV === 'production';

app.disable('x-powered-by');
app.set('trust proxy', 1); // Vercel est derrière un proxy (IP réelle pour le limiteur de login)

// En-têtes de sécurité de base
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// CORS : seulement les origines autorisées (FRONTEND_URL + ALLOWED_ORIGINS, séparées par des virgules).
const allowedOrigins = new Set(
  [process.env.FRONTEND_URL, ...(process.env.ALLOWED_ORIGINS || '').split(',')]
    .map((o) => (o || '').trim().replace(/\/$/, ''))
    .filter(Boolean)
);
if (!isProd) {
  ['http://localhost:5173', 'http://localhost:3000', 'http://localhost:8080'].forEach((o) => allowedOrigins.add(o));
}

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(origin && allowedOrigins.has(origin) ? 204 : 403);
  next();
});

// Le corps brut est conservé pour vérifier la signature du webhook NabooPay.
app.use(express.json({
  limit: '100kb',
  verify: (req, res, buf) => { req.rawBody = buf; },
}));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));

// Fichiers statiques (images uploadées)
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), { dotfiles: 'deny', index: false }));

// Santé (sans connexion à la base)
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    mongodb: mongoose.connection.readyState === 1 ? 'connecté' : 'déconnecté',
    timestamp: new Date().toISOString(),
  });
});

// Connexion admin (n'a pas besoin de la base)
app.use('/api/auth', require('./routes/auth'));

// Connexion MongoDB (mise en cache) avant les routes API
app.use('/api', async (req, res, next) => {
  try {
    await connectDB();
    next();
  } catch (err) {
    console.error('Erreur MongoDB:', err.message);
    res.status(503).json({ error: 'Base de données indisponible' });
  }
});

app.use('/api/projects', require('./routes/projects'));
app.use('/api/donations', require('./routes/donations'));

app.get('/', (req, res) => res.json({ message: 'API DNI', status: 'ok' }));

// 404
app.use((req, res) => res.status(404).json({ error: 'Route non trouvée' }));

// Erreurs (ex. fichier refusé par multer) : pas de détails techniques en production
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  const status = err.status || (err.name === 'MulterError' || /fichier/i.test(err.message) ? 400 : 500);
  res.status(status).json({
    error: status === 500 ? 'Erreur serveur' : err.message,
    ...(isProd || status !== 500 ? {} : { message: err.message }),
  });
});

module.exports = app;

// Lancement local : `npm run dev` ou `npm start` (sur Vercel, c'est api/index.js qui est utilisé)
if (require.main === module) {
  const PORT = process.env.PORT || 5000;
  app.listen(PORT, () => console.log(`Serveur démarré sur http://localhost:${PORT}`));
}
