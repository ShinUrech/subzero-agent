// Subzero statement anonymizer. Runs ON THE USER'S DEVICE (browser), never sends anything anywhere.
//
// Input: a bank statement as CSV text (any bank layout we could study) or as text lines from a PDF.
// Output: only what Subzero needs to find subscriptions, in a small CSV ("Date,Description,Amount,Currency"):
//   - only spending that repeats at a regular rhythm (weekly ... yearly) at about the same price;
//   - descriptions with names, IBANs, card numbers, e-mails, phone numbers and reference codes cut out;
//   - nothing from the statement header (name, address, account number, balances) and no other column.
// Plus a report of everything that was removed, for the privacy screen.
//
// Pure functions, no DOM, no network. Works in the browser (window.SZAnon) and in Node tests (globalThis.SZAnon).
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- text and numbers
  const fold = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

  /** Bytes -> text. UTF-8 first; banks like PostFinance still export Windows-1252, so fall back to it (umlauts survive). */
  function decode(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b).replace(/^﻿/, ''); }
    catch { return new TextDecoder('windows-1252').decode(b); }
  }

  /** "59,00 S" / "1.200,00 H" / "12.00 CR" / "S 59,00": the Soll/Haben or debit/credit letter written next to the number -> 'debit' | 'credit' | null (same rule as src/audit.ts). */
  function mark(raw) {
    const t = String(raw == null ? '' : raw).trim();
    const m = /(?:^|[\d\s.,)])([A-Za-z]{1,6})\s*$/.exec(t) || /^\s*([A-Za-z]{1,5})\s*[-+(]?\s*\d/.exec(t);
    const w = m && m[1] ? m[1].toUpperCase() : '';
    return !w ? null : /^(?:S|SOLL|D|DR|DB|DEBIT)$/.test(w) ? 'debit' : /^(?:H|HABEN|C|CR|CREDIT)$/.test(w) ? 'credit' : null;
  }
  /**
   * "1'234.50", "1.234,50", "1,234", "-18.90", "18.90-", "(18.90)", "CHF -18.90", "18,90 €", "9 408,58", "12.00 CR", "1.200,00 H" -> number, else NaN.
   * A single separator followed by exactly three digits is a thousands separator ("1,234" and "1.234" are both 1234), unless the integer part is 0.
   * S/D/Soll/Debit/DR is money out (negative), H/C/Haben/Credit/CR money in. Every dash variant (U+2010..2015, U+2212) is a minus sign.
   */
  function parseAmount(raw) {
    let t = String(raw == null ? '' : raw).trim();
    if (!t || !/\d/.test(t)) return NaN;
    if (/[a-z]{4,}/i.test(t.replace(/\b(CHF|EUR|USD|GBP|SGD|CAD|AUD|INR|SEK|NOK|DKK|PLN|CZK|HUF|JPY|CR|DR|SOLL|HABEN)\b/gi, ''))) return NaN;   // words: not an amount
    t = t.replace(/[\u2010-\u2015\u2212]/g, '-');
    const mk = mark(t);
    const neg = mk === 'debit' || (mk !== 'credit' && (/^\(.*\)$/.test(t) || /^-|-\s*$|^[^\d-]*-\s*\d/.test(t)));
    t = t.replace(/[^\d.,' \u00a0\u202f]/g, '').replace(/[ '\u00a0\u202f]/g, '');
    if (!t) return NaN;
    const lastDot = t.lastIndexOf('.'), lastCom = t.lastIndexOf(',');
    if (lastDot >= 0 && lastCom >= 0) t = lastCom > lastDot ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
    else if (lastDot >= 0 || lastCom >= 0) {
      const parts = t.split(lastDot >= 0 ? '.' : ','), tail = parts[parts.length - 1];
      t = parts.length > 2 || (tail.length === 3 && parts[0] !== '0' && parts[0] !== '') ? parts.join('') : parts.join('.');
    }
    const n = Number(t);
    return Number.isFinite(n) && t !== '' ? (neg ? -n : n) : NaN;
  }

  const MONTHS = {
    jan: 1, january: 1, januar: 1, janvier: 1, janv: 1, januari: 1, gennaio: 1, gen: 1, enero: 1, ene: 1, 'jän': 1, jaen: 1,
    feb: 2, february: 2, februar: 2, fevrier: 2, fevr: 2, fev: 2, februari: 2, febbraio: 2, febrero: 2,
    mar: 3, march: 3, maerz: 3, marz: 3, mars: 3, maart: 3, mrt: 3, marzo: 3, mär: 3,
    apr: 4, april: 4, avril: 4, avr: 4, aprile: 4, abril: 4, abr: 4,
    may: 5, mai: 5, mei: 5, maggio: 5, mag: 5, mayo: 5,
    jun: 6, june: 6, juni: 6, juin: 6, giugno: 6, giu: 6, junio: 6,
    jul: 7, july: 7, juli: 7, juillet: 7, juil: 7, luglio: 7, lug: 7, julio: 7,
    aug: 8, august: 8, aout: 8, augustus: 8, agosto: 8, ago: 8,
    sep: 9, sept: 9, september: 9, septembre: 9, settembre: 9, set: 9, septiembre: 9,
    oct: 10, october: 10, oktober: 10, octobre: 10, okt: 10, ottobre: 10, ott: 10, octubre: 10,
    nov: 11, november: 11, novembre: 11, noviembre: 11,
    dec: 12, december: 12, dezember: 12, decembre: 12, dez: 12, dicembre: 12, dic: 12, diciembre: 12,
  };
  const monthOf = (w) => MONTHS[fold(w).replace(/\.$/, '')] || 0;
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (y, m, d) => y + '-' + pad(m) + '-' + pad(d);
  const valid = (y, m, d) => { if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1990 && y <= 2100)) return false; const x = new Date(Date.UTC(y, m - 1, d)); return x.getUTCMonth() === m - 1; };
  const y4 = (y) => (y < 100 ? 2000 + y : y);

  /**
   * One date string -> {y,m,d} (y may be 0 when the text has no year). `order` is 'dmy' or 'mdy' for 01/02/2026-style dates.
   * Accepts ISO, 20260131, dd.mm.yyyy, dd/mm/yy, mm/dd/yyyy, "02 janv. 25", "1 mei", "Jan 12, 2026", "12-Jan-2026", with a time after it.
   */
  function parseDateParts(raw, order) {
    const t = fold(raw).replace(/\s+/g, ' ').replace(/,/g, ' ');
    if (!t.trim()) return null;
    const out = (m, y, mo, d) => ({ y, m: mo, d, len: m[0].replace(/\s+$/, '').length });
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?=[ t]|$)/.exec(t);
    if (m) return out(m, +m[1], +m[2], +m[3]);
    m = /^(\d{4})(\d{2})(\d{2})(?= |$)/.exec(t);
    if (m) return out(m, +m[1], +m[2], +m[3]);
    m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?=[^\d]|$)/.exec(t);
    if (m) { const a = +m[1], b = +m[2]; const mdy = order === 'mdy' ? a <= 12 : a <= 12 && b > 12; return mdy ? out(m, y4(+m[3]), a, b) : out(m, y4(+m[3]), b, a); }
    m = /^(\d{4})[./](\d{1,2})[./](\d{1,2})/.exec(t);
    if (m) return out(m, +m[1], +m[2], +m[3]);
    m = /^(\d{1,2})[./](\d{1,2})\.?(?= |$)/.exec(t);   // 01.05 or 01/05: no year
    if (m) { const a = +m[1], b = +m[2]; return order === 'mdy' ? out(m, 0, a, b) : out(m, 0, b, a); }
    m = /^(\d{1,2})\.?[ -]([a-zäû]{3,10})\.?(?:[ -](\d{4}|\d{2})(?![\d.,]))?(?= |$)/.exec(t);
    if (m && monthOf(m[2])) return out(m, m[3] ? y4(+m[3]) : 0, monthOf(m[2]), +m[1]);
    m = /^([a-z]{3,10})\.? +(\d{1,2}) *(?: +(\d{4}))?(?= |$)/.exec(t);
    if (m && monthOf(m[1])) return out(m, m[3] ? +m[3] : 0, monthOf(m[1]), +m[2]);
    return null;
  }
  function toIsoDate(raw, order, refYear) {
    const p = parseDateParts(raw, order);
    if (!p) return null;
    const y = p.y || refYear || 0;
    return y && valid(y, p.m, p.d) ? iso(y, p.m, p.d) : null;
  }
  const days = (a, b) => (Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5;

  // ---------------------------------------------------------------- CSV
  function parseCsv(text, sep) {
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
      if (c === '"' && cell.trim() === '') { cell = ''; q = true; }
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.map((r) => r.map((x) => x.trim()));
  }
  /** The separator that gives the most lines with the same (>1) number of fields. */
  function detectSep(text) {
    const head = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 60).join('\n');
    let best = ',', bestScore = -1;
    for (const sep of [';', ',', '\t', '|']) {
      const counts = parseCsv(head, sep).map((r) => r.length).filter((n) => n > 1);
      if (!counts.length) continue;
      const freq = new Map(); for (const n of counts) freq.set(n, (freq.get(n) || 0) + 1);
      const [mode, hits] = [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
      const score = hits * Math.log2(mode + 1);
      if (score > bestScore) { bestScore = score; best = sep; }
    }
    return best;
  }

  // Column names, many languages. Checked on the folded (lower case, no accents) header cell.
  const R = {
    balance: /saldo|balance|solde|kontostand|running|closing|guthaben/,
    dateGood: /^(date|datum|data|fecha|dato|dat\.?|day)$|book|buchung|transaction date|trans\.? ?date|transaktion|started|post(ing|ed)? ?date|abschluss|booked|operation|operazione|transactie|tag|time ?stamp|date de|data contabile|fecha (de )?operacion|datum transactie/,
    dateWeak: /completed|valu|wertstellung|interest|rente|process|settle|date|datum|fecha|data/,
    merchant: /merchant|payee|beneficiar|empfang|empf\.|zahlungsempfanger|counterpart|tegenrekening naam|naam|^name$|opposing|commercant|haendler|handler|recipient|destinatario|esercente|creditor name|partner ?name|gegenpartei/,
    text: /desc|beschreib|buchungstext|^text|texte|details?|libell|avis|verwendung|zahlungszweck|narrat|omschrijving|mededeling|causale|concepto|motivo|particulars|transaction$|memo|zweck|subject/,
    notText: /ref|nummer|number|\bnr\b|\bno\.?$|\bid\b|iban|bic|swift|account|konto|rekening|compte|conto|card|karte|mandat|e2e|end.?to|category|kategorie|tag|emoji|receipt|address|adresse|locality|ort|city|currency|wahrung|devise/,
    amount: /amount|betrag|montant|importo|importe|bedrag|valeur|summe|umsatz|einzelbetrag|kwota|belopp|beløb|value|^\$|^chf$|^eur$|^usd$|^gbp$/,
    amountBad: /original|local|foreign|fremd|exchange|fee|gebuhr|frais|tax|steuer|wechsel/,
    debit: /debit|soll|belastung|lastschrift|ausgang|withdrawal|paid out|money out|charges?\b|cheques? et debits|addebit|cargo|uitgaven|outflow|spent|ausgabe|outgoing|\bout\b|sortant|ausgehend|uscita/,
    credit: /credit|haben|gutschrift|eingang|deposit|paid in|money in|depots|accredit|abono|inflow|received|incoming|\bin\b|entrant|eingehend|entrata/,
    currency: /currency|wahrung|^whg|devise|ccy|moneda|^valuta$|munt/,
    type: /^type$|transaction type|transaktionstyp|buchungsart|bewegungstyp|activity type|art der|tipo|soort|operation type|^product$/,
    state: /^state$|^status$|^etat$|^zustand$/,
    iban: /iban|account|konto|rekening|compte|conto|cuenta|bic|swift|sort ?code|card|karte|kaart|carte/,
    person: /name|holder|inhaber|payer|auftraggeber|titulaire|naam|owner|zahlungspflichtig|sender|recipient|empf/,
    ref: /ref|\bid\b|nummer|number|\bnr\b|mandat|creditor|glaubiger|e2e|end.?to|receipt|notes?|memo|tags?|emoji|address|adresse|locality|category|kategorie|label|spaces|wise|transaction id/,
  };
  const INDICATOR = /^(d|c|dr|cr|dbit|crdt|debit|credit|af|bij|s|h|soll|haben|-|\+|debet|credito|debito|in|out)$/i;
  /** Payment processors: the real merchant is in the next description field. */
  const PROCESSOR = /^(paypal|stripe|klarna|google pay|apple pay|sumup|adyen|payrexx|datatrans|twint)\b/i;

  // Bank-side words for money that is not spending on a service: transfers, cash, top-ups, salary, refunds, taxes.
  const TRANSFER = /\b(dauerauftrag|standing order|ordre permanent|ordine permanente|virement|uberweisung|ueberweisung|transfer|overboeking|overschrijving|bijschrijving|payment to|payment from|zahlung an|zahlung von|paynow|tikkie|betaalverzoek|zelle|venmo|bizum|interac|e-?transfer|sepa credit|sepa-gutschrift|gutschrift|salary|salaris|lohn|salaire|gehalt|stipend|e-?banking order|kontouebertrag|kontoubertrag|ausgleich|exchanged? to|exchange|change en|wechsel|top.?up|recharge|aufladung|vers le compte|from savings|to savings|pocket|vault|refund|ruckerstattung|remboursement|rimborso|reversal|storno|interest|zinsen|interets|dividend|tax refund|internal transfer|own account|eigenubertrag|personal transfer)\b/;
  const TWINT_P2P = /\btwint\b.*\b(an|von|to|from|a|de|send|sent|received|erhalten|gesendet)\b/;
  const CASH = /\b(atm|cash|bargeld|geldautomat|geldbezug|bancomat|retrait|withdrawal|distributeur|gab\b|cajero|pinautomaat|geldautomaat|bargeldbezug)\b/;
  const TYPE_OUT = /transfer|topup|top.?up|exchange|atm|cash|card_refund|refund|reward|interest|fee|tax|incoming|income|gutschrift|uberweisung|virement|dauerauftrag|salary|deposit|withdrawal|outgoing transfer|incoming transfer|credit transfer|twint/;
  const TYPE_KEEP = /card|kart|purchase|payment|direct debit|lastschrift|debit|lsv|e-?bill|ebill|subscription|abo|mastercard|visa|maestro|einkauf|achat/;
  const BAD_STATE = /revert|declin|fail|pending|cancel|annul|storn|refus|rejected/;

  /** Common given names (CH, DE, FR, IT, EN, ES, PT, NL, Nordic, Balkan, Turkish, Arabic, South Asian, East Asian romanised). */
  const GIVEN = new Set(('anna laura sarah lea lena julia nina lisa sara maria elena sofia sophie emma mia lara alina jana jasmin vanessa nicole sandra andrea claudia barbara monika ursula daniela petra sabine katharina christina eva martina simone stefanie melanie michelle jessica jennifer emily olivia charlotte amelia ella grace chloe lucy hannah zoe isabel isabelle camille manon chloé léa clara marie louise juliette alice ines giulia francesca chiara valentina martina alessia federica paola lucia carmen ana marta paula irene beatriz ines joana mariana ingrid astrid karin kristina helena hanna noor fatima aisha amina yasmin leila mariam zeynep elif ayse emine priya ananya divya pooja neha aisha mei li ying xin yan jing wei hui yuki sakura aiko hana min ji seo '
    + 'hans peter thomas michael daniel andreas martin stefan christian markus marco luca lukas jonas leon noah elias david simon jan tim tom ben paul felix max moritz nico nils fabian florian julian sebastian tobias patrick dominik philipp matthias alexander benjamin samuel adrian oliver james john robert william richard joseph charles george henry jack harry oscar ethan liam lucas mason logan jacob pierre jean louis nicolas antoine julien hugo theo mathieu francois olivier guillaume alessandro giuseppe giovanni francesco matteo lorenzo andrea davide stefano carlos juan jose luis miguel pedro pablo diego javier sergio joao tiago rui bruno erik lars sven anders mikael johan nikola marko stefan ivan dragan milan mehmet ahmet mustafa ali emre murat burak mohammed mohamed ahmed omar youssef hassan karim rahul amit arjun vikram rohan sanjay raj wei jun hao ming chen kenji hiroshi takashi minh duc hung kevin brian jason ryan eric steven mark chris andrew matthew justin brandon tyler shin vincent axel shinnosuke sebastian'
  ).split(' '));
  const BUSINESS = /\.(com|ch|de|net|io|co|tv|fr|it|app)\b|\b(ag|gmbh|sa|sarl|ltd|inc|llc|bv|nv|ab|plc|co|club|studio|shop|store|fitness|gym|verlag|media|digital|online|services?|cloud|music|plus|premium|pro|tv|games?|apotheke|bank|versicherung|insurance)\b|[&*+@0-9]/i;
  /** "Anna Keller", "KELLER ANNA", "Hans Muster Miete": a person, not a service. */
  function looksLikePerson(text) {
    const words = fold(text).replace(/[^a-z\- ]/g, ' ').split(/\s+/).filter(Boolean);
    if (!words.length || words.length > 4 || BUSINESS.test(text)) return false;
    return words.slice(0, 2).some((w) => GIVEN.has(w));
  }

  // ---------------------------------------------------------------- scrubbing descriptions
  const CARD_PREFIX = /\b(card payment|card purchase|card transaction of|issued by|carte|kartenzahlung|kartenkauf|einkauf|kauf|achat|paiement|payment|purchase|debit card|debitkarte|kreditkarte|visa debit|visa|mastercard|maestro|pos|ec|lastschrift|sepa direct debit|sepa lastschrift|direct debit|basislastschrift|e-?commerce|online|shopping|dienstleistung|zahlung|paiement par carte|acquisto|compra|betaling|betaalautomaat|sepa|lsv|e-?rechnung|ebill|debit|karten?|nr|vom|du|am|le|on|at|chf|eur|usd|gbp|giro|post|e-?finance|belastung|bezug|transaction|transaktion|einzug|recurring|abo|subscription|kontoauszug|twint)\b/g;

  /** Cuts personal tokens out of one description. `names` are full name phrases of the account holder. `tally` counts what was cut. */
  function scrub(text, names, tally) {
    let s = ' ' + String(text || '') + ' ';
    const cut = (re, key) => { s = s.replace(re, () => { if (tally) tally[key] = (tally[key] || 0) + 1; return ' '; }); };
    for (const n of names || []) if (n.length >= 5) cut(new RegExp('\\b' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+') + '\\b', 'gi'), 'names');
    // US direct debits (ACH) name the person the payment is for: Bank of America "INDN:JANE DOE", Chase "IND NAME:JANE DOE".
    // That person need not be the account holder, so the field is cut whatever it holds (up to the next field).
    cut(/\b(?:INDN|IND\s+NAME|RECEIVER\s+NAME|RECV\s+NAME)\s*:\s*.*?(?=\s+(?:CO\s+ID|CO\s+ENTRY|ORIG|SEC|TRN|TRACE|EED|DES|PPD|WEB|CCD|TEL|PMT\s+INFO)\b|\s+CO\b|\s*$)/gi, 'names');
    cut(/\b(?:IND\s+ID|ORIG\s+ID|CO\s+ID|TRACE#?|TRN|EED|ID)\s*:\s*\S+/gi, 'refs');
    cut(/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/gi, 'ibans');
    cut(/\b(?:karten?|cards?|cartes?|kaart|carta)\s*(?:nr\.?|no\.?|number|nummer|n°)?\s*[:#]?\s*[\dXx*•.]{4,}[\d]*/gi, 'cards');
    cut(/\b\d{4}[ -]?(?:[Xx*•]{4}|\d{4})[ -]?(?:[Xx*•]{4}|\d{4})[ -]?\d{4}\b/g, 'cards');
    cut(/[Xx*•]{3,}[ -]?\d{2,4}\b/g, 'cards');
    cut(/[\w.+-]+@[\w-]+(\.[\w-]+)*/g, 'emails');   // also UPI handles (name@bank)
    cut(/https?:\/\/\S+/gi, 'refs');
    cut(/(?:\+|00)\d[\d ()/.-]{7,}\d/g, 'phones');
    cut(/\b0\d{2}[ /.-]?\d{3}[ .-]?\d{2}[ .-]?\d{2}\b/g, 'phones');
    cut(/\b(?:ref(?:erence|erenz)?|mandat(?:e|sreferenz)?|end-?to-?end|e2e|trx|tx|txn|auth|beleg|transaction|transaktions?-?nr|order|bestellung|invoice|rechnung|kunden-?nr|customer|contract|vertrag|id)\b\.?\s*(?:nr\.?|no\.?|id)?\s*[:#]?\s*[A-Z0-9][A-Z0-9/._-]{3,}/gi, 'refs');
    cut(/\b\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?\b/g, 'refs');
    cut(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, 'refs');
    cut(/\b(?=[A-Z0-9]*\d[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,}\b/gi, 'refs');
    cut(/\b\d{4,}\b/g, 'refs');
    // Leftover ACH field labels and entry codes ("DES:", "CO", "PPD", "WEB") say nothing about the merchant.
    s = s.replace(/\b(?:CO\s+ENTRY\s+DESCR|DES|SEC|PMT\s+INFO)\s*:\s*\S*|\bDESC\s+DATE\s*:\s*\d*/gi, ' ').replace(/\b(?:CO|PPD|WEB|CCD|TEL|PMT)\b(?=\s*$|\s+(?:PPD|WEB|CCD|TEL|CO)\b)/g, ' ').replace(/\b(?:PPD|WEB|CCD|TEL)\b/g, ' ').replace(/\bORIG\s+CO\s+NAME\s*:\s*/gi, ' ');
    s = s.replace(/\s*[,;:|#]\s*(?=[,;:|#]|\s*$)/g, ' ').replace(/^\s*[,;:|#/-]+/, '').replace(/[,;:|#/-]+\s*$/, '');
    return s.replace(/\s+/g, ' ').trim();
  }
  /** Grouping key for a merchant: lower case, no numbers, no payment-method words. */
  function merchantKey(text) {
    return fold(text).replace(CARD_PREFIX, ' ').replace(/\b(nr|no|ref|www|com|ch|de|net|org|co|uk|eu|fr|it|ag|gmbh|sa|ltd|inc|llc|bv|nv|ab|sarl|plc|zurich|zuerich|bern|basel|geneve|geneva|lausanne|luzern|dublin|london|amsterdam|stockholm|luxembourg|los gatos|san francisco|berlin|munchen|paris|cork|ireland|irl|gbr|che|deu|lux|nld|swe|usa)\b/g, ' ')
      .replace(/[0-9]+/g, ' ').replace(/[^a-z+& ]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 4).join(' ');
  }

  // ---------------------------------------------------------------- personal data in the statement header
  const HOLDER_LABEL = /^(name|account ?holder|kontoinhaber(in)?|inhaber(in)?|titulaire|titular|intestatario|rekeninghouder|customer|kunde|client|cliente|owner|account name|kontobezeichnung|beneficiary)\b/;
  const NOT_A_NAME = /\b(bank|banque|banca|statement|auszug|releve|rekeningafschrift|account|konto|compte|summary|page|seite|balance|saldo|solde|period|zeitraum|periode|branch|division|retail|private|personal|current|savings|checking|business|premier|currency|iban|bic|total|date|datum|opening|closing|deposits?|transactions?|details?|overview|information|switzerland|schweiz|suisse|netherlands|singapore|canada|the|for|and|your|our|with|ltd|inc|ag|gmbh|sa|nv|bv|pte|limited)\b/i;
  /** Phrases that look like a person's name ("Jean Morin", "SANNE HENDRIKS") in header lines, to cut from descriptions. */
  function namePhrases(lines) {
    const out = new Set();
    lines.forEach((cells, i) => {
      const joined = cells.filter(Boolean);
      for (let k = 0; k < joined.length; k++) {
        const label = fold(joined[k]).replace(/[:.]$/, '');
        if (HOLDER_LABEL.test(label)) {
          const v = (joined[k].split(':')[1] || joined[k + 1] || ((lines[i + 1] || [])[0]) || '').trim();
          if (v && !/\d/.test(v) && v.length <= 60) out.add(v.replace(/^(herr|frau|mr\.?|mrs\.?|ms\.?|m\.|mme|madame|monsieur|dr\.?)\s+/i, ''));
        }
      }
      for (const c of joined) {
        const v = c.trim();
        if (v.length > 4 && v.length <= 40 && /^[A-Za-zÀ-ɏ'.-]+(?: [A-Za-zÀ-ɏ'.-]+){1,3}$/.test(v) && !NOT_A_NAME.test(v) && v.split(' ').every((w) => /^[A-ZÀ-Þ]/.test(w))) out.add(v.replace(/^(herr|frau|mr\.?|mrs\.?|ms\.?|dr\.?)\s+/i, ''));
      }
    });
    return [...out].filter((n) => n.split(/\s+/).length >= 2).slice(0, 12);
  }

  // ---------------------------------------------------------------- reading a CSV into transactions
  function roleOf(name) {
    const f = fold(name).replace(/[\s_]+/g, ' ');
    if (!f) return 'empty';
    if (R.balance.test(f)) return 'balance';
    if (R.state.test(f)) return 'state';
    if (R.currency.test(f) && !/date|datum/.test(f)) return 'currency';
    const hasD = R.debit.test(f), hasC = R.credit.test(f);
    if (R.amount.test(f) && !R.amountBad.test(f) && !/date/.test(f)) return hasD && !hasC ? 'debit' : hasC && !hasD ? 'credit' : 'amount';
    if (/date|datum|fecha|data\b|dat\b|^tag$|time|valuta|booked|completed|started/.test(f) && !R.amountBad.test(f) && !/type|art$|name|desc/.test(f)) return 'date';
    if (hasD && hasC) return 'indicator?';
    if (hasD && !R.text.test(f)) return 'debit';
    if (hasC && !R.text.test(f)) return 'credit';
    if (R.type.test(f)) return 'type';
    if (R.merchant.test(f) && !R.notText.test(f.replace(/name/, ''))) return 'merchant';
    if (R.text.test(f) && !R.notText.test(f)) return 'text';
    return 'other';
  }
  function dropKind(name) {
    const f = fold(name);
    if (R.balance.test(f)) return 'balance';
    if (R.iban.test(f)) return 'account';
    if (R.person.test(f)) return 'names';
    if (R.ref.test(f)) return 'references';
    return 'other';
  }

  /** dmy or mdy, decided by the values (13/02 can only be dmy, 02/13 only mdy). */
  function dateOrder(values) {
    let dmy = 0, mdy = 0;
    for (const v of values) { const m = /^(\d{1,2})[./-](\d{1,2})[./-]\d{2,4}/.exec(String(v).trim()); if (m) { if (+m[1] > 12) dmy++; if (+m[2] > 12) mdy++; } }
    return mdy > dmy ? 'mdy' : 'dmy';
  }

  function readCsv(text) {
    const sep = /^sep=(.)\s*$/im.test(text.slice(0, 20)) ? text.slice(4, 5) : detectSep(text);
    const body = text.replace(/^sep=.\s*\r?\n/i, '');
    const rows = parseCsv(body, sep).filter((r) => r.some((c) => c !== ''));
    if (rows.length < 2) throw new Error('This file has no transactions we can read.');

    // Header row: the line with the most column names we know, followed by lines that start with a date in that column.
    // Searched in the whole file: some exports (Revolut's consolidated statement) put hundreds of summary lines first.
    const heads = [];
    for (let i = 0; i < Math.min(rows.length - 1, 5000); i++) {
      const roles = rows[i].map(roleOf);
      // "Money in/out", "Argent entrant/sortant": one signed amount column (or an in/out indicator, decided by its values later)
      const nDate = roles.filter((r) => r === 'date').length, nAmt = roles.filter((r) => r === 'amount' || r === 'debit' || r === 'credit' || r === 'indicator?').length;
      const nText = roles.filter((r) => r === 'text' || r === 'merchant').length;
      if (!nDate || !nAmt || rows[i].some((c) => Number.isFinite(parseAmount(c)) && /\d[.,]\d{2}\b/.test(c))) continue;
      const di = roles.indexOf('date');
      const follow = rows.slice(i + 1, i + 6).filter((r) => r.length >= rows[i].length - 1 && parseDateParts(r[di] || '', 'dmy')).length;
      const score = nDate + nAmt * 2 + nText * 2 + follow * 3;
      if (follow) heads.push({ i, score });
    }
    const best = heads.reduce((m, x) => (!m || x.score > m.score ? x : m), null);
    // Several transaction tables in one file (one per account or currency, e.g. Revolut's consolidated statement): each is read
    // with its own header row, and the rows are merged.
    const tables = best ? heads.filter((x) => x.score >= best.score * 0.5) : [];
    if (tables.length > 1) {
      const parts = [];
      tables.forEach((t, k) => {
        try { parts.push(readTable(rows.slice(t.i, k + 1 < tables.length ? tables[k + 1].i : rows.length), sep, 0, k === 0 ? rows.slice(0, t.i) : [])); }
        catch { /* a table without the columns we need (an interest or fee summary) */ }
      });
      if (parts.length) {
        const main = parts.reduce((m, p) => (p.tx.length > m.tx.length ? p : m));
        return { format: 'csv', sep, tx: parts.flatMap((p) => p.tx), unreadable: parts.reduce((n, p) => n + p.unreadable, 0), headerLines: parts[0].headerLines,
          droppedColumns: parts.flatMap((p) => p.droppedColumns).filter((c, i, a) => a.findIndex((x) => x.name === c.name) === i),
          names: [...new Set(parts.flatMap((p) => p.names))], columns: main.columns };
      }
    }
    return readTable(rows, sep, best ? best.i : null, best ? rows.slice(0, best.i) : null);
  }
  // ---------------------------------------------------------------- bank presets
  // Known Swiss export layouts by their real column titles, the same table as BANK_PRESETS in src/audit.ts (sources there; tests/bank-presets.test.ts
  // keeps the two equal). When a header row has all of a preset's `sig` titles, its date, description and amount columns are taken from the preset
  // instead of being guessed. `{CCY}` stands for a currency code. (`spending`: the sign of money out, used when the amounts alone do not say it.)
  const BANK_PRESETS = [
    { bank: 'UBS', sig: ['Abschlussdatum', 'Transaktions-Nr.', 'Beschreibung1', 'Belastung', 'Gutschrift'], date: ['Buchungsdatum', 'Abschlussdatum'], text: ['Beschreibung1', 'Beschreibung2', 'Beschreibung3'], debit: 'Belastung', credit: 'Gutschrift' },
    { bank: 'UBS', sig: ['Abschlussdatum', 'Transaktions-Nr.', 'Beschreibung1', 'Transaktionsbetrag'], date: ['Buchungsdatum', 'Abschlussdatum'], text: ['Beschreibung1', 'Beschreibung2', 'Beschreibung3'], amount: 'Transaktionsbetrag' },
    { bank: 'UBS', sig: ["Data dell'operazione", 'N. di transazione', 'Descrizione1', 'Importo della transazione'], date: ['Data di contabilizzazione', 'Data di registrazione', "Data dell'operazione"], text: ['Descrizione1', 'Descrizione2', 'Descrizione3'], amount: 'Importo della transazione', spending: 'negative' },
    { bank: 'UBS', sig: ['Banking relationship', 'Transaction no.', 'Description 1', 'Debit', 'Credit'], date: ['Booking date', 'Trade date'], text: ['Description 1', 'Description 2', 'Description 3'], debit: 'Debit', credit: 'Credit' },
    { bank: 'UBS', sig: ['Bankbeziehung', 'Transaktions-Nr.', 'Beschreibung 1', 'Belastung', 'Gutschrift'], date: ['Buchungsdatum', 'Abschluss'], text: ['Beschreibung 1', 'Beschreibung 2', 'Beschreibung 3'], debit: 'Belastung', credit: 'Gutschrift' },
    { bank: 'UBS', sig: ['Kontonummer', 'Valuta', 'Buchungsdatum', 'Währung', 'Betrag', 'Buchungstext'], date: ['Buchungsdatum'], text: ['Buchungstext'], amount: 'Betrag', spending: 'negative' },
    { bank: 'Credit Suisse', sig: ['Buchungsdatum', 'Text', 'Belastung', 'Gutschrift', 'Valutadatum'], date: ['Buchungsdatum'], text: ['Text'], debit: 'Belastung', credit: 'Gutschrift' },
    { bank: 'PostFinance', sig: ['Avisierungstext', 'Gutschrift in {CCY}', 'Lastschrift in {CCY}'], date: ['Datum'], text: ['Avisierungstext'], debit: 'Lastschrift in {CCY}', credit: 'Gutschrift in {CCY}', type: 'Bewegungstyp' },
    { bank: 'PostFinance', sig: ['Notification text', 'Credit in {CCY}', 'Debit in {CCY}'], date: ['Date'], text: ['Notification text'], debit: 'Debit in {CCY}', credit: 'Credit in {CCY}', type: 'Booking type' },
    { bank: 'PostFinance', sig: ['Texte de notification', 'Crédit en {CCY}', 'Débit en {CCY}'], date: ['Date'], text: ['Texte de notification'], debit: 'Débit en {CCY}', credit: 'Crédit en {CCY}', type: 'Type de transaction' },
    { bank: 'PostFinance', sig: ['Testo di avviso', 'Accredito in {CCY}', 'Addebito in {CCY}'], date: ['Data'], text: ['Testo di avviso'], debit: 'Addebito in {CCY}', credit: 'Accredito in {CCY}', type: 'Tipo di movimento' },
    { bank: 'ZKB', sig: ['ZKB-Referenz', 'Buchungstext', 'Belastung {CCY}', 'Gutschrift {CCY}'], date: ['Datum'], text: ['Buchungstext'], debit: 'Belastung {CCY}', credit: 'Gutschrift {CCY}' },
    { bank: 'Raiffeisen', sig: ['Booked At', 'Text', 'Credit/Debit Amount'], date: ['Booked At'], text: ['Text'], amount: 'Credit/Debit Amount', spending: 'negative' },
    { bank: 'Revolut', sig: ['Type', 'Started Date', 'Completed Date', 'Description', 'Amount', 'State'], date: ['Started Date', 'Completed Date'], text: ['Description'], amount: 'Amount', type: 'Type', spending: 'negative' },
    { bank: 'Neon', sig: ['Date', 'Amount', 'Original amount', 'Original currency', 'Description', 'Subject', 'Spaces'], date: ['Date'], text: ['Description'], amount: 'Amount', spending: 'negative' },
    { bank: 'Yuh', sig: ['DATE', 'ACTIVITY TYPE', 'ACTIVITY NAME', 'DEBIT', 'DEBIT CURRENCY', 'CREDIT'], date: ['DATE'], text: ['ACTIVITY NAME'], debit: 'DEBIT', credit: 'CREDIT', type: 'ACTIVITY TYPE' },
  ];
  const titleKey = (s) => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
  function titleAt(names, title) {
    if (!title) return -1;
    const want = titleKey(title), cur = want.indexOf('{ccy}');
    return names.findIndex((n) => { const k = titleKey(n); return cur < 0 ? k === want : k.length === want.length - 2 && k.startsWith(want.slice(0, cur)) && k.endsWith(want.slice(cur + 5)) && /^[a-z]{3}$/.test(k.slice(cur, cur + 3)); });
  }
  const presetFor = (names) => BANK_PRESETS.find((p) => p.sig.every((t) => titleAt(names, t) >= 0)) || null;

  /** One transaction table: rows, with the header row at index hi (null: no header row, the columns are guessed from the values). */
  function readTable(rows, sep, hi, preRows) {
    let header, names, roles, start, pre;
    if (hi != null) {
      start = hi + 1; header = rows[hi]; pre = preRows;
      names = header;
      roles = header.map(roleOf);
    } else {
      // No header row (Wells Fargo, TD, ABN AMRO...): guess the columns from the values.
      const n = mostCommon(rows.map((r) => r.length));
      const data = rows.filter((r) => r.length === n);
      if (!data.length || n < 2) throw new Error('Could not find the date, description and amount columns in this file.');
      start = rows.indexOf(data[0]); pre = rows.slice(0, start);
      roles = guessRoles(data, n);
      names = roles.map((r, i) => 'Column ' + (i + 1));
      header = names;
    }
    const data = rows.slice(start).filter((r) => r.length >= Math.max(2, header.length - 2));
    // Columns named "Valuta" are a currency in Dutch/Italian and a date in German: the values decide. Same for "?" indicator columns.
    roles = roles.map((r, i) => {
      const vals = data.slice(0, 40).map((x) => x[i] || '').filter(Boolean);
      if (!vals.length) return r === 'date' ? 'other' : r;
      if (r === 'date' && vals.filter((v) => /^[A-Z]{3}$/.test(v)).length > vals.length / 2) return 'currency';
      if (vals.every((v) => INDICATOR.test(v.trim()))) return 'indicator';
      if (r === 'indicator?') return 'amount';
      if ((r === 'other' || r === 'type') && vals.filter((v) => /^[A-Z]{3}$/.test(v)).length > vals.length * 0.8 && /cur|w|dev|valuta|ccy|munt/i.test(fold(names[i]))) return 'currency';
      return r;
    });
    const preset = hi != null ? presetFor(names) : null;
    if (preset) {
      const at = (t) => titleAt(names, t);
      const d = (preset.date || []).map(at).find((i) => i >= 0 && data.slice(0, 40).some((r) => parseDateParts(r[i] || '', 'dmy')));
      if (d != null) { roles = roles.map((r) => (r === 'date' ? 'other' : r)); roles[d] = 'date'; }
      const ts = (preset.text || []).map(at).filter((i) => i >= 0);
      if (ts.length) { roles = roles.map((r) => (r === 'text' || r === 'merchant' ? 'other' : r)); for (const i of ts) roles[i] = 'text'; }
      const money = [[preset.debit, 'debit'], [preset.credit, 'credit'], [preset.amount, 'amount']].map(([t, role]) => [at(t), role]).filter(([i]) => i >= 0);
      if (money.length) { roles = roles.map((r) => (/^(?:amount|debit|credit|indicator\??)$/.test(r) ? 'other' : r)); for (const [i, role] of money) roles[i] = role; }
      const ty = at(preset.type); if (ty >= 0) roles[ty] = 'type';
    }
    const pick = (role) => roles.map((r, i) => (r === role ? i : -1)).filter((i) => i >= 0);
    const dateCols = pick('date');
    const di = dateCols.sort((a, b) => dateRank(names[b]) - dateRank(names[a]))[0];
    const textCols = [...pick('merchant'), ...pick('text')];
    const amountCols = pick('amount'), debitCol = pick('debit')[0], creditCol = pick('credit')[0];
    const ai = amountCols.sort((a, b) => fillRate(data, b) - fillRate(data, a))[0];
    if (di == null || (ai == null && debitCol == null)) throw new Error('Could not find the date and amount columns in this file.');
    if (!textCols.length) { const o = roles.map((r, i) => i).filter((i) => roles[i] === 'other' && textRate(data, i) > 0.5); if (o.length) textCols.push(o.sort((a, b) => textLen(data, b) - textLen(data, a))[0]); }
    if (!textCols.length) throw new Error('Could not find a description column in this file.');
    const ci = pick('currency')[0], ti = pick('type')[0], si = pick('state')[0], ii = pick('indicator')[0];
    const order = dateOrder(data.map((r) => r[di]));
    const used = new Set([di, ...textCols, ai, debitCol, creditCol, ci, ti, si, ii].filter((x) => x != null));
    const dropped = header.map((h, i) => (used.has(i) || !String(h).trim() ? null : { name: h, kind: roles[i] === 'balance' ? 'balance' : dropKind(h) })).filter(Boolean);
    // Account owner names that sit in a column ("Account name", "Kontoinhaber"): cut those phrases from descriptions too.
    const ownerCols = header.map((h, i) => (/account ?name|holder|inhaber|owner|titulaire/.test(fold(h)) ? i : -1)).filter((i) => i >= 0);
    const owners = new Set(); for (const i of ownerCols) for (const r of data.slice(0, 50)) if (r[i] && !/\d/.test(r[i])) owners.add(r[i]);

    const tx = [];
    let unreadable = 0;
    for (const r of data) {
      const date = toIsoDate(r[di] || '', order);
      let amount = NaN, side = null, plus = false;
      if (ii != null && ai != null) {
        const n = Math.abs(parseAmount(r[ai])); const ind = fold(r[ii]);
        if (Number.isFinite(n)) { amount = /^(d|dr|dbit|debit|af|s|soll|debet|debito|-|out)$/.test(ind) ? -n : n; side = 'ind'; }
      } else if (debitCol != null || creditCol != null) {
        const d = debitCol != null ? parseAmount(r[debitCol]) : NaN, c = creditCol != null ? parseAmount(r[creditCol]) : NaN;
        if (Number.isFinite(d) && d !== 0) { amount = -Math.abs(d); side = 'dc'; }
        else if (Number.isFinite(c) && c !== 0) { amount = Math.abs(c); side = 'dc'; }
        else if (ai != null) amount = parseAmount(r[ai]);
      } else { amount = parseAmount(r[ai]); if (mark(r[ai])) side = 'ind'; else if (/^\s*\+/.test(r[ai])) plus = true; }   // a S/H or CR/DR letter, or an explicit "+", says which way the money went
      let text = '';
      for (const k of textCols) { const v = (r[k] || '').trim(); if (v) { text = text ? text + ' ' + v : v; if (!PROCESSOR.test(text) && text.length > 3) break; } }
      const full = textCols.map((k) => (r[k] || '').trim()).filter(Boolean).join(' | ');
      if (!date || !Number.isFinite(amount) || !text) { if (r.some((c) => c)) unreadable++; continue; }
      tx.push({ date, text, full, amount, currency: ci != null ? String(r[ci] || '').toUpperCase().slice(0, 3) : '', type: ti != null ? r[ti] : '', state: si != null ? r[si] : '', side, plus });
    }
    return { format: 'csv', sep, tx, unreadable, bank: preset ? preset.bank : null, spending: preset ? preset.spending || null : null, headerLines: pre.length, droppedColumns: dropped, names: [...namePhrases(pre), ...owners], columns: { date: names[di], text: textCols.map((i) => names[i]), amount: ai != null ? names[ai] : null, debit: debitCol != null ? names[debitCol] : null, credit: creditCol != null ? names[creditCol] : null } };
  }
  const dateRank = (n) => { const f = fold(n); return R.dateGood.test(f) && !/valu|wertstell|interest|rente|completed|process/.test(f) ? 3 : /completed|process/.test(f) ? 2 : 1; };
  const fillRate = (data, i) => data.filter((r) => Number.isFinite(parseAmount(r[i]))).length;
  const textRate = (data, i) => data.filter((r) => /[a-z]{3}/i.test(r[i] || '')).length / data.length;
  const textLen = (data, i) => new Set(data.map((r) => r[i])).size;
  function mostCommon(xs) { const f = new Map(); for (const x of xs) f.set(x, (f.get(x) || 0) + 1); return [...f.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0]; }
  function guessRoles(data, n) {
    const roles = Array(n).fill('other');
    const sample = data.slice(0, 60);
    const rate = (i, f) => sample.filter((r) => f(r[i] || '')).length / sample.length;
    const dates = [...Array(n).keys()].map((i) => [i, rate(i, (v) => !!parseDateParts(v, 'dmy') && !/^\d+([.,]\d+)?$/.test(v.trim()))]).filter(([, x]) => x > 0.8);
    if (dates.length) roles[dates[0][0]] = 'date';
    const nums = [...Array(n).keys()].filter((i) => roles[i] === 'other' && rate(i, (v) => v === '' || (Number.isFinite(parseAmount(v)) && /\d[.,]\d{2}$/.test(v.replace(/\s/g, '')))) > 0.9 && rate(i, (v) => v !== '') > 0.3);
    // Two number columns that are never filled together: debit and credit. A column that is always filled and never negative after an amount: balance.
    if (nums.length >= 2 && sample.every((r) => !(r[nums[0]] && r[nums[1]]))) { roles[nums[0]] = 'debit'; roles[nums[1]] = 'credit'; if (nums[2] != null) roles[nums[2]] = 'balance'; }
    else if (nums.length) { roles[nums[0]] = 'amount'; for (const k of nums.slice(1)) roles[k] = 'balance'; }
    const texts = [...Array(n).keys()].filter((i) => roles[i] === 'other' && rate(i, (v) => /[a-z]{3}/i.test(v)) > 0.5).sort((a, b) => textLen(data, b) - textLen(data, a));
    if (texts.length) roles[texts[0]] = 'text';
    return roles;
  }

  // ---------------------------------------------------------------- reading PDF text lines into transactions
  /** pdf.js text items ({str, x, y, w, page}) -> lines of items sorted left to right. */
  function groupPdfItems(items) {
    const lines = [];
    const sorted = items.filter((it) => it.str && it.str.trim()).sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x);
    for (const it of sorted) {
      const l = lines.length && lines[lines.length - 1];
      if (l && l.page === it.page && Math.abs(l.y - it.y) <= 2.5) l.items.push(it); else lines.push({ page: it.page, y: it.y, items: [it] });
    }
    for (const l of lines) l.items.sort((a, b) => a.x - b.x);
    return lines;
  }
  const AMOUNT_TOKEN = /^[-+(]?\s?(?:[A-Z]{3}\s?|[$€£]\s?)?-?\d{1,3}(?:[ '.,  ]\d{3})*(?:[.,]\d{2})\s?(?:[$€£]|[A-Z]{3}|CR|DR|-)?\)?$/;
  /** Joins pdf.js items into tokens: "9" + "408,58" -> "9 408,58", "-218,55" + "€" -> "-218,55 €", split words of one phrase. */
  function tokens(line) {
    const out = [];
    for (const it of line.items) {
      const s = it.str.replace(/\s+/g, ' ').trim(), x = it.x, r = it.x + (it.w || s.length * 4.5);
      const prev = out[out.length - 1];
      const gap = prev ? x - prev.r : 99;
      if (prev && gap < 9 && /^-?\d{1,3}$/.test(prev.s) && /^\d{3}(?:[.,]\d{2})?\b/.test(s)) { prev.s += ' ' + s; prev.r = r; continue; }   // thousands split by a space
      if (prev && gap < 9 && /^[$€£]$|^(CHF|EUR|USD|GBP|CAD|SGD|CR|DR)$/.test(s) && AMOUNT_TOKEN.test(prev.s)) { prev.s += ' ' + s; prev.r = r; continue; }
      if (prev && gap < 4 && !AMOUNT_TOKEN.test(prev.s) && !AMOUNT_TOKEN.test(s)) { prev.s += (gap > 0.8 ? ' ' : '') + s; prev.r = r; continue; }
      out.push({ s, x, r });
    }
    return out;
  }
  const PDF_DATE_LABEL = /^(date|datum|data|fecha|post date|trans\.? date|transaction date|booking date|buchungsdatum|valuta|value date|date valeur|details|detalles|dettagli|interest date)\b/;
  function pdfHeaderRoles(toks) {
    const roles = toks.map((t) => {
      const f = fold(t.s);
      if (R.balance.test(f)) return 'balance';
      if (/withdraw|paid out|money out|debit|belastung|lastschrift|soll|cheques|charges|uitgaven|ausgang|addebit|cargo/.test(f)) return 'debit';
      if (/deposit|paid in|money in|credit|gutschrift|haben|depots|eingang|accredit|abono/.test(f)) return 'credit';
      if (/amount|betrag|montant|importo|importe|bedrag|^\$|^(chf|eur|usd)$/.test(f)) return 'amount';
      if (PDF_DATE_LABEL.test(f) || /^(date|datum)/.test(f)) return 'date';
      if (/desc|text|detail|libell|beschreib|counterparty|tegenpartij|merchant|payee|transaction|avis|omschrijving|particulars|narrat/.test(f)) return 'text';
      return null;
    });
    const has = (k) => roles.includes(k);
    return has('date') && (has('amount') || has('debit') || has('credit')) ? toks.map((t, i) => ({ role: roles[i], x: t.x, r: t.r, c: (t.x + t.r) / 2 })).filter((h) => h.role) : null;
  }

  function readPdfLines(lines) {
    // Year and day/month order for dates printed without them.
    const allText = lines.map((l) => l.items.map((i) => i.str).join(' ')).join('\n');
    const full = []; let dmyVotes = 0, mdyVotes = 0;
    for (const m of allText.matchAll(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})\b/g)) { if (+m[1] > 12) dmyVotes++; if (+m[2] > 12) mdyVotes++; }
    const order = mdyVotes > dmyVotes || (!dmyVotes && /\$|USD/.test(allText) && !/CAD|SGD|AUD/.test(allText)) ? 'mdy' : 'dmy';
    for (const m of allText.matchAll(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}[./]\d{4}|\d{1,2}\.? [A-Za-zà-û]{3,9}\.? \d{4}|[A-Za-z]{3,9}\.? \d{1,2},? \d{4})\b/g)) { const d = toIsoDate(m[0], order); if (d) full.push(d); }
    const ref = full.sort().pop() || null, refYear = ref ? +ref.slice(0, 4) : new Date().getFullYear();
    const yearFor = (p) => { if (p.y) return p.y; if (!ref) return refYear; const cand = iso(refYear, p.m, p.d); return days(ref, cand) > 40 ? refYear - 1 : refYear; };

    /** The date at the start of a line, and how many tokens it used; text glued to the date ("02 janv. 25 SKIP") is kept. */
    const lineDate = (toks) => {
      if (!toks.length || AMOUNT_TOKEN.test(toks[0].s) || !/^\d|^[a-z]{3}/i.test(toks[0].s)) return null;
      const s = toks.slice(0, 3).map((t) => t.s).join(' ');
      const p = parseDateParts(s, order);
      if (!p) return null;
      const y = yearFor(p);
      if (!valid(y, p.m, p.d)) return null;
      let pos = 0, used = 0, rest = '';
      for (const t of toks.slice(0, 3)) {
        const end = pos + t.s.length;
        if (end <= p.len) { used++; pos = end + 1; continue; }
        if (pos < p.len) { used++; rest = t.s.slice(p.len - pos).trim(); }
        break;
      }
      return { date: iso(y, p.m, p.d), used, rest };
    };
    // Pass 1: what is each line? A column header, a transaction (date + amount), a text line, or something else.
    const items = [];
    let header = null, firstHeaderAt = -1, unreadable = 0;
    const spaced = (toks) => toks.map((t) => t.s).join(' ').split(' ').filter((w) => w.length <= 2).length >= 0.6 * toks.map((t) => t.s).join(' ').split(' ').length;
    lines.forEach((line, li) => {
      const toks = tokens(line);
      if (!toks.length) return;
      const h = pdfHeaderRoles(toks.map((t) => ({ ...t, s: spaced([t]) && t.s.split(' ').length >= 3 ? t.s.replace(/ /g, '') : t.s })));
      if (h) { header = h; if (firstHeaderAt < 0) firstHeaderAt = li; items.push({ kind: 'header', page: line.page, y: line.y }); return; }
      const descMin = header ? Math.min(...header.filter((x) => x.role === 'text' || x.role === 'date').map((x) => x.x)) : 0;
      const amtMin = header ? Math.min(...header.filter((x) => /amount|debit|credit|balance/.test(x.role)).map((x) => x.x)) - 40 : Infinity;
      const descX = header ? (header.find((x) => x.role === 'text') || { x: descMin }).x : descMin;
      const d = lineDate(toks);
      if (d) {
        let rest = toks.slice(d.used);
        if (d.rest) rest.unshift({ s: d.rest, x: toks[d.used - 1].x + 1, r: toks[d.used - 1].r });
        // A second date (value or interest date) right after the first: under a date column, or "01.05" before the real amount.
        const dateCols = header ? header.filter((x) => x.role === 'date') : [];
        if (rest[0] && /^\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?\.?$|^\d{4}-\d{2}-\d{2}$/.test(rest[0].s) && parseDateParts(rest[0].s, order)
          && (dateCols.some((c) => Math.abs(c.x - rest[0].x) < 25) || rest.filter((t) => AMOUNT_TOKEN.test(t.s)).length > 1 || !AMOUNT_TOKEN.test(rest[0].s))) rest = rest.slice(1);
        const amounts = rest.filter((t) => AMOUNT_TOKEN.test(t.s) && /\d[.,]\d{2}/.test(t.s));
        const words = rest.filter((t) => !amounts.includes(t) && t.x < Math.max(amtMin, (amounts[0] || { x: Infinity }).x));
        if (!amounts.length) { unreadable++; items.push({ kind: 'other', page: line.page, y: line.y }); return; }
        let amount = NaN;
        if (header && header.some((x) => x.role === 'debit' || x.role === 'credit' || x.role === 'balance')) {
          for (const a of amounts) {
            const col = header.filter((x) => /amount|debit|credit|balance/.test(x.role)).sort((p, q) => Math.min(Math.abs(p.r - a.r), Math.abs(p.c - (a.x + a.r) / 2)) - Math.min(Math.abs(q.r - a.r), Math.abs(q.c - (a.x + a.r) / 2)))[0];
            const n = parseAmount(a.s);
            if (!col || col.role === 'balance' || !Number.isFinite(n)) continue;
            amount = col.role === 'debit' ? -Math.abs(n) : col.role === 'credit' ? Math.abs(n) : n;
            break;
          }
        } else amount = parseAmount(amounts[0].s);
        const mk = !header && mark(amounts[0].s);
        if (!Number.isFinite(amount)) { unreadable++; items.push({ kind: 'other', page: line.page, y: line.y }); return; }
        items.push({ kind: 'tx', page: line.page, y: line.y, parts: [{ y: line.y, s: words.map((t) => t.s).join(' ').trim() }],
          t: { date: d.date, text: '', amount, currency: '', type: '', state: '', side: header && header.some((x) => x.role === 'debit' || x.role === 'credit') ? 'dc' : mk ? 'ind' : null, plus: !header && /^\s*\+/.test(amounts[0].s) } });
        return;
      }
      const hasAmount = toks.some((t) => AMOUNT_TOKEN.test(t.s) && /\d[.,]\d{2}/.test(t.s));
      const s = toks.filter((t) => t.x < amtMin).map((t) => t.s).join(' ').trim();
      // Text in the description column, not a letter-spaced watermark ("S Y N T H E T I C").
      if (header && !hasAmount && toks[0].x >= descX - 6 && s && s.length < 80 && !spaced(toks)) items.push({ kind: 'text', page: line.page, y: line.y, s });
      else items.push({ kind: 'other', page: line.page, y: line.y });
    });

    // Pass 2: multi-line descriptions. Usually the lines under a transaction belong to it; some banks centre the date in a tall row,
    // so text also sits ABOVE its date line: then each text line goes to the nearest transaction.
    const centred = items.some((it, i) => it.kind === 'text' && items.slice(0, i).reverse().find((x) => x.page === it.page && x.kind !== 'text')?.kind === 'header');
    items.forEach((it, i) => {
      if (it.kind !== 'text') return;
      let prev = null, next = null;
      for (let k = i - 1; k >= 0 && items[k].page === it.page; k--) { if (items[k].kind === 'tx') { prev = items[k]; break; } if (items[k].kind !== 'text') break; }
      for (let k = i + 1; k < items.length && items[k].page === it.page; k++) { if (items[k].kind === 'tx') { next = items[k]; break; } if (items[k].kind !== 'text') break; }
      const to = centred ? (prev && next ? (Math.abs(prev.y - it.y) <= Math.abs(next.y - it.y) ? prev : next) : prev || next) : prev;
      if (to && to.parts.length < 5) to.parts.push({ y: it.y, s: it.s });
    });
    const tx = items.filter((it) => it.kind === 'tx').map((it) => ({ ...it.t, text: it.parts.sort((a, b) => b.y - a.y).map((p) => p.s).filter(Boolean).join(' ').trim() }));
    const pre = lines.slice(0, Math.max(firstHeaderAt, 0)).map((l) => tokens(l).map((t) => t.s));
    if (!tx.length) throw new Error('Could not find transactions in this PDF. If it is a scan (a picture), export a CSV from your e-banking instead.');
    return { format: 'pdf', tx, unreadable, headerLines: pre.length, droppedColumns: header ? header.filter((x) => x.role === 'balance').map(() => ({ name: 'Balance', kind: 'balance' })) : [], names: namePhrases(pre), columns: { dateOrder: order } };
  }

  // ---------------------------------------------------------------- what may leave: regular spending only
  /**
   * Services that are subscriptions whatever the rhythm: one charge from them is enough to keep it (a monthly bank statement has
   * only one Netflix charge). The cancel-page list (public/cancel-pages.json) plus Swiss and European services, with strict patterns:
   * "apple" alone would keep an Apple Store laptop, "railway" a train ticket, "claude" a transfer to someone called Claude.
   * Matched on the lower-case description without accents.
   */
  const KNOWN_SERVICES = [
    // video, music, audio books
    'netflix', 'spotify', 'disney ?(\\+|plus)', 'disneyplus', 'hulu', 'hbo ?max', 'max\\.com', 'paramount ?(\\+|plus)', 'peacock', 'youtube ?(premium|music|tv)', 'google \\*?youtube',
    'apple\\.com/bill', 'itunes', 'icloud', 'apple (one|music|tv\\+?)', 'amazon ?prime', 'amzn ?prime', 'prime ?video', 'audible', 'kindle unlimited', 'deezer', 'tidal', 'crunchyroll', 'dazn',
    'sky (show|sport|ticket|deutschland|schweiz)', 'wow tv', 'canal ?\\+', 'zattoo', 'teleboy', 'blue ?(\\+|tv)', 'mubi', 'twitch', 'playstation (plus|network)', 'xbox (game ?pass|live)',
    'nintendo switch online', 'ea play', 'storytel', 'bookbeat', 'blinkist', 'scribd', 'siriusxm', 'sirius xm',
    // software, storage, AI
    'google (one|storage)', 'microsoft ?\\*?365', 'office 365', 'onedrive', 'dropbox', '1password', 'bitwarden', 'lastpass', 'nordvpn', 'expressvpn', 'surfshark', 'proton(mail|vpn)?( ag)?',
    'chatgpt', 'openai', 'claude\\.ai', 'anthropic', 'midjourney', 'github', 'replit', 'cursor\\.(sh|com)', 'anysphere', 'elevenlabs', 'railway\\.app', 'vercel', 'notion\\.so', 'notion labs',
    'superhuman', 'todoist', 'evernote', 'x premium', 'twitter blue', 'discord ?\\*?nitro', 'linkedin ?(premium|\\*)', 'slack technologies', 'slack\\.com', 'adobe', 'canva', 'figma',
    'grammarly', 'zoom\\.us', 'zoom video', 'duolingo', 'babbel', 'headspace', 'calm\\.com', 'strava', 'komoot', 'tinder', 'bumble', 'hinge', 'patreon',
    // news
    'new york times', 'nytimes', 'wall street journal', 'wsj', 'washington post', 'the athletic', 'substack', 'medium\\.com', 'the economist', 'financial times',
    'nzz', 'tages-?anzeiger', 'tamedia', 'blick ?\\+', 'republik', 'le temps', 'spiegel ?\\+', 'zeit (online|abo)',
    // fitness
    'classpass', 'peloton', 'equinox', '24 hour fitness', 'planet fitness', 'la fitness', 'anytime fitness', 'basefit', 'activ fitness', 'update fitness', 'fitness ?park', 'kieser',
    // phone, internet, TV
    'swisscom', 'sunrise (communications|mobile|upc|gmbh|ag)', 'sunrise\\.ch', 'salt (mobile|ag)', 'salt\\.ch', 'wingo', 'yallo', 'm-?budget mobile', 'quickline',
    'verizon', 'at ?& ?t', 't-?mobile', 'vodafone', 'xfinity', 'comcast',
  ];
  const KNOWN = new RegExp('(^|[^a-z0-9])(' + KNOWN_SERVICES.join('|') + ')(?![a-z0-9])');
  const isKnownService = (text) => KNOWN.test(fold(text));

  const CYCLES = [['week', 5, 9], ['month', 26, 35], ['2 months', 55, 66], ['quarter', 84, 100], ['half-year', 170, 195], ['year', 350, 380]];
  const cycleOf = (gap) => (CYCLES.find(([, a, b]) => gap >= a && gap <= b) || [null])[0];
  /** Does a run of dates repeat at a steady rhythm? Missing one charge (a double gap) is allowed. */
  function rhythm(dates) {
    const gaps = dates.slice(1).map((d, i) => days(dates[i], d)).filter((g) => g > 0);
    if (!gaps.length) return null;
    const sorted = [...gaps].sort((a, b) => a - b), med = sorted[Math.floor(sorted.length / 2)];
    const c = cycleOf(med);
    if (!c) return null;
    const [, lo, hi] = CYCLES.find((x) => x[0] === c);
    const fits = gaps.filter((g) => (g >= lo && g <= hi) || (g >= 2 * lo && g <= 2 * hi)).length;
    return fits >= Math.max(1, Math.ceil(gaps.length * 0.6)) ? c : null;
  }
  /**
   * Splits one merchant's charges by price: Amazon Prime 8.90 among other Amazon purchases, or two Apple subscriptions.
   * First near-identical prices (3%, card charges in a foreign currency wobble a little); then a group that FOLLOWS another
   * in time at a price within 30% is the same subscription after a price rise (Netflix 15.90 then 18.90).
   */
  function priceGroups(list) {
    const s = [...list].sort((a, b) => Math.abs(a.amount) - Math.abs(b.amount));
    let groups = [];
    for (const t of s) {
      const g = groups[groups.length - 1], last = g && Math.abs(g[g.length - 1].amount);
      if (g && Math.abs(t.amount) <= last * 1.03 + 0.02) g.push(t); else groups.push([t]);
    }
    const span = (g) => { const d = g.map((t) => t.date).sort(); return [d[0], d[d.length - 1]]; };
    const mid = (g) => { const a = g.map((t) => Math.abs(t.amount)).sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
    const near = (a, b) => Math.abs(mid(a) - mid(b)) <= mid(a) * 0.3;
    // A group of 2+ charges at one price may take ONE neighbour before it (the old price) and ONE after it (the new price).
    const bases = groups.filter((g) => g.length >= 2).sort((x, y) => y.length - x.length);
    const taken = new Set();
    for (const b of bases) {
      if (taken.has(b)) continue;
      const [bS, bE] = span(b);
      const before = groups.filter((g) => g !== b && !taken.has(g) && span(g)[1] < bS && days(span(g)[1], bS) <= 70 && near(b, g)).sort((x, y) => (span(y)[1] < span(x)[1] ? -1 : 1))[0];
      const after = groups.filter((g) => g !== b && !taken.has(g) && span(g)[0] > bE && days(bE, span(g)[0]) <= 70 && near(b, g)).sort((x, y) => (span(x)[0] < span(y)[0] ? -1 : 1))[0];
      for (const g of [before, after]) if (g) { b.push(...g); taken.add(g); }
    }
    return groups.filter((g) => !taken.has(g));
  }

  const AMBIGUOUS = 'could not tell money in from money out, please use the other option';
  function fail(message, file) { const e = new Error(message); e.code = 'ambiguous-direction'; if (file != null) e.file = file; throw e; }
  /**
   * Which sign marks spending in these transactions: -1 or 1, or null when the file does not say. It says so with separate debit/credit columns or an
   * S/H, D/C, CR/DR marker (side), explicit "+" next to "-" signs, or at least half of the rows being negative. Anything else (an incoming-heavy
   * account, a credit-card export with only positive charges) is ambiguous: the caller asks the user.
   */
  function direction(tx) {
    const nz = tx.filter((t) => t.amount !== 0);
    if (!nz.length || nz.some((t) => t.side)) return -1;
    const neg = nz.filter((t) => t.amount < 0).length;
    return neg / nz.length >= 0.5 || (neg > 0 && nz.some((t) => t.plus)) ? -1 : null;
  }
  /**
   * The whole job on transactions already read from a file. Returns what may be shared and the report of what was removed.
   * opts.spending ('negative' | 'positive'): the user's answer when direction() cannot tell; opts.spendSign: the sign is already settled (anonymise).
   */
  function minimise(read, opts = {}) {
    const removed = { incoming: 0, transfers: 0, cash: 0, notCompleted: 0, oneOff: 0, irregular: 0, unreadable: read.unreadable || 0 };
    const tally = {};
    const nonzero = read.tx.filter((t) => t.amount !== 0);
    // Which sign is spending. Fails closed: if the file does not say, we do not guess (see direction()).
    const spendSign = opts.spendSign || direction(nonzero) || (opts.spending ? (opts.spending === 'positive' ? 1 : -1) : fail(AMBIGUOUS));
    const spending = [];
    for (const t of read.tx) {
      if (t.state && BAD_STATE.test(fold(t.state))) { removed.notCompleted++; continue; }
      if (!t.amount || Math.sign(t.amount) !== spendSign) { removed.incoming++; continue; }
      const ft = fold(t.full || t.text), ty = fold(t.type);
      if (CASH.test(ft) || /atm|cash/.test(ty)) { removed.cash++; continue; }
      if ((ty && TYPE_OUT.test(ty) && !TYPE_KEEP.test(ty)) || TRANSFER.test(ft) || TWINT_P2P.test(ft) || (t.full || t.text).split(' | ').some(looksLikePerson)) { removed.transfers++; continue; }
      spending.push(t);
    }
    // Group by merchant, then by price, then keep only steady rhythms.
    const byKey = new Map();
    for (const t of spending) {
      const clean = scrub(t.text, read.names, null);
      const k = merchantKey(clean) || merchantKey(t.text);
      if (!k) { removed.oneOff++; continue; }
      (byKey.get(k) || byKey.set(k, []).get(k)).push({ ...t, clean });
    }
    const series = [];
    for (const [key, list] of byKey) {
      const known = list.some((t) => isKnownService(t.clean) || isKnownService(t.text));
      if (list.length < 2 && !known) { removed.oneOff += list.length; continue; }
      for (const g of priceGroups(list)) {
        const byDate = [...g].sort((a, b) => (a.date < b.date ? -1 : 1));
        const dedup = byDate.filter((t, i) => !i || t.date !== byDate[i - 1].date || t.amount !== byDate[i - 1].amount);
        // Same service, same price: 2 charges within 1% (a coincidence otherwise), 3 within 10%, 4 or more within 25% of the median (one price rise).
        const amts = dedup.map((t) => Math.abs(t.amount)).sort((a, b) => a - b), mid = amts[Math.floor(amts.length / 2)];
        const tol = dedup.length === 2 ? 0.01 : dedup.length === 3 ? 0.1 : 0.25;
        const steady = amts.every((a) => Math.abs(a - mid) <= mid * tol + 0.01);
        let cycle = dedup.length >= 2 && steady ? rhythm(dedup.map((t) => t.date)) : null;
        if (dedup.length === 2 && cycle && !/^(month|quarter|year)$/.test(cycle)) cycle = null;
        // A known subscription service is kept without a rhythm: seen once (a one-month statement), or at an uneven rhythm.
        if (!cycle && known) cycle = dedup.length === 1 ? 'once' : 'month';
        if (!cycle) { removed[g.length < 2 ? 'oneOff' : 'irregular'] += g.length; continue; }
        // The label shown and shared: the most common scrubbed description, scrubbed again with counting.
        const labels = new Map(); for (const t of dedup) labels.set(t.clean, (labels.get(t.clean) || 0) + 1);
        const raw = [...labels.entries()].sort((a, b) => b[1] - a[1])[0][0];
        const label = scrub(dedup[0].text, read.names, tally) || raw;
        for (const t of dedup.slice(1)) scrub(t.text, read.names, tally);
        const amounts = dedup.map((t) => Math.abs(t.amount)).sort((a, b) => a - b);
        series.push({
          id: 's' + series.length, key, label: label.slice(0, 60), cycle, count: dedup.length, known,
          amount: Math.round(Math.abs(dedup[dedup.length - 1].amount) * 100) / 100,
          median: amounts[Math.floor(amounts.length / 2)],
          first: dedup[0].date, last: dedup[dedup.length - 1].date,
          currency: dedup[0].currency || '',
          rows: dedup.map((t) => ({ date: t.date, amount: Math.round(Math.abs(t.amount) * 100) / 100 })),
        });
      }
    }
    series.sort((a, b) => (a.label < b.label ? -1 : 1));
    series.forEach((s, i) => { s.id = 's' + i; });
    const dates = read.tx.map((t) => t.date).sort();
    return {
      format: read.format,
      period: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
      rowsRead: read.tx.length + (read.unreadable || 0),
      transactions: read.tx.length,
      series,
      rowsKept: series.reduce((n, s) => n + s.count, 0),
      removed: {
        ...removed,
        headerLines: read.headerLines || 0,
        columns: read.droppedColumns || [],
        holderNameFound: (read.names || []).length > 0,
        scrubbed: { names: tally.names || 0, ibans: tally.ibans || 0, cards: tally.cards || 0, emails: tally.emails || 0, phones: tally.phones || 0, refs: tally.refs || 0 },
      },
      columns: read.columns,
    };
  }

  /** What is sent: one CSV of the series the user left ticked. Amounts as spending (negative), the same as on a statement. */
  function toCsv(result, excluded) {
    const skip = new Set(excluded || []);
    const q = (v) => (/[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
    const lines = ['Date,Description,Amount,Currency'];
    const rows = [];
    for (const s of result.series) if (!skip.has(s.id)) for (const r of s.rows) rows.push([r.date, s.label, (-r.amount).toFixed(2), s.currency || '']);
    rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    for (const r of rows) lines.push(r.map(q).join(','));
    return lines.join('\n');
  }
  /** Several statements (other months, other accounts): merged before the rhythm check, identical rows counted once. */
  function anonymise(files, opts = {}) {
    const reads = files.map((f, i) => {
      try {
        const r = f.lines ? readPdfLines(f.lines) : readCsv(f.text);
        // Settle the direction per file (so a question can name it), then make spending negative everywhere.
        const sign = direction(r.tx) || (r.spending === 'negative' ? -1 : 0) || (opts.spending ? (opts.spending === 'positive' ? 1 : -1) : fail(AMBIGUOUS));   // r.spending: a bank preset that says it
        return sign === 1 ? { ...r, tx: r.tx.map((t) => ({ ...t, amount: -t.amount })) } : r;
      }
      catch (e) { const err = new Error((files.length > 1 ? (f.name || 'File ' + (i + 1)) + ': ' : '') + e.message); err.file = i; if (e.code) err.code = e.code; throw err; }
    });
    const seen = new Set(), tx = [];
    for (const r of reads) for (const t of r.tx) { const k = t.date + '|' + t.text + '|' + t.amount; if (!seen.has(k)) { seen.add(k); tx.push(t); } }
    const merged = {
      format: [...new Set(reads.map((r) => r.format))].join('+'), tx,
      unreadable: reads.reduce((n, r) => n + (r.unreadable || 0), 0),
      headerLines: reads.reduce((n, r) => n + (r.headerLines || 0), 0),
      droppedColumns: reads.flatMap((r) => r.droppedColumns || []).filter((c, i, a) => a.findIndex((x) => x.name === c.name) === i),
      names: [...new Set(reads.flatMap((r) => r.names || []))],
      columns: reads[0].columns,
    };
    const out = minimise(merged, { spendSign: -1 });
    out.files = files.length;
    return out;
  }

  // ---------------------------------------------------------------- local subscription finder (no AI): names the series that look like subscriptions
  const NOT_SUB = /\b(rent|miete|mietzins|loyer|affitto|huur|landlord|verwaltung|immobilien|insurance|versicherung|assurance|assicurazione|verzekering|krankenkasse|helsana|css|swica|sanitas|visana|concordia|kpt|groupe mutuel|axa|allianz|mobiliar|zurich insurance|generali|tax|steuer|impot|imposte|serafe|billag|loan|kredit|leasing|hypothek|mortgage|darlehen|electricity|strom|ewz|bkw|romande energie|vattenfall|eneco|gas|water|wasser|nebenkosten|coop|migros|denner|aldi|lidl|spar|volg|manor|jumbo|albert heijn|tesco|sainsbury|rewe|edeka|carrefour|kiosk|k kiosk|valora|restaurant|cafe|starbucks|mcdonald|burger king|bakery|backerei|boulangerie|uber trip|uber eats|taxi|sbb mobile|sbb cff|tpg|vbz|bvb|parking|parkhaus|tankstelle|shell|bp|esso|avia|socar|migrol|apotheke|pharmacie|pharmacy|amavita|sunstore|dm drogerie|zalando|h&m|ikea|galaxus|digitec|interdiscount|media markt|tikkie|twint)\b/;
  function titled(s) { return s.toLowerCase().replace(/(^|[\s.+&/-])([a-z])/g, (m, a, b) => a + b.toUpperCase()); }
  /** pages: the cancel-pages.json list ({name, match}). Returns [{name, amount, cycle, lastCharge, known, seriesId}]. */
  function findSubscriptions(result, pages, excluded) {
    const skip = new Set(excluded || []);
    const out = [];
    for (const s of result.series) {
      if (skip.has(s.id)) continue;
      const page = (pages || []).find((p) => { try { return new RegExp(p.match, 'i').test(s.label); } catch { return false; } });
      if (!page && NOT_SUB.test(fold(s.label))) continue;
      let amount = s.amount, cycle = s.cycle;
      if (cycle === 'once') cycle = 'month';   // one charge from a known service: monthly is by far the most common
      else if (cycle === 'week') { amount = Math.round(amount * 52 / 12 * 100) / 100; cycle = 'month'; }
      else if (cycle === '2 months') { amount = Math.round(amount / 2 * 100) / 100; cycle = 'month'; }
      else if (cycle === 'quarter') { amount = Math.round(amount / 3 * 100) / 100; cycle = 'month'; }
      else if (cycle === 'half-year') { amount = Math.round(amount * 2 * 100) / 100; cycle = 'year'; }
      // Short words written in capitals on the statement stay capitals (NZZ, SBB, HBO); the rest gets normal case.
      const caps = new Set((s.label.match(/\b[A-Z]{2,3}\b/g) || []).map((w) => w.toLowerCase()));
      const name = page ? page.name : titled(merchantKey(s.label) || s.label).split(' ').map((w) => (caps.has(w.toLowerCase()) ? w.toUpperCase() : w)).join(' ').slice(0, 40);
      if (out.some((o) => o.name === name && o.cycle === cycle)) continue;
      out.push({ name, amount, cycle, lastCharge: s.last, known: !!page, seriesId: s.id, cancelUrl: page ? page.url || null : null, how: page ? page.how || null : null, hint: page ? page.hint || null : null });
    }
    return out.sort((a, b) => (b.cycle === 'year' ? b.amount / 12 : b.amount) - (a.cycle === 'year' ? a.amount / 12 : a.amount));
  }

  /** Plain-language lines for the privacy screen. */
  function describeRemoved(result) {
    const r = result.removed, s = r.scrubbed, out = [];
    const n = (x, one, many) => x + ' ' + (x === 1 ? one : many);
    if (r.headerLines || r.holderNameFound) out.push('Your name, address, account number and balances at the top of the statement');
    const kinds = new Set(r.columns.map((c) => c.kind));
    const colNames = r.columns.map((c) => c.name).filter((x) => !/^Column \d+$/.test(x)).slice(0, 8);
    if (r.columns.length) out.push(n(r.columns.length, 'column', 'columns') + ' you do not need to share' + (colNames.length ? ' (' + colNames.join(', ') + (r.columns.length > colNames.length ? ', …' : '') + ')' : '') + (kinds.has('balance') ? ', including your balance' : ''));
    if (r.incoming) out.push(n(r.incoming, 'incoming payment', 'incoming payments') + ' (salary, refunds, money from people)');
    if (r.transfers) out.push(n(r.transfers, 'transfer', 'transfers') + ' to or from people and your own accounts');
    if (r.cash) out.push(n(r.cash, 'cash withdrawal', 'cash withdrawals'));
    if (r.oneOff + r.irregular) out.push(n(r.oneOff + r.irregular, 'purchase', 'purchases') + ' that do not repeat at a steady rhythm (shops, restaurants, travel…)');
    if (r.notCompleted) out.push(n(r.notCompleted, 'payment', 'payments') + ' that were declined, reverted or still pending');
    const cut = [s.names && n(s.names, 'name', 'names'), s.ibans && n(s.ibans, 'IBAN', 'IBANs'), s.cards && n(s.cards, 'card number', 'card numbers'), s.emails && n(s.emails, 'e-mail address', 'e-mail addresses'), s.phones && n(s.phones, 'phone number', 'phone numbers'), s.refs && n(s.refs, 'reference code', 'reference codes')].filter(Boolean);
    if (cut.length) out.push('Cut from the descriptions that remain: ' + cut.join(', '));
    return out;
  }

  const api = { BANK_PRESETS, presetFor, decode, parseAmount, parseDateParts, toIsoDate, parseCsv, detectSep, readCsv, groupPdfItems, readPdfLines, scrub, merchantKey, minimise, anonymise, toCsv, findSubscriptions, describeRemoved, rhythm };
  root.SZAnon = api;
})(typeof window !== 'undefined' ? window : globalThis);
