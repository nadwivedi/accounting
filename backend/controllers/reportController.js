const mongoose = require('mongoose');
const Sale = require('../models/voucher/Sales');
const Purchase = require('../models/voucher/Purchase');
const PurchaseReturn = require('../models/voucher/PurchaseReturn');
const SaleReturn = require('../models/voucher/SaleReturn');
const Payment = require('../models/voucher/Payment');
const Receipt = require('../models/voucher/Receipt');
const Expense = require('../models/voucher/Expense');
const SaleDiscount = require('../models/voucher/SaleDiscount');
const PurchaseDiscount = require('../models/voucher/PurchaseDiscount');
const Product = require('../models/master/Stock');
const Party = require('../models/master/Party');

const toNumber = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const parseBoundaryDate = (value, boundary = 'start') => {
  if (!value) return null;

  const parsedDate = new Date(value);
  if (Number.isNaN(parsedDate.getTime())) return null;

  const normalizedValue = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalizedValue)) {
    if (boundary === 'end') {
      parsedDate.setHours(23, 59, 59, 999);
    } else {
      parsedDate.setHours(0, 0, 0, 0);
    }
  }

  return parsedDate;
};

const withDateFilters = (filter, dateField, fromDate, toDate) => {
  if (!fromDate && !toDate) return;
  filter[dateField] = {};
  const parsedFromDate = parseBoundaryDate(fromDate, 'start');
  const parsedToDate = parseBoundaryDate(toDate, 'end');
  if (parsedFromDate) filter[dateField].$gte = parsedFromDate;
  if (parsedToDate) filter[dateField].$lte = parsedToDate;
  if (Object.keys(filter[dateField]).length === 0) {
    delete filter[dateField];
  }
};

const getRawPartyId = (party) => {
  if (!party) return null;
  if (typeof party === 'object' && party !== null) {
    return party._id || null;
  }
  return party;
};

const getPartyLabel = (partyId, fallback = 'Account') => {
  if (!partyId) return '-';
  const suffix = String(partyId).slice(-6).toUpperCase();
  return `${fallback} ${suffix}`;
};

const getTotalQuantity = (items = []) => items.reduce(
  (sum, item) => sum + toNumber(item.quantity),
  0
);

const getItemSummary = (items = []) => {
  if (!Array.isArray(items) || items.length === 0) return '';

  return items.map((item) => {
    const itemName = String(item.productName || item.product?.name || 'Item').trim() || 'Item';
    const qty = toNumber(item.quantity);
    const rate = toNumber(item.unitPrice);
    return `${itemName} x${qty}@${rate}`;
  }).join('  ');
};

const getDetailedItems = (items = []) => {
  if (!Array.isArray(items)) return [];

  return items.map((item, index) => ({
    id: String(item._id || item.purchaseItemId || item.saleItemId || index),
    productName: String(item.productName || item.product?.name || 'Item').trim() || 'Item',
    quantity: toNumber(item.quantity),
    unitPrice: toNumber(item.unitPrice),
    total: toNumber(item.total),
    unit: String(item.unit || item.product?.unit || '').trim()
  }));
};

const getPartyNameMap = async (userId, partyIds = []) => {
  const uniqueIds = [...new Set(
    partyIds
      .filter(Boolean)
      .map((partyId) => String(partyId))
  )];

  if (uniqueIds.length === 0) {
    return new Map();
  }

  const parties = await Party.find({
    userId,
    _id: { $in: uniqueIds }
  }).select('name');

  return new Map(
    parties.map((party) => [String(party._id), String(party.name || '').trim() || 'Party'])
  );
};

const buildPurchasePaymentMap = (payments) => {
  const map = new Map();

  payments
    .filter((payment) => payment.refType === 'purchase' && payment.refId)
    .forEach((payment) => {
      const key = String(payment.refId);
      map.set(key, (map.get(key) || 0) + toNumber(payment.amount));
    });

  return map;
};

const buildSaleReceiptMap = (receipts) => {
  const map = new Map();

  receipts
    .filter((receipt) => receipt.refType === 'sale' && receipt.refId)
    .forEach((receipt) => {
      const key = String(receipt.refId);
      map.set(key, (map.get(key) || 0) + toNumber(receipt.amount));
    });

  return map;
};

const buildSaleDiscountMap = (saleDiscounts) => {
  const map = new Map();

  saleDiscounts
    .filter((entry) => entry.sale)
    .forEach((entry) => {
      const key = String(entry.sale);
      map.set(key, (map.get(key) || 0) + toNumber(entry.amount));
    });

  return map;
};

const buildPurchaseDiscountMap = (purchaseDiscounts) => {
  const map = new Map();

  purchaseDiscounts
    .filter((entry) => entry.purchase)
    .forEach((entry) => {
      const key = String(entry.purchase);
      map.set(key, (map.get(key) || 0) + toNumber(entry.amount));
    });

  return map;
};

exports.getOutstandingReport = async (req, res) => {
  try {
    const userId = req.userId;

    const [sales, purchases, payments, receipts, saleDiscounts, purchaseDiscounts] = await Promise.all([
      Sale.find({ userId }).select('party customerName totalAmount paidAmount type saleDate invoiceNumber').lean(),
      Purchase.find({ userId }).select('party totalAmount paidAmount type purchaseDate supplierInvoice purchaseNumber').lean(),
      Payment.find({ userId }).select('party amount refType refId').lean(),
      Receipt.find({ userId }).select('party amount refType refId').lean(),
      SaleDiscount.find({ userId }).select('party sale amount').lean(),
      PurchaseDiscount.find({ userId }).select('party purchase amount').lean()
    ]);
    const saleReceiptMap = buildSaleReceiptMap(receipts);
    const purchasePaymentMap = buildPurchasePaymentMap(payments);
    const saleDiscountMap = buildSaleDiscountMap(saleDiscounts);
    const purchaseDiscountMap = buildPurchaseDiscountMap(purchaseDiscounts);

    const salePending = sales
      .map((sale) => {
        const partyId = getRawPartyId(sale.party);
        const receiptPaidAmount = toNumber(saleReceiptMap.get(String(sale._id)));
        const totalPaidAmount = toNumber(sale.paidAmount) + receiptPaidAmount;
        const discountAmount = toNumber(saleDiscountMap.get(String(sale._id)));
        const pending = Math.max(0, toNumber(sale.totalAmount) - totalPaidAmount - discountAmount);
        return {
          id: sale._id,
          invoiceNumber: sale.invoiceNumber,
          date: sale.saleDate,
          partyId: partyId || null,
          partyName: sale.customerName || getPartyLabel(partyId, 'Account') || 'Walk-in',
          totalAmount: toNumber(sale.totalAmount),
          paidAmount: totalPaidAmount,
          discountAmount,
          pendingAmount: pending,
          type: 'sale'
        };
      })
      .filter((row) => row.pendingAmount > 0)
      .sort((a, b) => new Date(b.date) - new Date(a.date));

    const purchasePending = purchases
      .map((purchase) => {
        const partyId = getRawPartyId(purchase.party);
        const paymentPaidAmount = toNumber(purchasePaymentMap.get(String(purchase._id)));
        const totalPaidAmount = toNumber(purchase.paidAmount) + paymentPaidAmount;
        const discountAmount = toNumber(purchaseDiscountMap.get(String(purchase._id)));
        const pending = Math.max(0, toNumber(purchase.totalAmount) - totalPaidAmount - discountAmount);
        return {
          id: purchase._id,
          supplierInvoice: purchase.supplierInvoice || purchase.invoiceNo || purchase.invoiceNumber || '-',
          date: purchase.purchaseDate,
          partyId: partyId || null,
          partyName: getPartyLabel(partyId, 'Account'),
          totalAmount: toNumber(purchase.totalAmount),
          paidAmount: totalPaidAmount,
          discountAmount,
          pendingAmount: pending,
          type: 'purchase'
        };
      })
      .filter((row) => row.pendingAmount > 0)
      .sort((a, b) => new Date(b.date) - new Date(a.date));

    const partiesList = await Party.find({ userId }).select('name openingBalance').lean();
    const partyMap = new Map();

    const ensurePartyRow = (partyId, fallbackName = 'Account') => {
      if (!partyId) return null;
      const key = String(partyId);
      if (!partyMap.has(key)) {
        partyMap.set(key, {
          partyId,
          partyName: getPartyLabel(partyId, fallbackName),
          type: 'account',
          openingBalance: 0,
          totalSales: 0,
          totalReceipts: 0,
          totalSaleDiscounts: 0,
          totalPurchases: 0,
          totalPayments: 0,
          totalPurchaseDiscounts: 0,
          receivable: 0,
          payable: 0,
          netBalance: 0
        });
      }
      return partyMap.get(key);
    };

    partiesList.forEach(party => {
      const row = ensurePartyRow(party._id, party.name);
      if (row && party.openingBalance) {
        row.partyName = party.name || row.partyName;
        row.openingBalance = toNumber(party.openingBalance);
      }
    });

    sales.forEach((sale) => {
      const partyId = getRawPartyId(sale.party);
      const row = ensurePartyRow(partyId, sale.customerName || 'Account');
      if (!row) return;
      if (sale.customerName) {
        row.partyName = sale.customerName;
      }
      // cash / cash sale → fully paid on spot, 0 receivable
      // partial / sale   → partially paid – add ONLY the unpaid balance to receivable
      // credit / credit sale → nothing paid, add full totalAmount
      const isCash = sale.type === 'cash' || sale.type === 'cash sale';
      if (!isCash) {
        // balance = totalAmount - paidAmount (always include in receivable calculations)
        const saleBalance = toNumber(sale.totalAmount) - toNumber(sale.paidAmount);
        row.totalSales += saleBalance; // can be negative for overpayments
      }
    });

    receipts.forEach((receipt) => {
      const partyId = getRawPartyId(receipt.party);
      const row = ensurePartyRow(partyId);
      if (!row) return;
      row.totalReceipts += toNumber(receipt.amount);
    });

    saleDiscounts.forEach((saleDiscount) => {
      const partyId = getRawPartyId(saleDiscount.party);
      const row = ensurePartyRow(partyId);
      if (!row) return;
      row.totalSaleDiscounts = (row.totalSaleDiscounts || 0) + toNumber(saleDiscount.amount);
    });

    purchases.forEach((purchase) => {
      const partyId = getRawPartyId(purchase.party);
      const row = ensurePartyRow(partyId);
      if (!row) return;
      // cash purchase → 0 payable (fully paid on spot, no auto-payment)
      // purchase (partial) → FULL totalAmount (auto-payment handles the deduction from totalPayments)
      // credit purchase → full totalAmount (nothing paid)
      if (purchase.type !== 'cash purchase') {
        row.totalPurchases += toNumber(purchase.totalAmount);
      }
    });

    payments.forEach((payment) => {
      const partyId = getRawPartyId(payment.party);
      const row = ensurePartyRow(partyId);
      if (!row) return;
      row.totalPayments += toNumber(payment.amount);
    });

    purchaseDiscounts.forEach((purchaseDiscount) => {
      const partyId = getRawPartyId(purchaseDiscount.party);
      const row = ensurePartyRow(partyId);
      if (!row) return;
      row.totalPurchaseDiscounts = (row.totalPurchaseDiscounts || 0) + toNumber(purchaseDiscount.amount);
    });

    const partyOutstanding = Array.from(partyMap.values())
      .map((row) => {
        const ob = row.openingBalance || 0;
        const obReceivable = ob > 0 ? ob : 0;
        const obPayable = ob < 0 ? Math.abs(ob) : 0;

        row.receivable = Math.max(0, row.totalSales + obReceivable - row.totalReceipts - (row.totalSaleDiscounts || 0));
        row.payable = Math.max(0, row.totalPurchases + obPayable - row.totalPayments - (row.totalPurchaseDiscounts || 0));
        row.netBalance = row.receivable - row.payable;
        return row;
      })
      .filter((row) => row.receivable > 0 || row.payable > 0)
      .sort((a, b) => a.partyName.localeCompare(b.partyName));

    const totals = {
      totalSalePending: salePending.reduce((sum, item) => sum + item.pendingAmount, 0),
      totalPurchasePending: purchasePending.reduce((sum, item) => sum + item.pendingAmount, 0),
      totalReceivable: partyOutstanding.reduce((sum, item) => sum + item.receivable, 0),
      totalPayable: partyOutstanding.reduce((sum, item) => sum + item.payable, 0)
    };

    res.status(200).json({
      success: true,
      data: {
        salePending,
        purchasePending,
        partyOutstanding,
        totals
      }
    });
  } catch (error) {
    console.error('Outstanding report error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Error fetching outstanding report'
    });
  }
};

