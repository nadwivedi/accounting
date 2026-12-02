const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');

const PAGE = { width: 595.28, height: 841.89, marginX: 30, top: 30, bottom: 800 };
const CONTENT_WIDTH = PAGE.width - (PAGE.marginX * 2);

const COLORS = {
  blue: '#144b96',
  blueSoft: '#e8eff9',
  slate: '#1e293b',
  text: '#334155',
  muted: '#64748b',
  line: '#d9e2ec',
  zebra: '#f8fafc',
  red: '#b91c1c',
  green: '#15803d'
};

// Date | Particulars | Debit | Credit | Balance
const COLS = [
  { key: 'date', label: 'DATE', width: 52, align: 'left' },
  { key: 'particulars', label: 'PARTICULARS', width: 263, align: 'left' },
  { key: 'debit', label: 'DEBIT (Dr)', width: 70, align: 'right' },
  { key: 'credit', label: 'CREDIT (Cr)', width: 70, align: 'right' },
  { key: 'balance', label: 'BALANCE', width: 80, align: 'right' }
];
const CELL_PAD = 5;

const toNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const formatAmount = (value) => toNumber(value).toLocaleString('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

const formatRs = (value) => `Rs ${formatAmount(value)}`;

const formatDate = (value) => {
  if (!value) return '-';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '-';
  return `${String(parsed.getDate()).padStart(2, '0')}/${String(parsed.getMonth() + 1).padStart(2, '0')}/${parsed.getFullYear()}`;
};

const formatBalance = (value) => {
  const amount = toNumber(value);
  if (Math.abs(amount) < 0.005) return '0.00';
  return `${formatAmount(Math.abs(amount))} ${amount > 0 ? 'Dr' : 'Cr'}`;
};

const formatQuantity = (qty, unit) => {
  const u = String(unit || '').trim();
  const lower = u.toLowerCase();
  if (lower === 'hrs' || lower === 'hour' || lower === 'hours') {
    const totalMins = Math.round(toNumber(qty) * 60);
    const hours = Math.floor(totalMins / 60);
    const minutes = totalMins % 60;
    if (hours && minutes) return `${hours}h ${minutes}m`;
    if (hours) return `${hours}h`;
    return `${minutes}m`;
  }
  const qtyText = toNumber(qty).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  return u ? `${qtyText} ${u}` : qtyText;
};

const TYPE_LABELS = {
  sale_cash: 'Cash Sale',
  sale_partial: 'Partial Sale',
  sale_credit: 'Credit Sale',
  sale: 'Sale',
  purchase_cash: 'Cash Purchase',
  purchase_partial: 'Partial Purchase',
  purchase_credit: 'Credit Purchase',
  purchase: 'Purchase',
  receipt: 'Payment Received',
  payment: 'Payment Made',
  'sale return': 'Sale Return',
  'purchase return': 'Purchase Return',
  'sale discount': 'Discount Allowed',
  'purchase discount': 'Discount Received',
  'opening balance': 'Opening Balance'
};

const getTypeLabel = (type) => {
  const normalized = String(type || '').trim().toLowerCase();
  if (TYPE_LABELS[normalized]) return TYPE_LABELS[normalized];
  return normalized ? normalized.charAt(0).toUpperCase() + normalized.slice(1) : 'Entry';
};

const isSaleType = (type) => /^sale(_|$)/.test(String(type || ''));
const isPurchaseType = (type) => /^purchase(_|$)/.test(String(type || ''));

// Split each ledger entry into debit / credit so that debit - credit = impact.
// A bill paid on the spot shows the bill on one side and the payment on the other.
const getDebitCredit = (entry) => {
  const amount = toNumber(entry.amount);
  const paid = toNumber(entry.paidAmount);

  if (isSaleType(entry.type)) return { debit: amount, credit: paid };
  if (isPurchaseType(entry.type)) return { debit: paid, credit: amount };

  const impact = toNumber(entry.impact);
  return impact >= 0 ? { debit: impact, credit: 0 } : { debit: 0, credit: -impact };
};

const getBusinessProfile = (user = {}) => ({
  companyName: String(user.companyName || '').trim() || 'Accounts',
  email: String(user.email || '').trim(),
  phone: String(user.phone || '').trim(),
  address: [user.address?.street, user.address?.city, user.address?.state, user.address?.pincode]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(', '),
  gstNumber: String(user.gstNumber || '').trim(),
  upiId: String(user.bankDetails?.upiId || '').trim()
});

const buildParticularLines = (entry) => {
  const lines = [];
  const ref = entry.refNumber && entry.refNumber !== '-' ? `  #${entry.refNumber}` : '';
  lines.push({ text: `${getTypeLabel(entry.type)}${ref}`, font: 'Helvetica-Bold', size: 8.5, color: COLORS.slate });

  const items = Array.isArray(entry.items) ? entry.items : [];
  if (items.length > 0) {
    lines.push({ kind: 'items', items, billAmount: toNumber(entry.amount) });
  }

  if (isSaleType(entry.type) || isPurchaseType(entry.type)) {
    const paid = toNumber(entry.paidAmount);
    if (paid > 0) {
      lines.push({
        text: `Paid ${formatAmount(paid)}${toNumber(entry.balance) > 0.005 ? ` | Due ${formatAmount(entry.balance)}` : ''}`,
        font: 'Helvetica-Oblique',
        size: 7.5,
        color: COLORS.muted
      });
    }
  }

  if (entry.method) {
    lines.push({ text: `Mode: ${entry.method}`, font: 'Helvetica', size: 7.5, color: COLORS.muted });
  }

  if (entry.note && entry.type !== 'opening balance') {
    lines.push({ text: `Note: ${entry.note}`, font: 'Helvetica-Oblique', size: 7.5, color: COLORS.muted });
  }

  return lines;
};

// Item sub-table inside the Particulars cell: Item | Qty | Rate | Amount
const ITEM_FONT_SIZE = 7.5;
const getItemCols = (width) => {
  const qty = 46;
  const rate = 46;
  const amount = 54;
  return { name: width - qty - rate - amount, qty, rate, amount };
};

const getItemTotals = (block) => {
  const itemsTotal = block.items.reduce((sum, item) => sum + toNumber(item.total), 0);
  const adjustment = block.billAmount - itemsTotal;
  return { itemsTotal, adjustment, showAdjustment: Math.abs(adjustment) >= 0.01 };
};

const measureItemsBlock = (doc, block, width) => {
  const cols = getItemCols(width);
  doc.font('Helvetica').fontSize(ITEM_FONT_SIZE);
  const rowsHeight = block.items.reduce((sum, item, index) => (
    sum + Math.max(10, doc.heightOfString(`${index + 1}. ${item.productName || 'Item'}`, { width: cols.name - 2 }) + 2)
  ), 0);
  const { showAdjustment } = getItemTotals(block);
  return 4 + 11 + rowsHeight + (showAdjustment ? 30 : 11) + 4;
};

const drawItemsBlock = (doc, block, x, y, width) => {
  const cols = getItemCols(width);
  let cy = y + 2;

  const drawCells = (values, { font = 'Helvetica', color = COLORS.text } = {}) => {
    doc.font(font).fontSize(ITEM_FONT_SIZE).fillColor(color);
    let cx = x;
    const heights = values.map((value, index) => {
      const colWidth = [cols.name, cols.qty, cols.rate, cols.amount][index];
      if (value) {
        doc.text(value, cx + 1, cy, { width: colWidth - 2, align: index === 0 ? 'left' : 'right' });
      }
      const h = value ? doc.heightOfString(value, { width: colWidth - 2 }) : 0;
      cx += colWidth;
      return h;
    });
    return Math.max(10, ...heights) + 2;
  };

  // header
  doc.rect(x, cy, width, 10).fill('#e2e8f0');
  doc.font('Helvetica-Bold').fontSize(7).fillColor(COLORS.muted);
  [['ITEM', cols.name, 'left'], ['QTY', cols.qty, 'right'], ['RATE', cols.rate, 'right'], ['AMOUNT', cols.amount, 'right']]
    .reduce((cx, [label, w, align]) => {
      doc.text(label, cx + 1, cy + 2, { width: w - 2, align });
      return cx + w;
    }, x);
  cy += 11;

  block.items.forEach((item, index) => {
    cy += drawCells([
      `${index + 1}. ${item.productName || 'Item'}`,
      formatQuantity(item.quantity, item.unit),
      formatAmount(item.unitPrice),
      formatAmount(item.total)
    ]);
  });

  doc.moveTo(x, cy).lineTo(x + width, cy).lineWidth(0.5).strokeColor('#cbd5e1').stroke();
  cy += 1;

  const { itemsTotal, adjustment, showAdjustment } = getItemTotals(block);
  const labelWidth = cols.name + cols.qty + cols.rate;
  const drawTotalLine = (label, value, bold) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(ITEM_FONT_SIZE).fillColor(bold ? COLORS.slate : COLORS.muted);
    doc.text(label, x, cy + 1, { width: labelWidth - 2, align: 'right' });
    doc.text(value, x + labelWidth + 1, cy + 1, { width: cols.amount - 2, align: 'right' });
    cy += 10;
  };

  if (showAdjustment) {
    drawTotalLine(`Items Total (${block.items.length})`, formatAmount(itemsTotal));
    drawTotalLine(adjustment > 0 ? 'Tax / Charges' : 'Discount', `${adjustment > 0 ? '+' : '-'}${formatAmount(Math.abs(adjustment))}`);
    drawTotalLine('Bill Total', formatAmount(block.billAmount), true);
  } else {
    drawTotalLine(`Total (${block.items.length} item${block.items.length > 1 ? 's' : ''})`, formatAmount(block.billAmount), true);
  }

  return cy + 3;
};

