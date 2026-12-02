const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const Party = require('../models/master/Party');
const User = require('../models/User');
const { buildPartyLedger } = require('./reportController');
const { streamPartyLedgerPdf } = require('../utils/partyLedgerPdf');

// Share links use their own secret so a link token can never be used as a login token.
const SHARE_SECRET = `${process.env.JWT_SECRET || 'your_jwt_secret'}:party-ledger-share`;
const SHARE_LINK_TTL = '90d';
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const cleanDate = (value) => {
  const text = String(value || '').trim();
  return DATE_PATTERN.test(text) ? text : '';
};

const startOfDay = (value) => {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day, 0, 0, 0, 0);
};

const safeFileName = (value) => String(value || 'party').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 60) || 'party';

const sendLedgerPdf = async (res, { userId, partyId, fromDate, toDate, disposition = 'inline' }) => {
  const [party, user] = await Promise.all([
    Party.findOne({ _id: partyId, userId }).select('name mobile address state pincode').lean(),
    User.findById(userId).select('companyName email phone address gstNumber bankDetails').lean()
  ]);

  if (!party || !user) {
    return res.status(404).json({ success: false, message: 'Ledger not found' });
  }

  // Load everything up to the end date, then carry the balance before the
  // start date forward so the statement opens with the correct balance.
  const fullLedger = await buildPartyLedger({ userId, partyId, toDate: toDate || undefined });
  const periodStart = fromDate ? startOfDay(fromDate) : null;

  let openingBalance = 0;
  const entries = [];
  fullLedger.forEach((entry) => {
    const entryTime = new Date(entry.date).getTime() || 0;
    if (periodStart && entryTime < periodStart.getTime()) {
      openingBalance += Number(entry.impact || 0);
    } else {
      entries.push(entry);
    }
  });

  const fileName = `Ledger-${safeFileName(party.name)}.pdf`;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${disposition}; filename="${fileName}"`);
  res.setHeader('Cache-Control', 'no-store');

  await streamPartyLedgerPdf(res, {
    user,
    party,
    entries,
    openingBalance,
    fromDate,
    toDate
  });
  return undefined;
};

const readParams = (query = {}) => ({
  partyId: String(query.partyId || '').trim(),
  fromDate: cleanDate(query.fromDate),
  toDate: cleanDate(query.toDate)
});

// GET /api/reports/party-ledger-pdf?partyId=&fromDate=&toDate=&download=1  (logged-in user)
exports.getPartyLedgerPdf = async (req, res) => {
  try {
    const { partyId, fromDate, toDate } = readParams(req.query);
    if (!mongoose.isValidObjectId(partyId)) {
      return res.status(400).json({ success: false, message: 'Invalid partyId' });
    }

    return await sendLedgerPdf(res, {
      userId: req.userId,
      partyId,
      fromDate,
      toDate,
      disposition: req.query.download ? 'attachment' : 'inline'
    });
  } catch (error) {
    console.error('Party ledger PDF error:', error);
    if (!res.headersSent) {
      res.status(500).json({ success: false, message: error.message || 'Error generating ledger PDF' });
    }
    return undefined;
  }
};

// GET /api/reports/party-ledger-share-link?partyId=&fromDate=&toDate=  (logged-in user)
// Returns a signed token; the public PDF URL is /api/public/ledger/<token>
exports.getPartyLedgerShareLink = async (req, res) => {
  try {
    const { partyId, fromDate, toDate } = readParams(req.query);
    if (!mongoose.isValidObjectId(partyId)) {
      return res.status(400).json({ success: false, message: 'Invalid partyId' });
    }

    const party = await Party.exists({ _id: partyId, userId: req.userId });
    if (!party) {
      return res.status(404).json({ success: false, message: 'Party not found' });
    }

    const token = jwt.sign(
      { kind: 'party-ledger', uid: String(req.userId), pid: partyId, from: fromDate, to: toDate },
      SHARE_SECRET,
      { expiresIn: SHARE_LINK_TTL }
    );

    return res.status(200).json({ success: true, token, path: `/public/ledger/${token}` });
  } catch (error) {
    console.error('Party ledger share link error:', error);
    return res.status(500).json({ success: false, message: error.message || 'Error creating share link' });
  }
};

// GET /api/public/ledger/:token  (no login: opened by the customer)
exports.getPublicPartyLedgerPdf = async (req, res) => {
  let payload;
  try {
    payload = jwt.verify(String(req.params.token || '').replace(/\.pdf$/i, ''), SHARE_SECRET);
  } catch (error) {
    const expired = error.name === 'TokenExpiredError';
    return res
      .status(expired ? 410 : 404)
      .type('text/plain')
      .send(expired
        ? 'This ledger link has expired. Please ask for a new link.'
        : 'This ledger link is invalid.');
  }

  if (payload?.kind !== 'party-ledger' || !mongoose.isValidObjectId(payload.uid) || !mongoose.isValidObjectId(payload.pid)) {
    return res.status(404).type('text/plain').send('This ledger link is invalid.');
  }

  try {
    return await sendLedgerPdf(res, {
      userId: payload.uid,
      partyId: payload.pid,
      fromDate: cleanDate(payload.from),
      toDate: cleanDate(payload.to),
      disposition: 'inline'
    });
  } catch (error) {
    console.error('Public ledger PDF error:', error);
    if (!res.headersSent) {
      res.status(500).type('text/plain').send('Could not generate the ledger right now. Please try again later.');
    }
    return undefined;
  }
};