exports.getFYReport = async (req, res) => {
  try {
    const userId = req.userId;
    const { fy, month, fromDate, toDate, voucherType } = req.query;

    let startDate = null;
    let endDate = null;

    if (fromDate || toDate) {
      if (fromDate) {
        startDate = new Date(fromDate);
        startDate.setHours(0, 0, 0, 0);
      }
      if (toDate) {
        endDate = new Date(toDate);
        endDate.setHours(23, 59, 59, 999);
      }
    } else if (fy) {
      let startYear = parseInt(fy, 10);
      if (String(fy).includes('-')) {
        const parts = fy.split('-');
        startYear = parseInt(parts[0], 10);
      }
      if (startYear < 100) {
        startYear += 2000;
      }

      if (month && !isNaN(parseInt(month, 10))) {
        const m = parseInt(month, 10); // 1 to 12
        const year = m >= 4 ? startYear : startYear + 1;
        startDate = new Date(year, m - 1, 1, 0, 0, 0, 0);
        endDate = new Date(year, m, 0, 23, 59, 59, 999);
      } else {
        startDate = new Date(startYear, 3, 1, 0, 0, 0, 0); // April 1
        endDate = new Date(startYear + 1, 2, 31, 23, 59, 59, 999); // March 31
      }
    }

    const buildDateFilter = (dateField) => {
      const filter = { userId };
      if (startDate || endDate) {
        filter[dateField] = {};
        if (startDate) filter[dateField].$gte = startDate;
        if (endDate) filter[dateField].$lte = endDate;
      }
      return filter;
    };

    const fetchSales = !voucherType || voucherType === 'all' || voucherType === 'sales';
    const fetchPurchases = !voucherType || voucherType === 'all' || voucherType === 'purchases';
    const fetchReceipts = !voucherType || voucherType === 'all' || voucherType === 'receipts';
    const fetchPayments = !voucherType || voucherType === 'all' || voucherType === 'payments';

    const [sales, purchases, receipts, payments] = await Promise.all([
      fetchSales ? Sale.find(buildDateFilter('saleDate')).populate('party', 'name partyName').sort({ saleDate: 1 }).lean() : [],
      fetchPurchases ? Purchase.find(buildDateFilter('purchaseDate')).populate('party', 'name partyName').sort({ purchaseDate: 1 }).lean() : [],
      fetchReceipts ? Receipt.find(buildDateFilter('receiptDate')).populate('party', 'name partyName').sort({ receiptDate: 1 }).lean() : [],
      fetchPayments ? Payment.find(buildDateFilter('paymentDate')).populate('party', 'name partyName').sort({ paymentDate: 1 }).lean() : []
    ]);

    const salesFormatted = sales.map((s) => ({
      _id: s._id,
      invoiceNumber: s.invoiceNumber || '-',
      date: s.saleDate,
      partyName: s.customerName || (s.party?.name || s.party?.partyName) || 'Walk-in',
      totalAmount: toNumber(s.totalAmount),
      paidAmount: toNumber(s.paidAmount),
      type: s.type || 'sale',
      itemsCount: Array.isArray(s.items) ? s.items.length : 0,
      totalQty: Array.isArray(s.items) ? s.items.reduce((acc, i) => acc + toNumber(i.quantity), 0) : 0,
      items: Array.isArray(s.items)
        ? s.items.map((i) => ({
            productName: i.productName || 'N/A',
            quantity: toNumber(i.quantity),
            unitPrice: toNumber(i.unitPrice),
            unit: i.unit || '',
            total: toNumber(i.total)
          }))
        : []
    }));

    const purchasesFormatted = purchases.map((p) => ({
      _id: p._id,
      invoiceNumber: p.supplierInvoice || (p.purchaseNumber ? `PUR-${p.purchaseNumber}` : '-'),
      date: p.purchaseDate,
      partyName: (p.party?.name || p.party?.partyName) || 'Vendor',
      totalAmount: toNumber(p.totalAmount),
      paidAmount: toNumber(p.paidAmount),
      type: p.type || 'purchase',
      itemsCount: Array.isArray(p.items) ? p.items.length : 0,
      totalQty: Array.isArray(p.items) ? p.items.reduce((acc, i) => acc + toNumber(i.quantity), 0) : 0,
      items: Array.isArray(p.items)
        ? p.items.map((i) => ({
            productName: i.productName || 'N/A',
            quantity: toNumber(i.quantity),
            unitPrice: toNumber(i.unitPrice),
            unit: i.unit || '',
            total: toNumber(i.total)
          }))
        : []
    }));

    const receiptsFormatted = receipts.map((r) => ({
      _id: r._id,
      receiptNumber: r.receiptNumber ? `REC-${r.receiptNumber}` : '-',
      date: r.receiptDate,
      partyName: (r.party?.name || r.party?.partyName) || 'General Receipt',
      amount: toNumber(r.amount),
      method: r.method || 'Cash Account',
      notes: r.notes || ''
    }));

    const paymentsFormatted = payments.map((p) => ({
      _id: p._id,
      paymentNumber: p.paymentNumber ? `PAY-${p.paymentNumber}` : '-',
      date: p.paymentDate,
      partyName: (p.party?.name || p.party?.partyName) || 'General Payment',
      amount: toNumber(p.amount),
      method: p.method || 'Cash Account',
      notes: p.notes || ''
    }));

    const summary = {
      totalSales: salesFormatted.reduce((sum, s) => sum + s.totalAmount, 0),
      totalPurchases: purchasesFormatted.reduce((sum, p) => sum + p.totalAmount, 0),
      totalReceipts: receiptsFormatted.reduce((sum, r) => sum + r.amount, 0),
      totalPayments: paymentsFormatted.reduce((sum, p) => sum + p.amount, 0),
      salesCount: salesFormatted.length,
      purchasesCount: purchasesFormatted.length,
      receiptsCount: receiptsFormatted.length,
      paymentsCount: paymentsFormatted.length
    };

    res.status(200).json({
      success: true,
      period: {
        startDate,
        endDate,
        fy,
        month,
        voucherType: voucherType || 'all'
      },
      summary,
      sales: salesFormatted,
      purchases: purchasesFormatted,
      receipts: receiptsFormatted,
      payments: paymentsFormatted
    });
  } catch (error) {
    console.error('FY report error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Error fetching FY report'
    });
  }
};

