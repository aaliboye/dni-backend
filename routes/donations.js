const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Donation = require('../models/Donation');
const Project = require('../models/Project');
const { requireAdmin, isAdmin } = require('../lib/auth');
const { verifyWebhookSignature, fetchTransaction, mapStatus } = require('../lib/naboo');

const MAX_MONTANT = Number(process.env.MAX_DONATION_AMOUNT) || 50000000; // 50 M FCFA

const isValidId = (id) => typeof id === 'string' && mongoose.Types.ObjectId.isValid(id);
const cleanStr = (v, max = 120) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);

// Vue publique d'un don : jamais les coordonnées du donateur.
function publicView(donation) {
  return {
    _id: donation._id,
    montant: donation.montant,
    typeDon: donation.typeDon,
    statut: donation.statut,
    projet: donation.projet && donation.projet.nom
      ? { _id: donation.projet._id, nom: donation.projet.nom }
      : donation.projet,
    dateCreation: donation.dateCreation,
  };
}

// Confirme un don de façon atomique : le projet n'est crédité qu'une seule fois,
// même si le webhook et la page de succès arrivent en même temps.
async function confirmDonation(donation, paidAmount) {
  if (paidAmount !== undefined && Number(paidAmount) < donation.montant) {
    console.error(`Montant payé (${paidAmount}) inférieur au don ${donation._id} (${donation.montant})`);
    return { credited: false, donation };
  }

  const updated = await Donation.findOneAndUpdate(
    { _id: donation._id, statut: { $ne: 'reussi' } },
    { $set: { statut: 'reussi' } },
    { new: true }
  );
  if (!updated) {
    return { credited: false, donation: await Donation.findById(donation._id) };
  }

  await Project.updateOne({ _id: updated.projet }, { $inc: { soldeActuel: updated.montant } });
  return { credited: true, donation: updated };
}

// Applique un statut NabooPay à un don (sans jamais revenir en arrière sur un don réussi).
async function applyNabooStatus(donation, nabooStatus, paidAmount) {
  const statut = mapStatus(nabooStatus);
  if (statut === 'reussi') return (await confirmDonation(donation, paidAmount)).donation;
  if (statut !== 'en_attente' && donation.statut !== 'reussi') {
    const updated = await Donation.findOneAndUpdate(
      { _id: donation._id, statut: { $ne: 'reussi' } },
      { $set: { statut } },
      { new: true }
    );
    return updated || (await Donation.findById(donation._id));
  }
  return donation;
}