const measureLines = (doc, lines, width) => lines.reduce((height, line) => {
  if (line.kind === 'items') return height + measureItemsBlock(doc, line, width);
  doc.font(line.font).fontSize(line.size);
  return height + doc.heightOfString(line.text, { width }) + 1.5;
}, 0);

const drawTableHeader = (doc, y) => {
  doc.rect(PAGE.marginX, y, CONTENT_WIDTH, 20).fill(COLORS.blue);
  let x = PAGE.marginX;
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8);
  COLS.forEach((col) => {
    doc.text(col.label, x + CELL_PAD, y + 6, { width: col.width - (CELL_PAD * 2), align: col.align });
    x += col.width;
  });
  return y + 20;
};

const drawPageFooter = (doc, profile) => {
  doc
    .fillColor(COLORS.muted)
    .font('Helvetica')
    .fontSize(7.5)
    .text(
      `${profile.companyName} | Computer generated statement | Dr = receivable from party, Cr = payable to party`,
      PAGE.marginX,
      PAGE.height - 28,
      { width: CONTENT_WIDTH, align: 'center', lineBreak: false }
    );
};

const drawHeader = (doc, { profile, party, fromDate, toDate }) => {
  let y = PAGE.top;

  doc.fillColor(COLORS.blue).font('Helvetica-Bold').fontSize(17)
    .text(profile.companyName.toUpperCase(), PAGE.marginX, y, { width: 330 });
  y = doc.y + 2;

  doc.fillColor(COLORS.text).font('Helvetica').fontSize(8.5);
  [
    profile.address,
    [profile.phone && `Phone: ${profile.phone}`, profile.email && `Email: ${profile.email}`].filter(Boolean).join(' | '),
    profile.gstNumber && `GSTIN: ${profile.gstNumber}`
  ].filter(Boolean).forEach((line) => {
    doc.text(line, PAGE.marginX, y, { width: 330 });
    y = doc.y + 1;
  });

  doc.fillColor('#7c8ca3').font('Helvetica-Bold').fontSize(16)
    .text('LEDGER STATEMENT', PAGE.width - PAGE.marginX - 220, PAGE.top, { width: 220, align: 'right' });
  doc.fillColor(COLORS.text).font('Helvetica').fontSize(8.5)
    .text(`Generated on ${formatDate(new Date())}`, PAGE.width - PAGE.marginX - 220, PAGE.top + 22, { width: 220, align: 'right' });

  y = Math.max(y, PAGE.top + 40) + 8;
  doc.moveTo(PAGE.marginX, y).lineTo(PAGE.width - PAGE.marginX, y).lineWidth(1).strokeColor(COLORS.line).stroke();
  y += 10;

  // Party block (left) and period (right)
  const blockTop = y;
  doc.fillColor(COLORS.blue).font('Helvetica-Bold').fontSize(9).text('ACCOUNT OF:', PAGE.marginX, y);
  y = doc.y + 2;
  doc.fillColor(COLORS.slate).font('Helvetica-Bold').fontSize(11).text(party?.name || '-', PAGE.marginX, y, { width: 300 });
  y = doc.y + 1;
  doc.fillColor(COLORS.text).font('Helvetica').fontSize(8.5);
  [
    party?.mobile && `Mobile: ${party.mobile}`,
    [party?.address, party?.state, party?.pincode].filter(Boolean).join(', ')
  ].filter(Boolean).forEach((line) => {
    doc.text(line, PAGE.marginX, y, { width: 300 });
    y = doc.y + 1;
  });

  const periodText = fromDate || toDate
    ? `${fromDate ? formatDate(fromDate) : 'Beginning'} to ${toDate ? formatDate(toDate) : formatDate(new Date())}`
    : `All transactions till ${formatDate(new Date())}`;
  doc.fillColor(COLORS.blue).font('Helvetica-Bold').fontSize(9)
    .text('PERIOD:', PAGE.width - PAGE.marginX - 220, blockTop, { width: 220, align: 'right' });
  doc.fillColor(COLORS.slate).font('Helvetica-Bold').fontSize(9.5)
    .text(periodText, PAGE.width - PAGE.marginX - 220, blockTop + 13, { width: 220, align: 'right' });

  return Math.max(y, blockTop + 40) + 8;
};