exports.getPartyLedger = async (req, res) => {
  try {
    const userId = req.userId;
    const { partyId, fromDate, toDate } = req.query;

    if (partyId && !mongoose.isValidObjectId(partyId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid partyId'
      });
    }

    const saleFilter = { userId };
    const purchaseFilter = { userId };
    const purchaseReturnFilter = { userId };
    const saleReturnFilter = { userId };
    const paymentFilter = { userId };
    const receiptFilter = { userId };
    const saleDiscountFilter = { userId };
    const purchaseDiscountFilter = { userId };

    if (partyId) {
      saleFilter.party = partyId;
      purchaseFilter.party = partyId;
      purchaseReturnFilter.party = partyId;
      saleReturnFilter.party = partyId;
      paymentFilter.party = partyId;
      receiptFilter.party = partyId;
      saleDiscountFilter.party = partyId;
      purchaseDiscountFilter.party = partyId;
    }

    withDateFilters(saleFilter, 'saleDate', fromDate, toDate);
    withDateFilters(purchaseFilter, 'purchaseDate', fromDate, toDate);
    withDateFilters(purchaseReturnFilter, 'voucherDate', fromDate, toDate);
    withDateFilters(saleReturnFilter, 'voucherDate', fromDate, toDate);
    withDateFilters(paymentFilter, 'paymentDate', fromDate, toDate);
    withDateFilters(receiptFilter, 'receiptDate', fromDate, toDate);
    withDateFilters(saleDiscountFilter, 'voucherDate', fromDate, toDate);
    withDateFilters(purchaseDiscountFilter, 'voucherDate', fromDate, toDate);

    const [sales, purchases, purchaseReturns, saleReturns, payments, receipts, saleDiscounts, purchaseDiscounts] = await Promise.all([
      Sale.find(saleFilter).select('party customerName totalAmount paidAmount type saleDate invoiceNumber notes createdAt items').lean(),
      Purchase.find(purchaseFilter).select('party totalAmount paidAmount type purchaseDate purchaseNumber supplierInvoice notes createdAt items').lean(),
      PurchaseReturn.find(purchaseReturnFilter).select('party totalAmount voucherDate voucherNumber notes createdAt items').lean(),
      SaleReturn.find(saleReturnFilter).select('party totalAmount amount voucherDate voucherNumber notes createdAt items').lean(),
      Payment.find(paymentFilter).select('party amount paymentDate paymentNumber method notes refType refId createdAt').lean(),
      Receipt.find(receiptFilter).select('party amount receiptDate receiptNumber method notes refType refId receiptSource createdAt').lean(),
      SaleDiscount.find(saleDiscountFilter).select('party amount voucherDate voucherNumber notes createdAt').lean(),
      PurchaseDiscount.find(purchaseDiscountFilter).select('party amount voucherDate voucherNumber notes createdAt').lean()
    ]);

    const partyNameMap = await getPartyNameMap(userId, [
      ...sales.map((sale) => getRawPartyId(sale.party)),
      ...purchases.map((purchase) => getRawPartyId(purchase.party)),
      ...purchaseReturns.map((purchaseReturn) => getRawPartyId(purchaseReturn.party)),
      ...saleReturns.map((saleReturn) => getRawPartyId(saleReturn.party)),
      ...payments.map((payment) => getRawPartyId(payment.party)),
      ...receipts.map((receipt) => getRawPartyId(receipt.party)),
      ...saleDiscounts.map((saleDiscount) => getRawPartyId(saleDiscount.party)),
      ...purchaseDiscounts.map((purchaseDiscount) => getRawPartyId(purchaseDiscount.party))
    ]);

    const resolvePartyName = (rawPartyId, fallback = 'Account') => {
      if (!rawPartyId) return fallback === 'Walk-in' ? 'Walk-in' : '-';
      return partyNameMap.get(String(rawPartyId)) || getPartyLabel(rawPartyId, fallback);
    };

    let partyOpeningBalance = 0;
    if (partyId) {
      const party = await Party.findOne({ _id: partyId, userId }).select('openingBalance').lean();
      if (party && party.openingBalance) {
        partyOpeningBalance = toNumber(party.openingBalance);
      }
    }

    const entries = [];
    if (partyOpeningBalance !== 0) {
      const obDate = fromDate ? new Date(fromDate) : new Date(0);
      entries.push({
        date: obDate,
        entryCreatedAt: obDate,
        type: 'opening balance',
        refId: 'opening-balance',
        refNumber: '-',
        partyId: partyId,
        partyName: resolvePartyName(partyId),
        amount: Math.abs(partyOpeningBalance),
        impact: partyOpeningBalance,
        inAmount: 0,
        outAmount: 0,
        quantity: 0,
        itemSummary: 'Opening Balance',
        method: '',
        note: 'Initial Opening Balance'
      });
    }

    sales.forEach((sale) => {
      const salePartyId = getRawPartyId(sale.party);
      const saleTotal = toNumber(sale.totalAmount);
      const salePaid = toNumber(sale.paidAmount);
      // balance = totalAmount - paidAmount
      //   positive → amount still receivable
      //   zero     → fully settled
      //   negative → overpayment / advance (party is in credit)
      const saleBalance = saleTotal - salePaid;

      // inAmount = cash received WITH this sale entry (always = paidAmount)
      const saleInAmount = salePaid;

      // impact on running balance = balance (totalAmount - paidAmount)
      //   cash (fully paid)  → 0 or negative (advance)
      //   partial            → positive (some still due)
      //   credit             → full totalAmount (all still due)
      const saleImpact = saleBalance;

      entries.push({
        date: sale.saleDate,
        entryCreatedAt: sale.createdAt || sale.saleDate,
        type: sale.type ? `sale_${sale.type}` : 'sale',
        refId: sale._id,
        refNumber: String(sale.invoiceNumber || '-').trim() || '-',
        partyId: salePartyId || null,
        partyName: sale.customerName || resolvePartyName(salePartyId, salePartyId ? 'Account' : 'Walk-in'),
        amount: saleTotal,
        paidAmount: salePaid,
        balance: saleBalance,       // NEW: shown in ledger / daybook
        impact: saleImpact,
        inAmount: saleInAmount,
        outAmount: 0,
        quantity: getTotalQuantity(sale.items),
        itemSummary: getItemSummary(sale.items),
        items: getDetailedItems(sale.items),
        method: '',
        note: sale.notes || ''
      });
    });

    receipts.forEach((receipt) => {
      const receiptPartyId = getRawPartyId(receipt.party);
      entries.push({
        date: receipt.receiptDate,
        entryCreatedAt: receipt.createdAt || receipt.receiptDate,
        type: 'receipt',
        refId: receipt._id,
        refNumber: formatPrefixedNumber('Rec', receipt.receiptNumber),
        partyId: receiptPartyId || null,
        partyName: resolvePartyName(receiptPartyId),
        amount: toNumber(receipt.amount),
        impact: -toNumber(receipt.amount),
        quantity: 0,
        itemSummary: '',
        method: receipt.method || '',
        note: receipt.notes || ''
      });
    });

    purchases.forEach((purchase) => {
      const purchasePartyId = getRawPartyId(purchase.party);
      const purchaseTotal = toNumber(purchase.totalAmount);
      const purchasePaid = toNumber(purchase.paidAmount);

      const purchaseOutAmount = purchasePaid;
      const purchaseImpact = -(purchaseTotal - purchasePaid);

      entries.push({
        date: purchase.purchaseDate,
        entryCreatedAt: purchase.createdAt || purchase.purchaseDate,
        type: purchase.type ? `purchase_${purchase.type}` : 'purchase',
        refId: purchase._id,
        refNumber: formatPrefixedNumber('Pur', purchase.purchaseNumber),
        partyId: purchasePartyId || null,
        partyName: resolvePartyName(purchasePartyId),
        amount: purchaseTotal,
        paidAmount: purchasePaid,
        balance: purchaseTotal - purchasePaid,
        impact: purchaseImpact,
        inAmount: 0,
        outAmount: purchaseOutAmount,
        quantity: getTotalQuantity(purchase.items),
        itemSummary: getItemSummary(purchase.items),
        items: getDetailedItems(purchase.items),
        method: '',
        note: purchase.notes || ''
      });
    });

    purchaseReturns.forEach((purchaseReturn) => {
      const purchaseReturnPartyId = getRawPartyId(purchaseReturn.party);
      entries.push({
        date: purchaseReturn.voucherDate,
        entryCreatedAt: purchaseReturn.createdAt || purchaseReturn.voucherDate,
        type: 'purchase return',
        refId: purchaseReturn._id,
        refNumber: purchaseReturn.voucherNumber,
        partyId: purchaseReturnPartyId || null,
        partyName: resolvePartyName(purchaseReturnPartyId),
        amount: toNumber(purchaseReturn.totalAmount),
        impact: toNumber(purchaseReturn.totalAmount),
        quantity: getTotalQuantity(purchaseReturn.items),
        itemSummary: getItemSummary(purchaseReturn.items),
        items: getDetailedItems(purchaseReturn.items),
        method: '',
        note: purchaseReturn.notes || ''
      });
    });

    saleReturns.forEach((saleReturn) => {
      const saleReturnPartyId = getRawPartyId(saleReturn.party);
      entries.push({
        date: saleReturn.voucherDate,
        entryCreatedAt: saleReturn.createdAt || saleReturn.voucherDate,
        type: 'sale return',
        refId: saleReturn._id,
        refNumber: saleReturn.voucherNumber,
        partyId: saleReturnPartyId || null,
        partyName: resolvePartyName(saleReturnPartyId),
        amount: toNumber(saleReturn.totalAmount || saleReturn.amount),
        impact: -toNumber(saleReturn.totalAmount || saleReturn.amount),
        quantity: getTotalQuantity(saleReturn.items),
        itemSummary: getItemSummary(saleReturn.items),
        items: getDetailedItems(saleReturn.items),
        method: '',
        note: saleReturn.notes || ''
      });
    });

    payments.forEach((payment) => {
      const paymentPartyId = getRawPartyId(payment.party);
      entries.push({
        date: payment.paymentDate,
        entryCreatedAt: payment.createdAt || payment.paymentDate,
        type: 'payment',
        refId: payment._id,
        refNumber: formatPrefixedNumber('Pay', payment.paymentNumber),
        partyId: paymentPartyId || null,
        partyName: resolvePartyName(paymentPartyId),
        amount: toNumber(payment.amount),
        impact: toNumber(payment.amount),
        quantity: 0,
        itemSummary: '',
        method: payment.method || '',
        note: payment.notes || ''
      });
    });

    saleDiscounts.forEach((saleDiscount) => {
      const saleDiscountPartyId = getRawPartyId(saleDiscount.party);
      entries.push({
        date: saleDiscount.voucherDate,
        entryCreatedAt: saleDiscount.createdAt || saleDiscount.voucherDate,
        type: 'sale discount',
        refId: saleDiscount._id,
        refNumber: String(saleDiscount.voucherNumber || '-').trim() || '-',
        partyId: saleDiscountPartyId || null,
        partyName: resolvePartyName(saleDiscountPartyId),
        amount: toNumber(saleDiscount.amount),
        impact: -toNumber(saleDiscount.amount),
        quantity: 0,
        itemSummary: 'Discount After Sale',
        method: '',
        note: saleDiscount.notes || ''
      });
    });

    purchaseDiscounts.forEach((purchaseDiscount) => {
      const purchaseDiscountPartyId = getRawPartyId(purchaseDiscount.party);
      entries.push({
        date: purchaseDiscount.voucherDate,
        entryCreatedAt: purchaseDiscount.createdAt || purchaseDiscount.voucherDate,
        type: 'purchase discount',
        refId: purchaseDiscount._id,
        refNumber: String(purchaseDiscount.voucherNumber || '-').trim() || '-',
        partyId: purchaseDiscountPartyId || null,
        partyName: resolvePartyName(purchaseDiscountPartyId),
        amount: toNumber(purchaseDiscount.amount),
        impact: toNumber(purchaseDiscount.amount),
        quantity: 0,
        itemSummary: 'Discount After Purchase',
        method: '',
        note: purchaseDiscount.notes || ''
      });
    });

    entries.sort((a, b) => {
      const aDate = new Date(a.date).getTime() || 0;
      const bDate = new Date(b.date).getTime() || 0;
      if (aDate !== bDate) return aDate - bDate;

      const aCreated = new Date(a.entryCreatedAt).getTime() || 0;
      const bCreated = new Date(b.entryCreatedAt).getTime() || 0;
      return aCreated - bCreated;
    });

    let runningBalance = 0;
    const ledger = entries.map((entry) => {
      runningBalance += entry.impact;
      return {
        ...entry,
        runningBalance
      };
    });

    res.status(200).json({
      success: true,
      count: ledger.length,
      data: ledger
    });
  } catch (error) {
    console.error('Party ledger error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Error fetching party ledger'
    });
  }
};