// POST créer un don (public)
router.post('/create', async (req, res) => {
  try {
    const { projetId, typeDon, donateur } = req.body || {};
    const montant = Number(req.body && req.body.montant);

    if (!isValidId(projetId) || !Number.isFinite(montant) || montant <= 0 || montant > MAX_MONTANT) {
      return res.status(400).json({ error: 'Projet ID et montant valide requis' });
    }

    const project = await Project.findById(projetId);
    if (!project) return res.status(404).json({ error: 'Projet non trouvé' });
    if (!project.actif) return res.status(400).json({ error: "Ce projet n'accepte plus de dons" });

    const donation = new Donation({
      projet: projetId,
      montant: Math.round(montant),
      typeDon: cleanStr(typeDon, 50) || 'Don',
      donateur: {
        nom: cleanStr(donateur && donateur.nom),
        email: cleanStr(donateur && donateur.email),
        telephone: cleanStr(donateur && donateur.telephone, 30),
      },
    });
    await donation.save();

    const nabooResponse = await fetch(`${process.env.NABOO_API_URL}/transaction/create-transaction`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${process.env.NABOO_TOKEN}`,
      },
      body: JSON.stringify({
        method_of_payment: ['WAVE', 'ORANGE_MONEY', 'BANK'],
        products: [{
          name: project.nom,
          category: donation.typeDon,
          amount: donation.montant,
          quantity: 1,
          description: `Don pour ${project.nom}`,
        }],
        success_url: `${process.env.SUCCESS_URL}?status=success&donationId=${donation._id}`,
        error_url: `${process.env.ERROR_URL}?status=error&donationId=${donation._id}`,
        fees_customer_side: true,
        is_escrow: false,
        is_merchant: false,
      }),
    });

    if (!nabooResponse.ok) {
      console.error('Erreur NabooPay:', nabooResponse.status, await nabooResponse.text());
      donation.statut = 'echoue';
      await donation.save();
      // Les détails de l'erreur NabooPay restent dans les logs serveur.
      return res.status(502).json({ error: "Erreur lors de l'initialisation du paiement" });
    }

    const nabooResult = await nabooResponse.json();
    donation.transactionId = nabooResult.order_id || nabooResult.transaction_id || nabooResult.id;
    donation.checkoutUrl = nabooResult.checkout_url;
    await donation.save();

    res.status(201).json({
      success: true,
      donation: publicView(donation),
      checkoutUrl: nabooResult.checkout_url,
    });
  } catch (error) {
    console.error('Erreur création don:', error);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// POST webhook NabooPay (source de vérité) : signature HMAC obligatoire.
// À configurer dans le tableau de bord NabooPay : https://<api>/api/donations/webhook
router.post('/webhook', async (req, res) => {
  try {
    let valid = false;
    try {
      valid = verifyWebhookSignature(req.rawBody, req.headers['x-signature']);
    } catch (err) {
      console.error('Webhook non configuré:', err.message);
      return res.status(500).json({ error: 'Webhook non configuré' });
    }
    if (!valid) return res.status(401).json({ error: 'Signature invalide' });

    const body = req.body || {};
    const orderId = body.order_id || body.transaction_id || body.id;
    if (!orderId) return res.status(400).json({ error: 'order_id manquant' });

    const donation = await Donation.findOne({ transactionId: String(orderId) });
    if (!donation) {
      console.warn('Webhook pour une transaction inconnue:', orderId);
      return res.json({ received: true }); // 200 pour éviter les relances inutiles
    }

    await applyNabooStatus(donation, body.transaction_status || body.status, body.amount);
    res.json({ received: true });
  } catch (error) {
    console.error('Erreur webhook:', error);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// POST callback (appelé par la page de succès du site).
// Le statut envoyé par le navigateur n'est PLUS pris en compte : on vérifie auprès de NabooPay.
router.post('/callback', async (req, res) => {
  try {
    const { donationId } = req.body || {};
    if (!isValidId(donationId)) return res.status(400).json({ error: 'Paramètres invalides' });

    let donation = await Donation.findById(donationId);
    if (!donation) return res.status(404).json({ error: 'Don non trouvé' });

    if (donation.statut !== 'reussi' && donation.transactionId) {
      try {
        const tx = await fetchTransaction(donation.transactionId);
        donation = await applyNabooStatus(donation, tx.transaction_status || tx.status, tx.amount);
      } catch (err) {
        // Si NabooPay ne répond pas, le webhook confirmera le paiement plus tard.
        console.error('Vérification NabooPay impossible:', err.message);
      }
    }

    await donation.populate('projet', 'nom');
    return res.json({
      success: donation.statut === 'reussi',
      donation: publicView(donation),
      message: donation.statut === 'reussi'
        ? 'Don confirmé'
        : donation.statut === 'en_attente'
          ? 'Paiement en cours de vérification'
          : 'Paiement échoué',
    });
  } catch (error) {
    console.error('Erreur callback:', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
});

// GET stats globales (public, uniquement des agrégats)
// Déclarée AVANT /:id, sinon "stats" serait pris pour un identifiant.
router.get('/stats/global', async (req, res) => {
  try {
    const [agg] = await Donation.aggregate([
      { $match: { statut: 'reussi' } },
      { $group: { _id: null, total: { $sum: '$montant' }, count: { $sum: 1 } } },
    ]);
    const total = agg ? agg.total : 0;
    const count = agg ? agg.count : 0;
    res.json({ nombreDons: count, montantTotal: total, donMoyen: count > 0 ? total / count : 0 });
  } catch (error) {
    console.error('Erreur stats:', error);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// GET tous les dons (admin : contient les coordonnées des donateurs)
router.get('/', requireAdmin, async (req, res) => {
  try {
    const filter = {};
    if (typeof req.query.projetId === 'string' && isValidId(req.query.projetId)) filter.projet = req.query.projetId;
    if (typeof req.query.statut === 'string') filter.statut = req.query.statut;

    const donations = await Donation.find(filter)
      .populate('projet', 'nom description')
      .sort({ dateCreation: -1 });
    res.json(donations);
  } catch (error) {
    console.error('Erreur liste dons:', error);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// GET un don : vue publique (statut, montant, projet), vue complète réservée à l'admin.
router.get('/:id', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Identifiant invalide' });
    const donation = await Donation.findById(req.params.id).populate('projet');
    if (!donation) return res.status(404).json({ error: 'Don non trouvé' });

    res.json(isAdmin(req) ? donation : publicView(donation));
  } catch (error) {
    console.error('Erreur don:', error);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

module.exports = router;