const drawSummary = (doc, y, { openingBalance, totalDebit, totalCredit, closingBalance }) => {
  const boxes = [
    { label: 'Opening Balance', value: formatBalance(openingBalance), color: COLORS.slate },
    { label: 'Total Debit', value: formatAmount(totalDebit), color: COLORS.slate },
    { label: 'Total Credit', value: formatAmount(totalCredit), color: COLORS.slate },
    {
      label: closingBalance > 0.005 ? 'Closing (Receivable)' : closingBalance < -0.005 ? 'Closing (Payable)' : 'Closing Balance',
      value: formatBalance(closingBalance),
      color: closingBalance > 0.005 ? COLORS.red : COLORS.green
    }
  ];
  const gap = 8;
  const boxWidth = (CONTENT_WIDTH - (gap * (boxes.length - 1))) / boxes.length;

  boxes.forEach((box, index) => {
    const x = PAGE.marginX + (index * (boxWidth + gap));
    doc.roundedRect(x, y, boxWidth, 38, 4).fill(COLORS.blueSoft);
    doc.fillColor(COLORS.muted).font('Helvetica-Bold').fontSize(7.5)
      .text(box.label.toUpperCase(), x + 8, y + 7, { width: boxWidth - 16 });
    doc.fillColor(box.color).font('Helvetica-Bold').fontSize(10.5)
      .text(`Rs ${box.value}`, x + 8, y + 20, { width: boxWidth - 16 });
  });

  return y + 50;
};

