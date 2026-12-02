const express = require('express');
const { getPublicPartyLedgerPdf } = require('../controllers/ledgerPdfController');

// Routes that customers open from a shared link, without logging in.
const router = express.Router();

router.get('/ledger/:token', getPublicPartyLedgerPdf);

module.exports = router;