exports.getPartyLedgerEntryDetail = async (req, res) => {
  try {
    const userId = req.userId;
    const { type, refId } = req.query;
    const normalizedType = String(type || '').trim();

    if (!normalizedType) {
      return res.status(400).json({
        success: false,
        message: 'Type is required'
      });
    }

    if (!refId || !mongoose.isValidObjectId(refId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid refId is required'
      });
    }

    let detail = null;

    if (['sale', 'cash sale', 'credit sale', 'cash', 'partial', 'credit', 'sale_cash', 'sale_partial', 'sale_credit'].includes(normalizedType)) {
      const sale = await Sale.findOne({ _id: refId, userId })
        .populate('party', 'name type mobile')
        .populate('items.product', 'name unit');

      if (!sale) {
        return res.status(404).json({ success: false, message: 'Sale not found' });
      }

      const saleTotal = toNumber(sale.totalAmount);
      const salePaid = toNumber(sale.paidAmount);
      const saleBalance = saleTotal - salePaid; // can be negative

      detail = {
        type: 'sale',
        label: 'Sale',
        title: 'Sale Details',
        refNumber: String(sale.invoiceNumber || '-').trim() || '-',
        date: sale.saleDate,
        partyName: String(sale.customerName || sale.party?.name || 'Walk-in').trim() || 'Walk-in',
        accountName: 'Sales',
        amount: saleTotal,
        paidAmount: salePaid,
        balance: saleBalance,
        quantity: getTotalQuantity(sale.items),
        method: '',
        notes: String(sale.notes || '').trim(),
        linkedReference: '',
        fields: [
          { label: 'Party', value: String(sale.customerName || sale.party?.name || 'Walk-in').trim() || 'Walk-in' },
          { label: 'Invoice Date', value: sale.saleDate },
          { label: 'Invoice No', value: String(sale.invoiceNumber || '-').trim() || '-' },
          { label: 'Total', value: saleTotal },
          { label: 'Paid', value: salePaid },
          { label: 'Balance', value: saleBalance }
        ],
        items: getDetailedItems(sale.items)
      };
    } else if (['purchase', 'cash purchase', 'credit purchase', 'cash', 'partial', 'credit', 'purchase_cash', 'purchase_partial', 'purchase_credit'].includes(normalizedType)) {
      const purchase = await Purchase.findOne({ _id: refId, userId })
        .populate('party', 'name type mobile')
        .populate('items.product', 'name unit');

      if (!purchase) {
        return res.status(404).json({ success: false, message: 'Purchase not found' });
      }

      const purchaseTotal = toNumber(purchase.totalAmount);
      const purchasePaid = toNumber(purchase.paidAmount);
      const purchaseBalance = purchaseTotal - purchasePaid;

      detail = {
        type: 'purchase',
        label: 'Purchase',
        title: 'Purchase Details',
        refNumber: formatPrefixedNumber('Pur', purchase.purchaseNumber),
        date: purchase.purchaseDate,
        partyName: String(purchase.party?.name || '-').trim() || '-',
        accountName: 'Purchase',
        amount: purchaseTotal,
        paidAmount: purchasePaid,
        balance: purchaseBalance,
        quantity: getTotalQuantity(purchase.items),
        method: '',
        notes: String(purchase.notes || '').trim(),
        linkedReference: String(purchase.supplierInvoice || '').trim(),
        fields: [
          { label: 'Party', value: String(purchase.party?.name || '-').trim() || '-' },
          { label: 'Purchase Date', value: purchase.purchaseDate },
          { label: 'Voucher No', value: formatPrefixedNumber('Pur', purchase.purchaseNumber) },
          { label: 'Supplier Bill', value: String(purchase.supplierInvoice || '-').trim() || '-' },
          { label: 'Total', value: purchaseTotal },
          { label: 'Paid', value: purchasePaid },
          { label: 'Balance', value: purchaseBalance },
          { label: 'Due Date', value: purchase.dueDate || '' }
        ],
        items: getDetailedItems(purchase.items)
      };
    } else if (normalizedType === 'receipt') {
      const receipt = await Receipt.findOne({ _id: refId, userId })
        .populate('party', 'name type mobile')
        .populate('refId');

      if (!receipt) {
        return res.status(404).json({ success: false, message: 'Receipt not found' });
      }

      detail = {
        type: 'receipt',
        label: 'Receipt',
        title: 'Receipt Details',
        refNumber: formatPrefixedNumber('Rec', receipt.receiptNumber),
        date: receipt.receiptDate,
        partyName: String(receipt.party?.name || '-').trim() || '-',
        accountName: receipt.refType === 'sale' ? 'Against Sale' : 'On Account',
        amount: toNumber(receipt.amount),
        quantity: 0,
        method: String(receipt.method || '').trim(),
        notes: String(receipt.notes || '').trim(),
        linkedReference: receipt.refType === 'sale'
          ? String(receipt.refId?.invoiceNumber || '-').trim() || '-'
          : '',
        fields: [
          { label: 'Party', value: String(receipt.party?.name || '-').trim() || '-' },
          { label: 'Receipt Date', value: receipt.receiptDate },
          { label: 'Receipt No', value: formatPrefixedNumber('Rec', receipt.receiptNumber) },
          { label: 'Method', value: String(receipt.method || '-').trim() || '-' },
          { label: 'Reference Type', value: receipt.refType === 'sale' ? 'Against Sale' : 'On Account' }
        ],
        items: []
      };
    } else if (normalizedType === 'payment') {
      const payment = await Payment.findOne({ _id: refId, userId })
        .populate('party', 'name type mobile')
        .populate('refId');

      if (!payment) {
        return res.status(404).json({ success: false, message: 'Payment not found' });
      }

      detail = {
        type: 'payment',
        label: 'Payment',
        title: 'Payment Details',
        refNumber: formatPrefixedNumber('Pay', payment.paymentNumber),
        date: payment.paymentDate,
        partyName: String(payment.party?.name || '-').trim() || '-',
        accountName: payment.refType === 'purchase' ? 'Against Purchase' : 'On Account',
        amount: toNumber(payment.amount),
        quantity: 0,
        method: String(payment.method || '').trim(),
        notes: String(payment.notes || '').trim(),
        linkedReference: payment.refType === 'purchase'
          ? formatPrefixedNumber('Pur', payment.refId?.purchaseNumber)
          : '',
        fields: [
          { label: 'Party', value: String(payment.party?.name || '-').trim() || '-' },
          { label: 'Payment Date', value: payment.paymentDate },
          { label: 'Payment No', value: formatPrefixedNumber('Pay', payment.paymentNumber) },
          { label: 'Method', value: String(payment.method || '-').trim() || '-' },
          { label: 'Reference Type', value: payment.refType === 'purchase' ? 'Against Purchase' : 'On Account' }
        ],
        items: []
      };
    } else if (normalizedType === 'sale discount' || normalizedType === 'saleDiscount') {
      const saleDiscount = await SaleDiscount.findOne({ _id: refId, userId })
        .populate('party', 'name type mobile')
        .populate('sale', 'invoiceNumber saleDate');

      if (!saleDiscount) {
        return res.status(404).json({ success: false, message: 'Sale discount not found' });
      }

      detail = {
        type: 'sale discount',
        label: 'Discount After Sale',
        title: 'Discount After Sale',
        refNumber: String(saleDiscount.voucherNumber || '-').trim() || '-',
        date: saleDiscount.voucherDate,
        partyName: String(saleDiscount.party?.name || '-').trim() || '-',
        accountName: 'Discount After Sale',
        amount: toNumber(saleDiscount.amount),
        quantity: 0,
        method: '',
        notes: String(saleDiscount.notes || '').trim(),
        linkedReference: String(saleDiscount.sale?.invoiceNumber || '-').trim() || '-',
        fields: [
          { label: 'Party', value: String(saleDiscount.party?.name || '-').trim() || '-' },
          { label: 'Voucher Date', value: saleDiscount.voucherDate },
          { label: 'Voucher No', value: String(saleDiscount.voucherNumber || '-').trim() || '-' },
          { label: 'Against Sale', value: String(saleDiscount.sale?.invoiceNumber || '-').trim() || '-' },
          { label: 'Sale Date', value: saleDiscount.sale?.saleDate || '' }
        ],
        items: []
      };
    } else if (normalizedType === 'purchase discount' || normalizedType === 'purchaseDiscount') {
      const purchaseDiscount = await PurchaseDiscount.findOne({ _id: refId, userId })
        .populate('party', 'name type mobile')
        .populate('purchase', 'purchaseNumber purchaseDate');

      if (!purchaseDiscount) {
        return res.status(404).json({ success: false, message: 'Purchase discount not found' });
      }

      detail = {
        type: 'purchase discount',
        label: 'Discount After Purchase',
        title: 'Discount After Purchase',
        refNumber: String(purchaseDiscount.voucherNumber || '-').trim() || '-',
        date: purchaseDiscount.voucherDate,
        partyName: String(purchaseDiscount.party?.name || '-').trim() || '-',
        accountName: 'Discount After Purchase',
        amount: toNumber(purchaseDiscount.amount),
        quantity: 0,
        method: '',
        notes: String(purchaseDiscount.notes || '').trim(),
        linkedReference: formatPrefixedNumber('Pur', purchaseDiscount.purchase?.purchaseNumber),
        fields: [
          { label: 'Party', value: String(purchaseDiscount.party?.name || '-').trim() || '-' },
          { label: 'Voucher Date', value: purchaseDiscount.voucherDate },
          { label: 'Voucher No', value: String(purchaseDiscount.voucherNumber || '-').trim() || '-' },
          { label: 'Against Purchase', value: formatPrefixedNumber('Pur', purchaseDiscount.purchase?.purchaseNumber) },
          { label: 'Purchase Date', value: purchaseDiscount.purchase?.purchaseDate || '' }
        ],
        items: []
      };
    } else if (normalizedType === 'expense') {
      const expense = await Expense.findOne({ _id: refId, userId })
        .populate('expenseGroup', 'name')
        .populate('party', 'name type mobile');

      if (!expense) {
        return res.status(404).json({ success: false, message: 'Expense not found' });
      }

      detail = {
        type: 'expense',
        label: 'Expense',
        title: 'Expense Details',
        refNumber: '-',
        date: expense.expenseDate,
        partyName: String(expense.party?.name || '-').trim() || '-',
        accountName: String(expense.expenseGroup?.name || 'Expense').trim() || 'Expense',
        amount: toNumber(expense.amount),
        quantity: 0,
        method: String(expense.method || '').trim(),
        notes: String(expense.notes || '').trim(),
        linkedReference: '',
        fields: [
          { label: 'Expense Type', value: String(expense.expenseGroup?.name || 'Expense').trim() || 'Expense' },
          { label: 'Expense Date', value: expense.expenseDate },
          { label: 'Party', value: String(expense.party?.name || '-').trim() || '-' },
          { label: 'Method', value: String(expense.method || '-').trim() || '-' }
        ],
        items: []
      };
    } else if (normalizedType === 'purchase return' || normalizedType === 'purchaseReturn') {
      const purchaseReturn = await PurchaseReturn.findOne({ _id: refId, userId })
        .populate('purchase', 'purchaseNumber supplierInvoice purchaseDate')
        .populate('party', 'name type mobile')
        .populate('items.product', 'name unit');

      if (!purchaseReturn) {
        return res.status(404).json({ success: false, message: 'Purchase return not found' });
      }

      detail = {
        type: 'purchase return',
        label: 'Purchase Return',
        title: 'Purchase Return Details',
        refNumber: String(purchaseReturn.voucherNumber || '-').trim() || '-',
        date: purchaseReturn.voucherDate,
        partyName: String(purchaseReturn.party?.name || '-').trim() || '-',
        accountName: 'Purchase Return',
        amount: toNumber(purchaseReturn.totalAmount),
        quantity: getTotalQuantity(purchaseReturn.items),
        method: '',
        notes: String(purchaseReturn.notes || '').trim(),
        linkedReference: formatPrefixedNumber('Pur', purchaseReturn.purchase?.purchaseNumber),
        fields: [
          { label: 'Party', value: String(purchaseReturn.party?.name || '-').trim() || '-' },
          { label: 'Voucher Date', value: purchaseReturn.voucherDate },
          { label: 'Voucher No', value: String(purchaseReturn.voucherNumber || '-').trim() || '-' },
          { label: 'Against Purchase', value: formatPrefixedNumber('Pur', purchaseReturn.purchase?.purchaseNumber) },
          { label: 'Supplier Bill', value: String(purchaseReturn.purchase?.supplierInvoice || '-').trim() || '-' }
        ],
        items: getDetailedItems(purchaseReturn.items)
      };
    } else if (normalizedType === 'sale return' || normalizedType === 'saleReturn') {
      const saleReturn = await SaleReturn.findOne({ _id: refId, userId })
        .populate('sale', 'invoiceNumber customerName saleDate')
        .populate('party', 'name type mobile')
        .populate('items.product', 'name unit');

      if (!saleReturn) {
        return res.status(404).json({ success: false, message: 'Sale return not found' });
      }

      detail = {
        type: 'sale return',
        label: 'Sale Return',
        title: 'Sale Return Details',
        refNumber: String(saleReturn.voucherNumber || '-').trim() || '-',
        date: saleReturn.voucherDate,
        partyName: String(saleReturn.party?.name || saleReturn.sale?.customerName || '-').trim() || '-',
        accountName: 'Sale Return',
        amount: toNumber(saleReturn.totalAmount || saleReturn.amount),
        quantity: getTotalQuantity(saleReturn.items),
        method: '',
        notes: String(saleReturn.notes || '').trim(),
        linkedReference: String(saleReturn.sale?.invoiceNumber || '-').trim() || '-',
        fields: [
          { label: 'Party', value: String(saleReturn.party?.name || saleReturn.sale?.customerName || '-').trim() || '-' },
          { label: 'Voucher Date', value: saleReturn.voucherDate },
          { label: 'Voucher No', value: String(saleReturn.voucherNumber || '-').trim() || '-' },
          { label: 'Against Sale', value: String(saleReturn.sale?.invoiceNumber || '-').trim() || '-' },
          { label: 'Sale Date', value: saleReturn.sale?.saleDate || '' }
        ],
        items: getDetailedItems(saleReturn.items)
      };
    } else {
      return res.status(400).json({
        success: false,
        message: 'Unsupported voucher type'
      });
    }

    return res.status(200).json({
      success: true,
      data: detail
    });
  } catch (error) {
    console.error('Party ledger entry detail error:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Error fetching voucher details'
    });
  }
};

