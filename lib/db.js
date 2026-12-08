const mongoose = require('mongoose');

// Connexion MongoDB mise en cache (important en serverless sur Vercel :
// chaque invocation réutilise la même connexion au lieu d'en ouvrir une nouvelle).
let connectionPromise = null;

function connectDB() {
  if (mongoose.connection.readyState === 1) return Promise.resolve(mongoose.connection);
  if (!connectionPromise) {
    if (!process.env.MONGODB_URI) {
      return Promise.reject(new Error('MONGODB_URI manquant'));
    }
    connectionPromise = mongoose
      .connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 })
      .then((m) => {
        console.log('MongoDB connecté');
        return m.connection;
      })
      .catch((err) => {
        connectionPromise = null; // permet une nouvelle tentative à la prochaine requête
        throw err;
      });
  }
  return connectionPromise;
}

module.exports = { connectDB };
