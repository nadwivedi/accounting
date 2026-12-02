const express = require('express');
const router = express.Router();
const {
  getOutstandingReport,
  getPartyLedger,
  getPartyLedgerEntryDetail,
  getStockLedger,
  getDayBookReport,
  getFYReport
} = require('../controllers/reportController');
const { getPartyLedgerPdf, getPartyLedgerShareLink } = require('../controllers/ledgerPdfController');
const auth = require('../middleware/auth');

router.use(auth);

router.get('/outstanding', getOutstandingReport);
router.get('/party-ledger', getPartyLedger);
router.get('/party-ledger-entry-detail', getPartyLedgerEntryDetail);
router.get('/party-ledger-pdf', getPartyLedgerPdf);
router.get('/party-ledger-share-link', getPartyLedgerShareLink);
router.get('/stock-ledger', getStockLedger);
router.get('/day-book', getDayBookReport);
router.get('/fy-report', getFYReport);

module.exports = router;