const formatPrefixedNumber = (prefix, value) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) return '-';
  return `${prefix}-${String(parsed).padStart(2, '0')}`;
};

exports.getDayBookReport = async (req, res) => {
  try {
    const userId = req.userId;
    const { fromDate, toDate } = req.query;

    const saleFilter = { userId };
    const purchaseFilter = { userId };
    const purchaseReturnFilter = { userId };
    const saleReturnFilter = { userId };
    const paymentFilter = { userId };
    const receiptFilter = { userId };
    const expenseFilter = { userId };
    const saleDiscountFilter = { userId };
    const purchaseDiscountFilter = { userId };

    withDateFilters(saleFilter, 'saleDate', fromDate, toDate);
    withDateFilters(purchaseFilter, 'purchaseDate', fromDate, toDate);
    withDateFilters(purchaseReturnFilter, 'voucherDate', fromDate, toDate);
    withDateFilters(saleReturnFilter, 'voucherDate', fromDate, toDate);
    withDateFilters(paymentFilter, 'paymentDate', fromDate, toDate);
    withDateFilters(receiptFilter, 'receiptDate', fromDate, toDate);
    withDateFilters(expenseFilter, 'expenseDate', fromDate, toDate);
    withDateFilters(saleDiscountFilter, 'voucherDate', fromDate, toDate);
    withDateFilters(purchaseDiscountFilter, 'voucherDate', fromDate, toDate);

    const [sales, purchases, purchaseReturns, saleReturns, payments, receipts, expenses, saleDiscounts, purchaseDiscounts] = await Promise.all([
      Sale.find(saleFilter),
      Purchase.find(purchaseFilter),
      PurchaseReturn.find(purchaseReturnFilter),
      SaleReturn.find(saleReturnFilter),
      Payment.find(paymentFilter),
      Receipt.find(receiptFilter),
      Expense.find(expenseFilter)
        .populate('expenseGroup', 'name')
        .populate('party', 'name'),
      SaleDiscount.find(saleDiscountFilter),
      PurchaseDiscount.find(purchaseDiscountFilter)
    ]);

    const partyNameMap = await getPartyNameMap(userId, [
      ...sales.map((sale) => getRawPartyId(sale.party)),
      ...purchases.map((purchase) => getRawPartyId(purchase.party)),
      ...purchaseReturns.map((purchaseReturn) => getRawPartyId(purchaseReturn.party)),
      ...saleReturns.map((saleReturn) => getRawPartyId(saleReturn.party)),
      ...payments.map((payment) => getRawPartyId(payment.party)),
      ...receipts.map((receipt) => getRawPartyId(receipt.party)),
      ...expenses.map((expense) => getRawPartyId(expense.party)),
      ...saleDiscounts.map((saleDiscount) => getRawPartyId(saleDiscount.party)),
      ...purchaseDiscounts.map((purchaseDiscount) => getRawPartyId(purchaseDiscount.party))
    ]);

    const resolvePartyName = (rawPartyId, fallback = '-') => {
      if (!rawPartyId) return fallback;
      return partyNameMap.get(String(rawPartyId)) || getPartyLabel(rawPartyId, 'Account');
    };

    const entries = [];

    sales.forEach((sale) => {
      const salePartyId = getRawPartyId(sale.party);
      const saleTotal = toNumber(sale.totalAmount);
      const salePaid = toNumber(sale.paidAmount);
      // balance = totalAmount - paidAmount (can be negative for overpaid/advance)
      const saleBalance = saleTotal - salePaid;

      // inAmount for daybook = cash actually received at time of sale
      const saleInAmount = salePaid;

      // Determine label (backward-compat with old type strings)
      const typeNorm = String(sale.type || '').toLowerCase();
      let saleLabel;
      if (typeNorm === 'cash' || typeNorm === 'cash sale') {
        saleLabel = 'Cash Sale';
      } else if (typeNorm === 'partial' || typeNorm === 'sale') {
        saleLabel = 'Partial Sale';
      } else {
        saleLabel = 'Credit Sale';
      }

      entries.push({
        date: sale.saleDate,
        entryCreatedAt: sale.createdAt || sale.saleDate,
        type: sale.type || 'credit',
        label: saleLabel,
        refId: sale._id,
        voucherNumber: String(sale.invoiceNumber || '-').trim() || '-',
        partyId: salePartyId || null,
        partyName: sale.customerName || resolvePartyName(salePartyId, 'Walk-in'),
        accountName: 'Sales',
        particulars: getItemSummary(sale.items),
        quantity: getTotalQuantity(sale.items),
        method: '',
        note: sale.notes || '',
        amount: saleTotal,
        paidAmount: salePaid,   // NEW
        balance: saleBalance,   // NEW (can be negative)
        inAmount: saleInAmount,
        outAmount: 0
      });
    });

    purchases.forEach((purchase) => {
      const purchasePartyId = getRawPartyId(purchase.party);
      const amount = toNumber(purchase.totalAmount);
      const purchasePaid = toNumber(purchase.paidAmount);
      const supplierInvoice = String(purchase.supplierInvoice || '').trim();

      const purchaseOutAmount = purchasePaid;

      const purchaseLabel = purchase.type === 'cash' || purchase.type === 'cash purchase'
        ? 'Cash Purchase'
        : purchase.type === 'partial'
          ? 'Partial Purchase'
          : purchase.type === 'credit' || purchase.type === 'credit purchase'
            ? 'Credit Purchase'
            : 'Purchase';

      entries.push({
        date: purchase.purchaseDate,
        entryCreatedAt: purchase.createdAt || purchase.purchaseDate,
        type: purchase.type || 'purchase',
        label: purchaseLabel,
        refId: purchase._id,
        voucherNumber: formatPrefixedNumber('Pur', purchase.purchaseNumber),
        partyId: purchasePartyId || null,
        partyName: resolvePartyName(purchasePartyId),
        accountName: 'Purchase',
        particulars: supplierInvoice
          ? `${getItemSummary(purchase.items)} | Supplier Bill: ${supplierInvoice}`
          : getItemSummary(purchase.items),
        quantity: getTotalQuantity(purchase.items),
        method: '',
        note: purchase.notes || '',
        amount,
        inAmount: 0,
        outAmount: purchaseOutAmount
      });
    });

    receipts.forEach((receipt) => {
      const receiptPartyId = getRawPartyId(receipt.party);
      const amount = toNumber(receipt.amount);
      entries.push({
        date: receipt.receiptDate,
        entryCreatedAt: receipt.createdAt || receipt.receiptDate,
        type: 'receipt',
        label: 'Receipt',
        refId: receipt._id,
        voucherNumber: formatPrefixedNumber('Rec', receipt.receiptNumber),
        partyId: receiptPartyId || null,
        partyName: resolvePartyName(receiptPartyId),
        accountName: receipt.refType === 'sale' ? 'Against Sale' : 'On Account',
        particulars: receipt.notes || (receipt.refType === 'sale' ? 'Receipt against sale invoice' : 'On-account receipt'),
        quantity: 0,
        method: receipt.method || '',
        note: receipt.notes || '',
        amount,
        inAmount: amount,
        outAmount: 0
      });
    });

    payments.forEach((payment) => {
      const paymentPartyId = getRawPartyId(payment.party);
      const amount = toNumber(payment.amount);
      entries.push({
        date: payment.paymentDate,
        entryCreatedAt: payment.createdAt || payment.paymentDate,
        type: 'payment',
        label: 'Payment',
        refId: payment._id,
        voucherNumber: formatPrefixedNumber('Pay', payment.paymentNumber),
        partyId: paymentPartyId || null,
        partyName: resolvePartyName(paymentPartyId),
        accountName: payment.refType === 'purchase' ? 'Against Purchase' : 'On Account',
        particulars: payment.notes || (payment.refType === 'purchase' ? 'Payment against purchase bill' : 'On-account payment'),
        quantity: 0,
        method: payment.method || '',
        note: payment.notes || '',
        amount,
        inAmount: 0,
        outAmount: amount
      });
    });

    saleDiscounts.forEach((saleDiscount) => {
      const saleDiscountPartyId = getRawPartyId(saleDiscount.party);
      const amount = toNumber(saleDiscount.amount);
      entries.push({
        date: saleDiscount.voucherDate,
        entryCreatedAt: saleDiscount.createdAt || saleDiscount.voucherDate,
        type: 'saleDiscount',
        label: 'Discount After Sale',
        refId: saleDiscount._id,
        voucherNumber: String(saleDiscount.voucherNumber || '-').trim() || '-',
        partyId: saleDiscountPartyId || null,
        partyName: resolvePartyName(saleDiscountPartyId),
        accountName: 'Discount After Sale',
        particulars: saleDiscount.notes || 'Discount against sale invoice',
        quantity: 0,
        method: '',
        note: saleDiscount.notes || '',
        amount,
        inAmount: 0,
        outAmount: 0
      });
    });

    purchaseDiscounts.forEach((purchaseDiscount) => {
      const purchaseDiscountPartyId = getRawPartyId(purchaseDiscount.party);
      const amount = toNumber(purchaseDiscount.amount);
      entries.push({
        date: purchaseDiscount.voucherDate,
        entryCreatedAt: purchaseDiscount.createdAt || purchaseDiscount.voucherDate,
        type: 'purchaseDiscount',
        label: 'Discount After Purchase',
        refId: purchaseDiscount._id,
        voucherNumber: String(purchaseDiscount.voucherNumber || '-').trim() || '-',
        partyId: purchaseDiscountPartyId || null,
        partyName: resolvePartyName(purchaseDiscountPartyId),
        accountName: 'Discount After Purchase',
        particulars: purchaseDiscount.notes || 'Discount against purchase bill',
        quantity: 0,
        method: '',
        note: purchaseDiscount.notes || '',
        amount,
        inAmount: 0,
        outAmount: 0
      });
    });

    expenses.forEach((expense) => {
      const expensePartyId = getRawPartyId(expense.party);
      const amount = toNumber(expense.amount);
      entries.push({
        date: expense.expenseDate,
        entryCreatedAt: expense.createdAt || expense.expenseDate,
        type: 'expense',
        label: 'Expense',
        refId: expense._id,
        voucherNumber: '-',
        partyId: expensePartyId || null,
        partyName: resolvePartyName(expensePartyId),
        accountName: String(expense.expenseGroup?.name || 'Expense').trim() || 'Expense',
        particulars: expense.notes || String(expense.expenseGroup?.name || 'Expense').trim() || 'Expense entry',
        quantity: 0,
        method: expense.method || '',
        note: expense.notes || '',
        amount,
        inAmount: 0,
        outAmount: amount
      });
    });

    purchaseReturns.forEach((purchaseReturn) => {
      const purchaseReturnPartyId = getRawPartyId(purchaseReturn.party);
      const amount = toNumber(purchaseReturn.totalAmount);
      entries.push({
        date: purchaseReturn.voucherDate,
        entryCreatedAt: purchaseReturn.createdAt || purchaseReturn.voucherDate,
        type: 'purchaseReturn',
        label: 'Purchase Return',
        refId: purchaseReturn._id,
        voucherNumber: String(purchaseReturn.voucherNumber || '-').trim() || '-',
        partyId: purchaseReturnPartyId || null,
        partyName: resolvePartyName(purchaseReturnPartyId),
        accountName: 'Purchase Return',
        particulars: getItemSummary(purchaseReturn.items),
        quantity: getTotalQuantity(purchaseReturn.items),
        method: '',
        note: purchaseReturn.notes || '',
        amount,
        inAmount: amount,
        outAmount: 0
      });
    });

    saleReturns.forEach((saleReturn) => {
      const saleReturnPartyId = getRawPartyId(saleReturn.party);
      const amount = toNumber(saleReturn.totalAmount || saleReturn.amount);
      entries.push({
        date: saleReturn.voucherDate,
        entryCreatedAt: saleReturn.createdAt || saleReturn.voucherDate,
        type: 'saleReturn',
        label: 'Sale Return',
        refId: saleReturn._id,
        voucherNumber: String(saleReturn.voucherNumber || '-').trim() || '-',
        partyId: saleReturnPartyId || null,
        partyName: resolvePartyName(saleReturnPartyId),
        accountName: 'Sale Return',
        particulars: getItemSummary(saleReturn.items) || saleReturn.notes || 'Sale return voucher',
        quantity: getTotalQuantity(saleReturn.items),
        method: '',
        note: saleReturn.notes || '',
        amount,
        inAmount: 0,
        outAmount: amount
      });
    });

    entries.sort((a, b) => {
      const aDate = new Date(a.date).getTime() || 0;
      const bDate = new Date(b.date).getTime() || 0;
      if (aDate !== bDate) return aDate - bDate;

      const aCreated = new Date(a.entryCreatedAt).getTime() || 0;
      const bCreated = new Date(b.entryCreatedAt).getTime() || 0;
      return aCreated - bCreated;
    });

    const summary = entries.reduce((acc, entry) => {
      acc.entryCount += 1;
      acc.totalInward += toNumber(entry.inAmount);
      acc.totalOutward += toNumber(entry.outAmount);

      if (entry.type === 'sale' || entry.type === 'cash sale' || entry.type === 'credit sale') acc.sales += entry.amount;
      if (entry.type === 'purchase' || entry.type === 'cash purchase' || entry.type === 'credit purchase' || entry.type === 'cash' || entry.type === 'partial' || entry.type === 'credit') acc.purchases += entry.amount;
      if (entry.type === 'receipt') acc.receipts += entry.amount;
      if (entry.type === 'payment') acc.payments += entry.amount;
      if (entry.type === 'expense') acc.expenses += entry.amount;
      if (entry.type === 'purchaseReturn') acc.purchaseReturns += entry.amount;
      if (entry.type === 'saleReturn') acc.saleReturns += entry.amount;

      return acc;
    }, {
      entryCount: 0,
      totalInward: 0,
      totalOutward: 0,
      sales: 0,
      purchases: 0,
      receipts: 0,
      payments: 0,
      expenses: 0,
      purchaseReturns: 0,
      saleReturns: 0
    });

    res.status(200).json({
      success: true,
      count: entries.length,
      data: {
        summary,
        entries
      }
    });
  } catch (error) {
    console.error('Day book report error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Error fetching day book report'
    });
  }
};

