const crypto = require('crypto');

// Vérifie la signature d'un webhook NabooPay :
// en-tête X-Signature = HMAC-SHA256 (hex) du corps brut, avec la clé secrète du webhook.
function verifyWebhookSignature(rawBody, signature) {
  const secret = process.env.NABOO_WEBHOOK_SECRET;
  if (!secret) throw new Error('NABOO_WEBHOOK_SECRET manquant');
  if (!rawBody || typeof signature !== 'string') return false;

  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature.trim().toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Récupère l'état réel d'une transaction directement chez NabooPay.
// URL configurable : NABOO_TRANSACTION_URL avec {order_id} comme marqueur.
async function fetchTransaction(orderId) {
  const template =
    process.env.NABOO_TRANSACTION_URL || 'https://api.naboopay.com/api/v2/transactions/{order_id}';
  const url = template.replace('{order_id}', encodeURIComponent(orderId));

  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${process.env.NABOO_TOKEN}`,
    },
  });
  if (!response.ok) {
    throw new Error(`NabooPay a répondu ${response.status}`);
  }
  return response.json();
}

// Statut NabooPay -> statut interne du don
function mapStatus(nabooStatus) {
  switch (String(nabooStatus || '').toLowerCase()) {
    case 'paid':
    case 'paid_and_blocked':
      return 'reussi';
    case 'cancelled':
    case 'canceled':
      return 'annule';
    case 'refunded':
      return 'annule';
    case 'failed':
    case 'error':
      return 'echoue';
    default:
      return 'en_attente';
  }
}

module.exports = { verifyWebhookSignature, fetchTransaction, mapStatus };
