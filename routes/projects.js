const express = require('express');
const router = express.Router();
const Project = require('../models/Project');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { requireAdmin } = require('../lib/auth');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

// Valide l'id avant d'interroger MongoDB (évite des erreurs 500 sur un id mal formé).
router.param('id', (req, res, next, id) => {
  if (!isValidId(id)) return res.status(400).json({ error: 'Identifiant invalide' });
  next();
});

// Configuration multer
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'uploads/');
  },
  filename: (req, file, cb) => {
    // Nom de fichier généré : on n'utilise jamais le nom fourni par le client.
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^a-z.]/g, '');
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
  }
});

const upload = multer({ 
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const filetypes = /jpeg|jpg|png|gif|webp/;
    const extname = filetypes.test(path.extname(file.originalname).toLowerCase());
    const mimetype = filetypes.test(file.mimetype);
    
    if (mimetype && extname) {
      return cb(null, true);
    }
    cb(new Error('Type de fichier non supporté'));
  }
});

// GET tous les projets actifs
router.get('/', async (req, res) => {
  try {
    const projects = await Project.find({ actif: true }).sort({ dateCreation: -1 });
    res.json(projects);
  } catch (error) {
    console.error('Erreur lors de la récupération des projets:', error);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// GET un projet par ID
router.get('/:id', async (req, res) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) {
      return res.status(404).json({ error: 'Projet non trouvé' });
    }
    res.json(project);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// POST créer un projet
router.post('/', requireAdmin, upload.array('images', 5), async (req, res) => {
  try {
    const { nom, description, objectifSolde, dateFin } = req.body;

    const images = req.files ? req.files.map(file => ({
      url: `/uploads/${file.filename}`,
      publicId: file.filename
    })) : [];

    const project = new Project({
      nom,
      description,
      objectifSolde: objectifSolde !== undefined && objectifSolde !== '' ? Number(objectifSolde) : undefined,
      images,
      limit: false,
      dateFin: dateFin || null
    });

    await project.save();
    res.status(201).json(project);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// PUT mettre à jour un projet
router.put('/:id', requireAdmin, upload.array('images', 5), async (req, res) => {
  try {
    const { nom, description, objectifSolde, actif, dateFin } = req.body;

    // Mise à jour partielle : on ne touche qu'aux champs réellement envoyés.
    const updateData = {};
    if (nom !== undefined) updateData.nom = nom;
    if (description !== undefined) updateData.description = description;
    if (objectifSolde !== undefined && objectifSolde !== '') {
      const objectif = Number(objectifSolde);
      if (!Number.isFinite(objectif)) return res.status(400).json({ error: 'Objectif invalide' });
      updateData.objectifSolde = objectif;
    }
    if (actif !== undefined) updateData.actif = actif === true || actif === 'true';
    if (dateFin !== undefined) updateData.dateFin = dateFin || null;

    if (req.files && req.files.length > 0) {
      updateData.images = req.files.map(file => ({
        url: `/uploads/${file.filename}`,
        publicId: file.filename
      }));
    }

    const project = await Project.findByIdAndUpdate(
      req.params.id,
      updateData,
      { new: true, runValidators: true }
    );

    if (!project) {
      return res.status(404).json({ error: 'Projet non trouvé' });
    }

    res.json(project);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// DELETE désactiver un projet
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const project = await Project.findByIdAndUpdate(
      req.params.id,
      { actif: false },
      { new: true }
    );

    if (!project) {
      return res.status(404).json({ error: 'Projet non trouvé' });
    }

    res.json({ message: 'Projet désactivé', project });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// GET statistiques d'un projet
router.get('/:id/stats', async (req, res) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) {
      return res.status(404).json({ error: 'Projet non trouvé' });
    }

    const Donation = require('../models/Donation');
    const donations = await Donation.find({ 
      projet: req.params.id,
      statut: 'reussi'
    });

    res.json({
      projet: project.nom,
      objectif: project.objectifSolde,
      collecte: project.soldeActuel,
      pourcentage: project.pourcentage,
      nombreDons: donations.length,
      donMoyen: donations.length > 0 
        ? donations.reduce((sum, d) => sum + d.montant, 0) / donations.length 
        : 0
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

module.exports = router;