exports.getStockLedger = async (req, res) => {
  try {
    const userId = req.userId;
    const { productId, fromDate, toDate } = req.query;

    if (productId && !mongoose.isValidObjectId(productId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid productId'
      });
    }

    const purchaseFilter = { userId };
    const saleFilter = { userId };
    const purchaseReturnFilter = { userId };
    const saleReturnFilter = { userId };
    withDateFilters(purchaseFilter, 'purchaseDate', fromDate, toDate);
    withDateFilters(saleFilter, 'saleDate', fromDate, toDate);
    withDateFilters(purchaseReturnFilter, 'voucherDate', fromDate, toDate);
    withDateFilters(saleReturnFilter, 'voucherDate', fromDate, toDate);

    const [purchases, sales, purchaseReturns, saleReturns, products, fifoPurchases, fifoSales, fifoPurchaseReturns, fifoSaleReturns] = await Promise.all([
      Purchase.find(purchaseFilter).populate('items.product', 'name unit trackExpiry'),
      Sale.find(saleFilter).populate('items.product', 'name unit trackExpiry'),
      PurchaseReturn.find(purchaseReturnFilter).populate('items.product', 'name unit trackExpiry'),
      SaleReturn.find(saleReturnFilter).populate('items.product', 'name unit trackExpiry'),
      Product.find({ userId }, 'name currentStock minStockLevel unit purchasePrice salePrice trackExpiry'),
      Purchase.find({ userId }).select('items purchaseDate purchaseNumber createdAt').populate('items.product', 'name unit trackExpiry'),
      Sale.find({ userId }).select('items saleDate invoiceNumber createdAt').populate('items.product', 'name unit trackExpiry'),
      PurchaseReturn.find({ userId }).select('items voucherDate voucherNumber createdAt').populate('items.product', 'name unit trackExpiry'),
      SaleReturn.find({ userId }).select('items voucherDate voucherNumber createdAt').populate('items.product', 'name unit trackExpiry')
    ]);

    const partyNameMap = await getPartyNameMap(userId, [
      ...purchases.map((purchase) => getRawPartyId(purchase.party)),
      ...sales.map((sale) => getRawPartyId(sale.party)),
      ...purchaseReturns.map((purchaseReturn) => getRawPartyId(purchaseReturn.party)),
      ...saleReturns.map((saleReturn) => getRawPartyId(saleReturn.party))
    ]);

    const resolvePartyName = (rawPartyId, fallback = '-') => {
      if (!rawPartyId) return fallback;
      return partyNameMap.get(String(rawPartyId)) || getPartyLabel(rawPartyId, 'Account');
    };

    const rows = [];

    purchases.forEach((purchase) => {
      const purchasePartyId = getRawPartyId(purchase.party);
      purchase.items.forEach((item) => {
        if (!item.product) return;
        const productKey = String(item.product._id);
        if (productId && productKey !== String(productId)) return;
        rows.push({
          date: purchase.purchaseDate,
          entryCreatedAt: purchase.createdAt || purchase.purchaseDate,
          type: 'purchase',
          refId: purchase._id,
          refNumber: formatPrefixedNumber('Pur', purchase.purchaseNumber),
          partyName: resolvePartyName(purchasePartyId),
          productId: item.product._id,
          productName: item.product.name,
          inQty: toNumber(item.quantity),
          outQty: 0,
          expiryDate: item.expiryDate || null,
          note: purchase.notes || ''
        });
      });
    });

    sales.forEach((sale) => {
      const salePartyId = getRawPartyId(sale.party);
      sale.items.forEach((item) => {
        if (!item.product) return;
        const productKey = String(item.product._id);
        if (productId && productKey !== String(productId)) return;
        rows.push({
          date: sale.saleDate,
          entryCreatedAt: sale.createdAt || sale.saleDate,
          type: 'sale',
          refId: sale._id,
          refNumber: String(sale.invoiceNumber || '-').trim() || '-',
          partyName: sale.customerName || resolvePartyName(salePartyId, 'Walk-in'),
          productId: item.product._id,
          productName: item.product.name,
          inQty: 0,
          outQty: toNumber(item.quantity),
          note: sale.notes || ''
        });
      });
    });

    purchaseReturns.forEach((purchaseReturn) => {
      const purchaseReturnPartyId = getRawPartyId(purchaseReturn.party);
      purchaseReturn.items.forEach((item) => {
        if (!item.product) return;
        const productKey = String(item.product._id || item.product);
        if (productId && productKey !== String(productId)) return;
        rows.push({
          date: purchaseReturn.voucherDate,
          entryCreatedAt: purchaseReturn.createdAt || purchaseReturn.voucherDate,
          type: 'purchase return',
          refId: purchaseReturn._id,
          refNumber: purchaseReturn.voucherNumber || '-',
          partyName: resolvePartyName(purchaseReturnPartyId),
          productId: item.product._id || item.product,
          productName: item.productName || item.product?.name || 'Item',
          inQty: 0,
          outQty: toNumber(item.quantity),
          note: purchaseReturn.notes || ''
        });
      });
    });

    saleReturns.forEach((saleReturn) => {
      const saleReturnPartyId = getRawPartyId(saleReturn.party);
      saleReturn.items.forEach((item) => {
        if (!item.product) return;
        const productKey = String(item.product._id || item.product);
        if (productId && productKey !== String(productId)) return;
        rows.push({
          date: saleReturn.voucherDate,
          entryCreatedAt: saleReturn.createdAt || saleReturn.voucherDate,
          type: 'sale return',
          refId: saleReturn._id,
          refNumber: saleReturn.voucherNumber || '-',
          partyName: resolvePartyName(saleReturnPartyId),
          productId: item.product._id || item.product,
          productName: item.productName || item.product?.name || 'Item',
          inQty: toNumber(item.quantity),
          outQty: 0,
          note: saleReturn.notes || ''
        });
      });
    });

    rows.sort((a, b) => {
      const aDate = new Date(a.date).getTime() || 0;
      const bDate = new Date(b.date).getTime() || 0;
      if (aDate !== bDate) return aDate - bDate;

      const aCreated = new Date(a.entryCreatedAt).getTime() || 0;
      const bCreated = new Date(b.entryCreatedAt).getTime() || 0;
      return aCreated - bCreated;
    });

    const runningByProduct = new Map();
    const ledger = rows.map((row) => {
      const key = String(row.productId);
      const current = runningByProduct.get(key) || 0;
      const next = current + row.inQty - row.outQty;
      runningByProduct.set(key, next);
      return {
        ...row,
        runningQty: next
      };
    });

    const buildExpirySnapshot = () => {
      const productMap = new Map(products.map((product) => [String(product._id), product]));
      const lotsByProduct = new Map();
      const getProductId = (item) => String(item.product?._id || item.product || '');
      const getEntryTime = (dateValue, createdAtValue) => {
        const dateTime = new Date(dateValue).getTime() || 0;
        const createdTime = new Date(createdAtValue || dateValue).getTime() || 0;
        return { dateTime, createdTime };
      };

      fifoPurchases.forEach((purchase) => {
        (purchase.items || []).forEach((item, itemIndex) => {
          const productKey = getProductId(item);
          const product = productMap.get(productKey);
          const expiryDate = item.expiryDate ? new Date(item.expiryDate) : null;
          const quantity = toNumber(item.quantity);
          if (!productKey || !product?.trackExpiry || !expiryDate || Number.isNaN(expiryDate.getTime()) || quantity <= 0) return;

          if (!lotsByProduct.has(productKey)) {
            lotsByProduct.set(productKey, []);
          }

          const entryTime = getEntryTime(purchase.purchaseDate, purchase.createdAt);
          lotsByProduct.get(productKey).push({
            productId: productKey,
            expiryDate,
            remainingQty: quantity,
            dateTime: entryTime.dateTime,
            createdTime: entryTime.createdTime,
            itemIndex
          });
        });
      });

      lotsByProduct.forEach((lots) => {
        lots.sort((a, b) => (
          a.dateTime - b.dateTime
          || a.createdTime - b.createdTime
          || a.itemIndex - b.itemIndex
        ));
      });

      const fifoMovements = [];
      const pushMovement = (entry, dateField, direction) => {
        (entry.items || []).forEach((item, itemIndex) => {
          const productKey = getProductId(item);
          const quantity = toNumber(item.quantity);
          if (!productKey || quantity <= 0) return;
          const product = productMap.get(productKey);
          if (!product?.trackExpiry) return;

          const entryTime = getEntryTime(entry[dateField], entry.createdAt);
          fifoMovements.push({
            productId: productKey,
            quantity,
            direction,
            dateTime: entryTime.dateTime,
            createdTime: entryTime.createdTime,
            itemIndex
          });
        });
      };

      fifoSales.forEach((sale) => pushMovement(sale, 'saleDate', 'out'));
      fifoPurchaseReturns.forEach((purchaseReturn) => pushMovement(purchaseReturn, 'voucherDate', 'out'));
      fifoSaleReturns.forEach((saleReturn) => pushMovement(saleReturn, 'voucherDate', 'in'));

      fifoMovements.sort((a, b) => (
        a.dateTime - b.dateTime
        || a.createdTime - b.createdTime
        || a.itemIndex - b.itemIndex
      ));

      const consumedByProduct = new Map();

      fifoMovements.forEach((movement) => {
        if (movement.direction === 'in') {
          let quantityToRestore = movement.quantity;
          const consumedLots = consumedByProduct.get(movement.productId) || [];

          while (quantityToRestore > 0 && consumedLots.length > 0) {
            const lastConsumed = consumedLots[consumedLots.length - 1];
            const restoredQty = Math.min(lastConsumed.quantity, quantityToRestore);
            lastConsumed.lot.remainingQty += restoredQty;
            lastConsumed.quantity -= restoredQty;
            quantityToRestore -= restoredQty;

            if (lastConsumed.quantity <= 0) {
              consumedLots.pop();
            }
          }
          return;
        }

        let quantityToConsume = movement.quantity;
        const lots = lotsByProduct.get(movement.productId) || [];

        for (const lot of lots) {
          if (quantityToConsume <= 0) break;
          if (lot.remainingQty <= 0) continue;
          const consumedQty = Math.min(lot.remainingQty, quantityToConsume);
          lot.remainingQty -= consumedQty;
          quantityToConsume -= consumedQty;

          if (!consumedByProduct.has(movement.productId)) {
            consumedByProduct.set(movement.productId, []);
          }
          consumedByProduct.get(movement.productId).push({ lot, quantity: consumedQty });
        }
      });

      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const alertUntil = new Date(today);
      alertUntil.setDate(alertUntil.getDate() + 30);
      const snapshot = new Map();

      lotsByProduct.forEach((lots, productKey) => {
        const remainingLots = lots
          .filter((lot) => lot.remainingQty > 0)
          .sort((a, b) => a.expiryDate - b.expiryDate);
        const expiredLots = remainingLots.filter((lot) => lot.expiryDate < today);
        const expiringLots = remainingLots.filter((lot) => lot.expiryDate >= today && lot.expiryDate <= alertUntil);
        const nearestLot = remainingLots[0] || null;
        const nearestExpiryDate = nearestLot?.expiryDate || null;
        const sameExpiryQty = nearestExpiryDate
          ? remainingLots
            .filter((lot) => lot.expiryDate.toISOString().slice(0, 10) === nearestExpiryDate.toISOString().slice(0, 10))
            .reduce((sum, lot) => sum + toNumber(lot.remainingQty), 0)
          : 0;

        snapshot.set(productKey, {
          nearestExpiryDate,
          nearestExpiryQty: sameExpiryQty,
          expiryDaysLeft: nearestExpiryDate ? Math.ceil((nearestExpiryDate - today) / 86400000) : null,
          expiredQty: expiredLots.reduce((sum, lot) => sum + toNumber(lot.remainingQty), 0),
          expiringQty30: expiringLots.reduce((sum, lot) => sum + toNumber(lot.remainingQty), 0),
          expiryStatus: expiredLots.length > 0
            ? 'expired'
            : expiringLots.length > 0
              ? 'expiring-soon'
              : nearestLot
                ? 'ok'
                : 'none'
        });
      });

      return snapshot;
    };

    const expirySnapshot = buildExpirySnapshot();

    const currentStock = products
      .filter((p) => (!productId || String(p._id) === String(productId)))
      .map((p) => {
        const expiry = expirySnapshot.get(String(p._id)) || {};
        return {
          productId: p._id,
          productName: p.name,
          currentStock: toNumber(p.currentStock),
          minStockLevel: toNumber(p.minStockLevel || 0),
          unit: p.unit || 'pcs',
          purchasePrice: toNumber(p.purchasePrice || 0),
          salePrice: toNumber(p.salePrice || 0),
          trackExpiry: Boolean(p.trackExpiry),
          nearestExpiryDate: expiry.nearestExpiryDate || null,
          nearestExpiryQty: toNumber(expiry.nearestExpiryQty),
          expiryDaysLeft: expiry.expiryDaysLeft ?? null,
          expiredQty: toNumber(expiry.expiredQty),
          expiringQty30: toNumber(expiry.expiringQty30),
          expiryStatus: expiry.expiryStatus || (p.trackExpiry ? 'none' : 'not-tracked')
        };
      });

    res.status(200).json({
      success: true,
      count: ledger.length,
      data: {
        ledger,
        currentStock
      }
    });
  } catch (error) {
    console.error('Stock ledger error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Error fetching stock ledger'
    });
  }
};