const drawRow = (doc, y, row, index) => {
  const particularsWidth = COLS[1].width - (CELL_PAD * 2);
  const linesHeight = measureLines(doc, row.lines, particularsWidth);
  const height = Math.max(20, linesHeight + 10);

  doc.rect(PAGE.marginX, y, CONTENT_WIDTH, height).fill(index % 2 === 0 ? '#ffffff' : COLORS.zebra);

  let x = PAGE.marginX;
  const textY = y + 5;

  doc.fillColor(COLORS.text).font('Helvetica').fontSize(8)
    .text(row.date, x + CELL_PAD, textY, { width: COLS[0].width - (CELL_PAD * 2) });
  x += COLS[0].width;

  let lineY = textY;
  row.lines.forEach((line) => {
    if (line.kind === 'items') {
      lineY = drawItemsBlock(doc, line, x + CELL_PAD, lineY, particularsWidth);
      return;
    }
    doc.fillColor(line.color).font(line.font).fontSize(line.size)
      .text(line.text, x + CELL_PAD, lineY, { width: particularsWidth });
    lineY = doc.y + 1.5;
  });
  x += COLS[1].width;

  [
    { value: row.debit ? formatAmount(row.debit) : '', color: COLORS.slate, col: COLS[2] },
    { value: row.credit ? formatAmount(row.credit) : '', color: COLORS.slate, col: COLS[3] },
    { value: row.balance, color: row.balanceValue > 0.005 ? COLORS.red : COLORS.green, col: COLS[4], bold: true }
  ].forEach(({ value, color, col, bold }) => {
    doc.fillColor(color).font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5)
      .text(value, x + CELL_PAD, textY, { width: col.width - (CELL_PAD * 2), align: 'right' });
    x += col.width;
  });

  doc.moveTo(PAGE.marginX, y + height).lineTo(PAGE.width - PAGE.marginX, y + height)
    .lineWidth(0.5).strokeColor(COLORS.line).stroke();

  return height;
};

/**
 * Stream a party ledger statement PDF.
 * @param {object} params
 * @param {Array} params.entries  ledger entries inside the period (chronological)
 * @param {number} params.openingBalance balance brought forward before the period
 */
const streamPartyLedgerPdf = async (output, { user, party, entries, openingBalance = 0, fromDate, toDate }) => {
  const profile = getBusinessProfile(user);

  let running = openingBalance;
  let totalDebit = 0;
  let totalCredit = 0;

  const rows = [];
  if (Math.abs(openingBalance) >= 0.005 || entries.length === 0) {
    rows.push({
      date: fromDate ? formatDate(fromDate) : '-',
      lines: [{ text: 'Balance Brought Forward', font: 'Helvetica-Bold', size: 8.5, color: COLORS.slate }],
      debit: 0,
      credit: 0,
      balance: formatBalance(openingBalance),
      balanceValue: openingBalance
    });
  }

  entries.forEach((entry) => {
    const { debit, credit } = getDebitCredit(entry);
    totalDebit += debit;
    totalCredit += credit;
    running += debit - credit;
    rows.push({
      date: entry.type === 'opening balance' && !fromDate ? '-' : formatDate(entry.date),
      lines: buildParticularLines(entry),
      debit,
      credit,
      balance: formatBalance(running),
      balanceValue: running
    });
  });

  const closingBalance = running;

  // Newest entries first (same as the party ledger page); balance brought forward ends up at the bottom.
  rows.reverse();

  let qrBuffer = null;
  if (profile.upiId && closingBalance > 0.005) {
    const params = new URLSearchParams({
      pa: profile.upiId,
      pn: profile.companyName,
      am: closingBalance.toFixed(2),
      cu: 'INR',
      tn: `Ledger dues ${party?.name || ''}`.trim()
    });
    qrBuffer = await QRCode.toBuffer(`upi://pay?${params.toString()}`, { margin: 1, width: 180 });
  }

  const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true, info: { Title: `Ledger - ${party?.name || ''}` } });
  doc.pipe(output);

  let y = drawHeader(doc, { profile, party, fromDate, toDate });
  y = drawSummary(doc, y, { openingBalance, totalDebit, totalCredit, closingBalance });
  y = drawTableHeader(doc, y);

  rows.forEach((row, index) => {
    const particularsWidth = COLS[1].width - (CELL_PAD * 2);
    const rowHeight = Math.max(20, measureLines(doc, row.lines, particularsWidth) + 10);
    if (y + rowHeight > PAGE.bottom) {
      doc.addPage({ size: 'A4', margin: 0 });
      y = drawTableHeader(doc, PAGE.top);
    }
    y += drawRow(doc, y, row, index);
  });

  // Totals row
  if (y + 24 > PAGE.bottom) {
    doc.addPage({ size: 'A4', margin: 0 });
    y = PAGE.top;
  }
  doc.rect(PAGE.marginX, y, CONTENT_WIDTH, 22).fill(COLORS.blue);
  let x = PAGE.marginX + COLS[0].width;
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8.5)
    .text('TOTAL / CLOSING BALANCE', x + CELL_PAD, y + 7, { width: COLS[1].width - (CELL_PAD * 2) });
  x += COLS[1].width;
  [formatAmount(totalDebit), formatAmount(totalCredit), formatBalance(closingBalance)].forEach((value, index) => {
    const col = COLS[2 + index];
    doc.text(value, x + CELL_PAD, y + 7, { width: col.width - (CELL_PAD * 2), align: 'right' });
    x += col.width;
  });
  y += 34;

  // Closing note + optional UPI QR
  const closingText = closingBalance > 0.005
    ? `Amount due from you: ${formatRs(closingBalance)}. Kindly clear the pending dues at the earliest.`
    : closingBalance < -0.005
      ? `Amount payable to you: ${formatRs(Math.abs(closingBalance))}.`
      : 'Your account is fully settled. Thank you for your business!';

  const blockHeight = qrBuffer ? 120 : 30;
  if (y + blockHeight > PAGE.bottom) {
    doc.addPage({ size: 'A4', margin: 0 });
    y = PAGE.top;
  }

  doc.fillColor(closingBalance > 0.005 ? COLORS.red : COLORS.green).font('Helvetica-Bold').fontSize(10)
    .text(closingText, PAGE.marginX, y, { width: qrBuffer ? 380 : CONTENT_WIDTH });

  if (qrBuffer) {
    const qrX = PAGE.width - PAGE.marginX - 100;
    doc.image(qrBuffer, qrX, y, { width: 100, height: 100 });
    doc.fillColor(COLORS.blue).font('Helvetica-Bold').fontSize(8.5)
      .text(`Scan to pay ${formatRs(closingBalance)}`, qrX - 20, y + 104, { width: 140, align: 'center' });
    doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8.5)
      .text(`UPI: ${profile.upiId}`, PAGE.marginX, y + 30, { width: 380 });
  }

  // Footer + page numbers on every page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    drawPageFooter(doc, profile);
    doc.fillColor(COLORS.muted).font('Helvetica').fontSize(7.5)
      .text(`Page ${i - range.start + 1} of ${range.count}`, PAGE.marginX, PAGE.height - 18, {
        width: CONTENT_WIDTH,
        align: 'center',
        lineBreak: false
      });
  }

  doc.end();
};

module.exports = { streamPartyLedgerPdf };
