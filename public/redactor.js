// Subzero statement redactor. Runs ON THE USER'S DEVICE; nothing is sent anywhere.
//
// It replaces the account holder's personal identifiers with tags and leaves everything else exactly as it was, so the AI gets
// the whole statement (all rows, columns and order) minus:
//   [NAME] holder name · [ADDRESS] residential address · [IBAN] · [ACCOUNT NO] · [CUSTOMER NO] · [CARD NO] · [PHONE] · [EMAIL]
//   [TAX ID] (AHV/AVS, SSN, tax numbers, company UID) · [DATE OF BIRTH] · [REFERENCE NO] (Swiss QR / ISO 11649 payment references)
//
// Bank-independent by design: it does not know any bank layout. It finds personal values in three ways:
//   1. labels ("IBAN:", "Kontonummer", "Account holder", "Date of birth" ... in 7 languages), whether the value is on the same line,
//      in the next cell, on the next line, or in the column under a column header;
//   2. the postal address block in the statement header (a postcode-and-town line, the street above it, the names above that);
//   3. patterns with checksums (IBAN mod 97, card numbers Luhn, AHV/AVS) and shapes (phone, e-mail, SSN).
// Every value found is then replaced wherever it occurs in the statement (a name in the header also goes in "Payment from ...").
// Works on text: CSV and TXT as they are, PDF text and OCR output as lines (see textFromItems).
(function (root) {
  'use strict';

  const fold = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const digits = (s) => String(s).replace(/\D/g, '');

  // ------------------------------------------------------------------ labels (matched on folded text)
  const L = {
    name: /^(?:name|full name|account ?holder(?: name)?|holder|name of (?:the )?account ?holder|customer name|client name|card ?holder(?: (?:full )?name)?|(?:account|card) ?owner|account name|owner|kontoinhaber(?:in)?|inhaber(?:in)?|karteninhaber(?:in)?|konto-?\/?karteninhaber(?:in)?|titulaire(?: d[ue] (?:la )?(?:compte|carte)| de compte\/carte)?|nom|intestatario(?: del conto)?|titolare(?: del conto| della carta| del conto\/della carta)?|rekeninghouder|naam|titular|ind ?name|indn|first ?name|last ?name|given name|surname|vorname|nachname|prenom|nom de famille|cognome|nome)$/,
    address: /^(?:address|home address|postal address|adresse|anschrift|wohnadresse|indirizzo|domicile|residence|adres|direccion)$/,
    account: /^(?:account(?: ?number| ?no\.?| ?#| ?nr\.?)?|acct(?: ?no\.?| ?#)?|acc(?:ount)?\/plan number|account\/plan number|konto(?:nummer|-?nr\.?)?|compte|n[o°]? ?de compte|numero de compte|conto|numero (?:di )?conto|rekening(?:nummer)?|tegenrekening|numero de cuenta|cuenta|sort ?code|depot(?:nummer)?|portfolio(?: number)?|payee account number|account number of the payee|card ?account|kartenkonto|compte de carte|conto (?:della )?carta)$/,
    customer: /^(?:customer(?: ?number| ?no\.?| ?id| ?#)|(?:banking |client )?relationship(?: number| no)?|bank(?:en)?beziehung|geschaftsbeziehung|kundenbeziehung|stammnummer|relation bancaire|relazione bancaria|client(?: ?number| ?no\.?| ?id)|kunden(?:nummer|-?nr\.?|nr)|kundennummer|numero (?:de )?client|n[o°]? ?client|codice cliente|klantnummer|member(?:ship)? ?(?:number|no\.?|id)|contract ?(?:number|no\.?)|vertrags(?:nummer|-?nr\.?)|policy ?(?:number|no\.?)|e-?banking (?:id|vertrag|contract)|vertrag)$/,
    card: /^(?:card(?: ?number| ?no\.?| ?#)?|card ending(?: in)?|karte(?:nnummer|n-?nr\.?)?|kartennummer|numero de (?:la )?carte|carte|numero (?:di |della )?carta|carta|kaartnummer|card last four digits)$/,
    tax: /^(?:tax ?(?:id|number|identification number)|tin|taxpayer id|steuer(?:nummer|-?id|identifikationsnummer)|ahv(?:-?nr\.?|-?nummer)?|avs(?: no\.?)?|ahv\/avs|sozialversicherungsnummer|ssn|social security(?: number)?|nif|nie|codice fiscale|bsn|numero fiscal|numero d'identification fiscale|national insurance(?: number)?|nino)$/,
    dob: /^(?:date of birth|birth ?date|dob|geburtsdatum|geb\.?|geboren(?: am)?|nee? le|date de naissance|data di nascita|nato il|nata il|fecha de nacimiento|geboortedatum)$/,
    phone: /^(?:phone|tel\.?|telephone|telefon|telefono|mobile|mobil|natel|handy|cell(?: ?phone)?|portable)$/,
    email: /^(?:e-?mail|courriel)$/,
  };
  const LABEL_TYPES = ['dob', 'tax', 'card', 'customer', 'account', 'phone', 'email', 'address', 'name'];
  const TAG = { name: '[NAME]', address: '[ADDRESS]', iban: '[IBAN]', account: '[ACCOUNT NO]', customer: '[CUSTOMER NO]', card: '[CARD NO]', phone: '[PHONE]', email: '[EMAIL]', tax: '[TAX ID]', dob: '[DATE OF BIRTH]', ref: '[REFERENCE NO]' };
  /** "IBAN:", "Kontonummer", "Account # " -> type, or null. */
  function labelType(seg) {
    let f = fold(seg).replace(/[^\x00-ɏ]/g, ' ');   // labels printed in two scripts: "Number 戶口號碼:"
    if (/^(?:\S\s){3,}\S/.test(f.trim())) f = f.replace(/\s+/g, '');   // letter-spaced headings: "A C C O U N T  H O L D E R"
    f = f.replace(/[:#.\s]+$/, '').replace(/^[\s:]+/, '').replace(/\s+/g, ' ').trim();
    if (!f || f.length > 40) return null;
    if (/^iban$/.test(f)) return 'iban';
    for (const t of LABEL_TYPES) if (L[t].test(f)) return t;
    if (/^(?:number|no|nr|n[o°])$/.test(f)) return 'account?';
    // "Conto No.", "Compte n°", "Carta Nr": a number label followed by the word for number
    const base = /^(.{3,30}?)\s+(?:no|nr|n[o°]|number|nummer|numero)$/.exec(f);
    if (base) { const t = labelType(base[1]); if (t === 'account' || t === 'customer' || t === 'card' || t === 'tax') return t; }   // a bare "Number": an account number only if a long number follows
    return null;
  }
  /** "Kontonummer: 0235 00123456.01" or "Account Number 2161-2777-1657" inside one segment -> [type, value]. */
  function labelValue(seg) {
    const s = seg.trim();
    const m = /^([^:#]{2,40}?)\s*(?::|#|\bno\.?|\bnr\.?)\s*(.+)$/i.exec(s);
    if (m) { const t = labelType(m[1]); if (t && m[2].trim()) return [t, m[2].trim()]; }
    const m2 = /^(iban|indn|ind name)\s*[:\s]\s*(\S.*)$/i.exec(s);
    if (m2) return [labelType(m2[1]), m2[2].trim()];
    const m3 = /^(\D{3,40}?)\s+([A-Z]{0,4}\d[\dA-Z .\/-]{3,30})$/.exec(s);   // label then a number, no colon
    if (m3) { const t = labelType(m3[1]); if (t && t !== 'name' && t !== 'address') return [t, m3[2].trim()]; }
    return null;
  }

  /** A name field inside a description: US direct debits "INDN:JANE Q DOE CO ID:..." (OCR may drop the colon), Chase "IND NAME:JANE DOE". */
  const NAME_FIELD = /\b(INDN|IND\s+NAME|RECEIVER\s+NAME)\s*:?\s*([A-Za-z][A-Za-z .,'-]*?)(?=\s+(?:CO\b|ID:|DES:|SEC:|TRN|TRACE|PPD|WEB|CCD)|\s*\||\s*$)/gim;

  // ------------------------------------------------------------------ checks for values
  const COUNTRIES = 'AD AE AL AT AZ BA BE BG BH BR BY CH CR CY CZ DE DK DO EE EG ES FI FO FR GB GE GI GL GR GT HR HU IE IL IQ IS IT JO KW KZ LB LC LI LT LU LV MC MD ME MK MR MT MU NL NO PK PL PS PT QA RO RS SA SC SE SI SK SM ST SV TL TN TR UA VA VG XK'.split(' ');
  function ibanOk(s) {
    const t = s.replace(/[\s-]/g, '').toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(t) || !COUNTRIES.includes(t.slice(0, 2))) return false;
    const r = (t.slice(4) + t.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
    let m = 0; for (const ch of r) m = (m * 10 + Number(ch)) % 97;
    return m === 1;
  }
  function luhnOk(s) {
    const d = digits(s);
    if (d.length < 13 || d.length > 19 || /^(\d)\1+$/.test(d)) return false;
    let sum = 0;
    for (let i = 0; i < d.length; i++) { let n = Number(d[d.length - 1 - i]); if (i % 2) { n *= 2; if (n > 9) n -= 9; } sum += n; }
    return sum % 10 === 0;
  }
  /** Brand prefix and length of a card number (Visa 4: 13/16/19, Mastercard 51-55/22-27: 16, Amex 34/37: 15, Diners 30/36/38: 14-19,
   *  Discover/UnionPay/Maestro 6, JCB 35): a 17-digit creditor ID that passes Luhn by chance is not a card. */
  function cardShape(s) {
    const d = digits(s), n = d.length;
    if (/^4/.test(d)) return n === 13 || n === 16 || n === 19;
    if (/^(?:5[1-5]|2[2-7])/.test(d)) return n === 16;
    if (/^3[47]/.test(d)) return n === 15;
    if (/^3[0689]/.test(d)) return n >= 14 && n <= 19;
    if (/^35/.test(d)) return n >= 16 && n <= 19;
    if (/^(?:6|5[06-9])/.test(d)) return n >= 12 && n <= 19;
    return false;
  }
  function ahvOk(s) {   // Swiss AHV/AVS number: 756.xxxx.xxxx.xx, EAN-13 check digit
    const d = digits(s);
    if (d.length !== 13 || !d.startsWith('756')) return false;
    let sum = 0; for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 ? 3 : 1);
    return (10 - (sum % 10)) % 10 === Number(d[12]);
  }
  // "-15.90", "CHF 1'234.50", "(12.00)", and with the currency after it: "-1,59 CHF", "1 603,10 DKK" (Revolut, Wise)
  const isAmount = (v) => /^[-+(]?\s*(?:[A-Z]{3}\s*)?[$€£]?\s*-?\d{1,3}(?:[ '’,.  ]\d{3})*[.,]\d{2}\s*[)-]?(?:\s*(?:[A-Z]{3}|[$€£]))?$/.test(v.trim());
  const DATE_RE = /\b(?:(\d{1,2})[./-](\d{1,2})[./-](\d{4})|(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\.?\s+([A-Za-zà-û]{3,10})\.?\s+(\d{4})|([A-Za-z]{3,10})\.?\s+(\d{1,2}),?\s+(\d{4}))\b/g;
  const isDate = (v) => { DATE_RE.lastIndex = 0; const m = DATE_RE.exec(v.trim()); return !!m && m[0].length >= v.trim().length - 2; };
  /** A value that can stand after an account/customer/card/tax label: some digits, not a date, short. */
  const numberish = (v) => { const t = v.trim(); return t.length >= 3 && t.length <= 40 && (digits(t).length >= 4 || /[X*•]{3,}/i.test(t)) && !isDate(t); };
  // A number label in a line of text ("Kundennummer 99887766 29.00", "Karte Nr. 4111 1111 1111 1111 18.90") is followed by the row's amount or date:
  // they are not part of the number, so they are cut off (and stay in the text).
  const TAIL_STOP = /^(?:[-+]?\d{1,6}(?:['’]\d{3})*[.,]\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}-\d{2}-\d{2})$/;
  function idHead(v) {
    const parts = String(v).trim().split(/(\s+)/); let out = '';
    for (let i = 0; i < parts.length; i += 2) { if (i && TAIL_STOP.test(parts[i])) break; out += (i ? parts[i - 1] : '') + parts[i]; }
    return out;
  }
  const BUSINESS = /\b(pymt|payment|plan|county|cnty|city|dept|department|insurance|utilities|tax|treas|treasury|bank|banque|banca|sparkasse|post(?:finance)?|n\.a\.|ag|gmbh|sa|ltd|inc|llc|plc|corp|co\.|company|statement|account|konto|compte|summary|page|seite|balance|saldo|solde|total|period|branch|customer service|service|support|online|www|http|p\.?o\.? box|postfach|division|retail|private|personal|checking|savings|current|premier|rewards|deposit|interest|member fdic|fdic|important|information|details|date|datum)\b/i;
  // Not "en": it is "and" in Dutch but "in" in French, and "Change en DKK" (a currency exchange) is not two people.
  const JOINT = /\s+(?:and|&|\+|und|et|e|y)\s+/gi;
  const LEGAL_FORM =/\b(?:ag|sa|gmbh|sarl|sàrl|ltd|inc|llc|plc|corp|kg|sagl|spa|s\.a\.|co\.)(?![A-Za-z])/gi;
  /** "PEGGY M SUGGS", "Laura Meier", "Herr Hans Muster": looks like a person's name (no digits, 2-5 words, no business words). */
  function nameLike(v) {
    // joint holders: "Joe and Jane Smith", "Hans & Laura Muster", "Mario e Lucia Rossi" (the joining word is not a name)
    const t = v.trim().replace(/^(?:herr|frau|mr\.?|mrs\.?|ms\.?|miss|dr\.?|prof\.?|m\.|mme|mlle|madame|monsieur|signor[ae]?|sig\.?|pod|c\/o)\s+/i, '').replace(JOINT, ' ');
    if (!t || /\d/.test(t) || t.length > 60 || BUSINESS.test(t)) return false;
    const w = t.split(/\s+/);
    return w.length >= 2 && w.length <= 5 && w.every((x) => /^[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ'.-]*$/.test(x) && /^[A-ZÀ-Þ]/.test(x));
  }
  // A postcode-and-town line, many countries: "8001 Zurich", "CH-8001 Zuerich", "75001 Paris", "1015 CX Amsterdam", "ELGIN, SC 29045-9338",
  // "London SW1A 1AA", "Montreal QC H1W 3E2".
  const POSTCODE_LINE = [
    /^[A-Za-z][A-Za-z .'-]{1,30}\s+\d{4,6}$/,   // town then postcode: "SINGAPORE 238893"
    /^[A-Za-z][A-Za-z .'-]{1,40},\s*[A-Za-z][A-Za-z .]{1,20}\s+\d{4,6}(?:-\d{4})?$/,   // town, region or country, postcode: "YOUR CITY, USA 03087"
    /^(?:[A-Za-z][A-Za-z .'-]{1,30},\s*)?(?:hong kong|singapore|switzerland|schweiz|suisse|svizzera|liechtenstein|germany|deutschland|france|italy|italia|austria|osterreich|netherlands|nederland|belgium|belgique|luxembourg|united kingdom|uk|ireland|spain|espana|portugal|usa|united states|canada|india|australia)$/i,   // no postcode: ends in the country
    /^(?:[A-Z]{1,2}[- ])?\d{4,5}\s+[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ .'()/-]{1,40}$/,
    /^\d{4}\s?[A-Z]{2}\s+[A-Za-z][A-Za-z .'-]{1,40}$/,
    /^[A-Za-z][A-Za-z .'-]{1,40},?\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?$/,
    /^[A-Za-z][A-Za-z .'-]{1,40},?\s+(?:[A-Z]{2}\s+)?[A-Z]\d[A-Z]\s?\d[A-Z]\d$/,
    /^(?:[A-Za-z][A-Za-z .'-]{1,40},?\s+)?[A-Z]{1,2}\d[A-Z\d]?\s\d[A-Z]{2}$/,
  ];
  const STREET = /(?:^\d+[a-z]?\s+[A-Za-zÀ-ɏ]|^#?\d+[-/]\d+\s|\b\d+\/F\b|[A-Za-zÀ-ɏ.'-]+(?:strasse|straße|str\.|weg|gasse|platz|allee|ring|rain|halde|matte|hof|gracht|straat|laan|plein|kade|dijk|singel|steeg|vej|gade|gatan|vagen)\s*\d+[a-z]?\b|\b(?:rue|chemin|avenue|av\.|route|boulevard|bd|place|via|viale|corso|piazza|vicolo|calle|avenida|laan|straat|plein|gracht|kade|steeg)\s+.*\d|\b\d+[a-z]?\s*,?\s*(?:rue|chemin|avenue|route)\b|\b(?:street|st\.?|road|rd\.?|drive|dr\.?|avenue|ave\.?|lane|ln\.?|boulevard|blvd\.?|way|court|ct\.?|place|pl\.?|terrace|close|crescent)$|\b(?:flat|apt\.?|apartment|unit|suite)\s+\w+|^(?:c\/o|p\.?o\.? box|postfach|case postale)\b)/i;
  const postcodeLine = (v) => POSTCODE_LINE.some((re) => re.test(v.trim()));

  // ------------------------------------------------------------------ text model: lines of segments (cells)
  function detectSep(text) {
    const head = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 40);
    let best = null, bestScore = 0;
    for (const sep of [';', ',', '\t', '|']) {
      const counts = head.map((l) => splitCsv(l, sep).length).filter((n) => n > 1);
      if (counts.length < Math.max(2, head.length * 0.5)) continue;
      const freq = {}; for (const n of counts) freq[n] = (freq[n] || 0) + 1;
      const [mode, hits] = Object.entries(freq).sort((a, b) => b[1] - a[1])[0];
      const score = hits * Math.log2(Number(mode) + 1);
      if (score > bestScore) { bestScore = score; best = sep; }
    }
    return best;
  }
  function splitCsv(line, sep) {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"' && !cur.trim()) { cur = ''; q = true; }
      else if (c === sep) { out.push(cur); cur = ''; }
      else cur += c;
    }
    out.push(cur);
    return out;
  }
  /** Text -> [{ segs: [{ text, x }] }]. CSV: cells (x = column). Text: pieces split on tabs, " | " or 2+ spaces (x = character position). */
  function model(text, kind) {
    const sep = kind === 'csv' || kind == null ? detectSep(text) : null;
    const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => {
      if (sep) return { segs: splitCsv(l, sep).map((s, i) => ({ text: s.trim(), x: i })) };
      const segs = []; const re = /[^\t|]+?(?=\s{2,}|\t|\s\|\s|$)/g; let m;
      while ((m = re.exec(l))) { const s = m[0].trim(); if (s) segs.push({ text: s, x: m.index + (m[0].length - m[0].trimStart().length) }); re.lastIndex = Math.max(re.lastIndex, m.index + m[0].length); if (re.lastIndex === m.index) re.lastIndex++; }
      return { segs };
    });
    return { sep, lines, columnar: !!sep, tol: 3 };
  }
  /** The cell of `line` in the same column as x (CSV: same index; text: same character position; PDF/OCR: same position on the page). */
  const near = (line, x, m) => (line && line.segs.find((s) => (m.columnar ? s.x === x : Math.abs(s.x - x) <= m.tol))) || null;

  // ------------------------------------------------------------------ 1+2: find the personal values
  function find(m) {
    const found = [];   // { type, value }
    /** Keeps a value if it fits its type; returns false when it does not (so the caller can look elsewhere). */
    const add = (type, value) => {
      let v = String(value || '').trim().replace(/^["']|["']$/g, '').replace(/[,;]$/, '').trim();
      if (type === 'account?') { if (digits(v).length < 8 || isDate(v) || isAmount(v)) return false; type = 'account'; }
      if (type === 'name') v = v.replace(/^(?:herr|frau|mr\.?|mrs\.?|ms\.?|miss|dr\.?|m\.|mme|madame|monsieur|pod|c\/o)\s+/i, '');
      if (!v || v.length < 2) return false;
      if (type === 'account' || type === 'customer' || type === 'card' || type === 'tax') {
        // only the number itself: "HKD Current Account — 817-890692-838" -> "817-890692-838"; a date is never one
        const nums = v.match(/[A-Z]{0,4}[\dX*•][\dX*• .\/-]{2,}[\dX*•]/gi) || [];
        const longest = nums.map((x) => x.trim()).sort((a, b) => digits(b).length - digits(a).length)[0];
        const best = longest && idHead(longest);
        if (!best || !numberish(best) || isAmount(best)) return false;
        v = best;
      }
      if (type === 'phone' && digits(v).length < 7) return false;
      if (type === 'email' && !/@/.test(v)) return false;
      if (/^(?:\S\s){3,}\S/.test(v)) return false;   // a letter-spaced heading ("O P E N I N G  B A L A N C E")
      if (type === 'iban' && !/[A-Z]{2}\d{2}/i.test(v.replace(/\s/g, ''))) return false;
      if (type === 'dob') { const glued = /^(\d{1,2}[./-]\d{1,2}[./-]\d{4})(?=\d{1,6}[.,]\d{2}(?!\d))/.exec(v); if (glued) v = glued[1]; }   // "14.03.1991180.00": the amount is not the date
      if (type === 'dob' && !/\d/.test(v)) return false;
      // a holder can be a company ("Account holder: Muster SA"): the legal form itself does not make it a business line
      if (type === 'name' && (/\d/.test(v) || BUSINESS.test(v.replace(LEGAL_FORM, ' ')) || !/[A-Za-zÀ-ɏ]{2}/.test(v.replace(LEGAL_FORM, ' ')) || v.length > 60 || labelType(v))) return false;
      if (type === 'address' && (v.length > 80 || labelType(v))) return false;
      if (!found.some((f) => f.type === type && f.value === v)) found.push({ type, value: v });
      // joint holders: each person on their own too ("Joe and Jane Smith" -> "Joe Smith", "Jane Smith"), so either is found elsewhere
      if (type === 'name') {
        const people = v.split(JOINT);
        if (people.length === 2) {
          const last = people[1].trim().split(/\s+/);
          const each = [people[0].trim().split(/\s+/).length === 1 && last.length >= 2 ? people[0].trim() + ' ' + last[last.length - 1] : people[0].trim(), people[1].trim()];
          for (const p of each) if (p.length >= 3 && !found.some((f) => f.type === 'name' && f.value === p)) found.push({ type: 'name', value: p });
        }
      }
      return true;
    };
    const lines = m.lines;
    // where the transactions start: the first line with a date and an amount (the header region is above it)
    let firstTx = lines.findIndex((l) => l.segs.some((s) => isDate(s.text) || /^\d{1,2}[./]\d{1,2}\.?$|^\d{1,2}[./-]\d{1,2}[./-]\d{2}$/.test(s.text)) && l.segs.some((s) => isAmount(s.text) || /^-?\d+(?:[.,]\d{1,2})?$/.test(s.text)));
    if (firstTx < 0) firstTx = Math.min(lines.length, 60);
    /** A table's header row: 3+ cells and not one digit in them ("Date | Description | Account number | Amount"). */
    const headerRow = (line) => line.segs.filter((s) => s.text).length >= 3 && !line.segs.some((s) => /\d/.test(s.text));
    lines.forEach((line, li) => {
      const isHeader = headerRow(line);
      line.segs.forEach((seg, si) => {
        // a name field inside a longer description: US direct debits "... INDN:JANE Q DOE CO ID:...", Chase "IND NAME:JANE DOE"
        for (const mm of seg.text.matchAll(NAME_FIELD)) add('name', mm[2]);
        // a numbered label in the middle of a line: "Relationship Checking - Account #12345678", "Kartennummer 4521 XXXX ..."
        for (const mm of seg.text.matchAll(/\b(account|acct|a\/c|konto|compte|conto|rekening|cuenta|card|karte|carte|customer|kunden|client)\s*(?:#|no\.?|nr\.?|number|nummer|n[o°])\s*:?\s*([A-Z]{0,4}[\dX*][\dX* .\/-]{3,30}[\dX*])/gi)) {
          add(/card|karte|carte/i.test(mm[1]) ? 'card' : /customer|kunden|client/i.test(mm[1]) ? 'customer' : 'account', mm[2]);
        }
        // customer and mandate numbers named without "number": "Kunde 1234567", "Mandat 0012345", "Mandatsreferenz: 00123456" (at least 5 digits: never a year)
        for (const mm of seg.text.matchAll(/\b(?:kunde|kundin|kunden-?id|mandat(?:s-?(?:nr\.?|nummer|ref(?:erenz)?)|-?(?:nr\.?|nummer))?|mandate(?: ?(?:ref(?:erence)?|id|no\.?))?|mandato|customer|client|cliente)\b\.?\s*:?\s*([A-Z]{0,4}\d[\d .\/-]{3,30}\d)/gi)) {
          if (digits(idHead(mm[1])).length >= 5) add('customer', mm[1]);
        }
        // label and value in one cell: "IBAN: CH93 ...", "Kontoinhaber: Laura Meier"
        const lv = labelValue(seg.text);
        if (lv && add(lv[0], lv[1])) return;
        const t = labelType(seg.text);
        if (!t) return;
        // a column header: every value under it is that kind of data (CSV: the whole column; PDF/text: while the column continues)
        if (isHeader) {
          for (let k = li + 1, n = 0, miss = 0; k < lines.length && n < (m.columnar ? 1e6 : 40); k++, n++) {
            const below = near(lines[k], seg.x, m);
            if (!below || !below.text) { if (m.columnar || ++miss <= 3) continue; break; }   // a subtitle or watermark line in between
            if (labelType(below.text) || headerRow(lines[k])) break;
            miss = 0;
            add(t, below.text);
          }
          return;
        }
        // a label with its value: in the next cell; if that is not a fitting value (another heading, the bank's column), right under it
        const next = line.segs[si + 1];
        if (next && next.text && !labelType(next.text) && add(t, next.text)) return;
        for (let k = li + 1; k <= li + 2 && k < lines.length; k++) {
          const below = near(lines[k], seg.x, m);
          if (!below || !below.text) continue;
          if (labelType(below.text)) break;
          if (add(t, below.text)) break;
        }
      });
    });
    // the postal address block in the header region: postcode line, street above it, names above that (same column)
    for (let li = 0; li < Math.min(lines.length, Math.max(firstTx, 12)); li++) {
      for (const seg of lines[li].segs) {
        if (!postcodeLine(seg.text) || isAmount(seg.text) || isDate(seg.text)) continue;
        // walking up the same column; lines with nothing in this column (the other column of a two-column header) are stepped over
        const block = [seg]; let k = li - 1, street = 0;
        while (k >= 0 && li - k <= 5) { const up = near(lines[k], seg.x, m); if (!up) { k--; continue; } if (!STREET.test(up.text)) break; block.unshift(up); street++; k--; }
        if (!street) continue;
        // names above: up to 4 name-like lines; an e-mail or phone line and one company line ("c/o ACME LTD") may sit in between
        const names = []; let skipped = 0;
        while (k >= 0 && names.length < 4 && li - k <= 9) {
          const up = near(lines[k], seg.x, m);
          if (!up) { k--; continue; }
          if (nameLike(up.text)) { names.push(up.text); k--; continue; }
          if (skipped < 2 && (/@|^\+?[\d ()/.-]{8,}$/.test(up.text) || (!names.length && /\b(ltd|limited|gmbh|ag|sa|inc|llc|llp|holdings?)\b/i.test(up.text)))) { skipped++; k--; continue; }
          break;
        }
        if (/\b(p\.?o\.? box|postfach|case postale)\b/i.test(block[0].text) && !names.length) continue;   // the bank's own postal address
        for (const b of block) add('address', b.text);
        for (const n of names) add('name', n);
      }
    }
    // Still no holder: a name right above a street line in the header, even when the town/postcode line under it could not be read
    // (OCR of a small picture: "TORONTO ON M6K 1V2" -> "TORONTO ON wei"). The street and the line under it are the address.
    // Only above the first transaction: a counterparty and its address inside the rows is not the holder.
    if (!found.some((f) => f.type === 'name')) {
      for (let li = 1; li < firstTx; li++) {
        for (const seg of lines[li].segs) {
          if (!STREET.test(seg.text) || isAmount(seg.text) || isDate(seg.text) || /\b(p\.?o\.? box|postfach|case postale)\b/i.test(seg.text)) continue;
          let k = li - 1; while (k >= 0 && li - k <= 2 && !near(lines[k], seg.x, m)) k--;
          const up = k >= 0 && near(lines[k], seg.x, m);
          if (!up || !nameLike(up.text)) continue;
          add('name', up.text); add('address', seg.text);
          const down = near(lines[li + 1], seg.x, m);
          if (down && down.text.length <= 40 && !isAmount(down.text) && !isDate(down.text) && !labelType(down.text) && !/^-+\s*page/i.test(down.text)) add('address', down.text);
        }
      }
    }
    return found;
  }

  // ------------------------------------------------------------------ 3: replace, everywhere
  const COMMON = new Set('the and for with from card bank pay payment online store shop market coffee house city park plus prime premium music video netflix spotify apple google amazon'.split(' '));
  /** Name variants: "Peggy M Suggs" -> itself, "Suggs Peggy", "Peggy Suggs", "P Suggs", and the surname alone (4+ letters). */
  function nameVariants(n) {
    const w = n.trim().split(/\s+/).filter(Boolean);
    const out = new Set([w.join(' ')]);
    LEGAL_FORM.lastIndex = 0;
    if (w.length >= 2 && !LEGAL_FORM.test(n)) {   // a company name is only replaced as it is written
      const first = w[0], last = w[w.length - 1];
      out.add(first + ' ' + last); out.add(last + ' ' + first); out.add(last + ', ' + first); out.add(first[0] + ' ' + last); out.add(first[0] + '. ' + last);
      for (let i = 1; i < w.length; i++) out.add(w.slice(0, i + 1).join(' '));
      if (last.length >= 4 && !COMMON.has(last.toLowerCase())) out.add(last);
    }
    return [...out].sort((a, b) => b.length - a.length);
  }
  // ---- shapes used by apply() and by the final check (leakCheck) ----
  const SEP = '(?:[ \\t\\u00a0]{1,3}|[./-])';   // between the groups of a number: a space (up to three), ".", "/" or "-"
  // An amount ("6240.55", "18,90") or a date ("04.11.2026", "2026-11-04") that starts here is not a group of a phone number
  const NOAMT = '(?!\\d{1,6}[.,]\\d{2}(?![\\d.,]?\\d)|(?:0?[1-9]|[12]\\d|3[01])[./-](?:0?[1-9]|1[0-2])[./-]\\d{4}\\b|\\d{4}-\\d{2}-\\d{2})';
  // a group after a space must not start an amount or a date; after "." "/" or "-" it is part of the number ("+41.79.555.01.23")
  const GSEP = '(?:[ \\t\\u00a0]{1,3}' + NOAMT + '|[./-])?';
  const PHONE_INTL = new RegExp('(?:\\+|(?<![\\d.,\'#])\\b00(?=[1-9]))' + NOAMT + '\\d{1,3}' + SEP + '?(?:\\(0\\)' + SEP + '?)?' + NOAMT + '\\d{1,4}(?:' + GSEP + '\\d{2,4}){2,4}\\b', 'g');
  const phoneOk = (m0) => { const n = digits(m0).length; return n >= 9 && n <= 15; };
  const PHONE_CH = new RegExp('(?<!\\d)(?<!\\d[.,\'])\\b0\\d{2}' + SEP + '\\d{3}' + SEP + '\\d{2}' + SEP + '\\d{2}\\b', 'g');
  const PHONE_US = /(?:\(\d{3}\)\s?|(?<![\d.,'])\b\d{3}[\s.-])\d{3}[\s.-]\d{4}\b(?![.,]\d)/g;
  const EMAIL_RUN = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
  const AHV_RUN = /(?<!\d)756[.\s]?\d{4}[.\s]?\d{4}[.\s]?\d{2}(?!\d)/g;
  const UID_RUN = /\bCHE[-.\s]?\d{3}[.\s]?\d{3}[.\s]?\d{3}(?:\s?(?:MWST|TVA|IVA|HR))?\b/gi;
  const IBAN_RUN = new RegExp('\\b[A-Za-z]{2}\\d{2}(?:(?:[ \\t\\u00a0]{1,3}|-)?[A-Za-z0-9]{1,4}){3,8}\\b', 'g');
  const RF_RUN = new RegExp('\\bRF\\d{2}(?:(?:[ \\t\\u00a0]{1,3}|-)?[A-Za-z0-9]{1,4}){2,6}\\b', 'gi');
  const QR_REF = /(?<![\d.,])\b(?:\d{2}(?:[ \t ]{1,3}\d{5}){5}|\d{27})\b(?![.,]\d)/g;
  const CARD_RUN = /\b(?:\d(?:[ \u00a0]{1,3}|-)?){12,18}\d\b/g;
  const DOB_LABELLED = /\b(geb(?:oren)?(?: am)?\.?|geburtsdatum|geburtstag|date of birth|birth ?date|dob|born(?: on)?|nee? le|nato il|nata il|date de naissance|data di nascita)\s*:?\s*(\d{1,2}[./-]\d{1,2}[./-](?:\d{4}(?=(?:\d{1,6}[.,]\d{2})?(?!\d))|\d{2}(?![\d]|[.,]\d)))/gi;
  const DATE2 = /(?<![\d.,])\b(0?[1-9]|[12]\d|3[01])[./-](0?[1-9]|1[0-2])[./-](\d{2})(?!\d|[.,]\d)/g;
  const DATE_GLUED = /(?<![\d.,])\b\d{1,2}[./-]\d{1,2}[./-]((?:19|20)\d{2})(?=\d{1,6}[.,]\d{2}(?!\d))/g;
  /** What follows a run of digits cut as a card number: more digits, or a decimal part ("...1111.90", "...1111,50": an amount, not a card); ",18.90" is a cell border and an amount. */
  const cardGlued = (rest) => /^(?:\d|\.\d|,\d{1,2}(?![\d.,]?\d))/.test(rest);
  const ibanShape = { CH: 21, LI: 21, DE: 22, FR: 27, IT: 27, AT: 20 };
  /** An IBAN by its check digits, or (CH, LI, DE, FR, IT, AT) by its shape alone: right length, mostly digits, even when the check digits are wrong. */
  function ibanLike(s) {
    if (ibanOk(s)) return true;
    const t = s.replace(/[\s-]/g, '').toUpperCase();
    return !!ibanShape[t.slice(0, 2)] && t.length === ibanShape[t.slice(0, 2)] && /^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(t) && digits(t).length >= 12;
  }
  const rfOk = (s) => {   // ISO 11649: "RF" + 2 check digits + up to 21 characters, the same mod 97 as an IBAN
    const t = s.replace(/[\s-]/g, '').toUpperCase();
    if (!/^RF\d{2}[A-Z0-9]{1,21}$/.test(t)) return false;
    const r = (t.slice(4) + t.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
    let m = 0; for (const ch of r) m = (m * 10 + Number(ch)) % 97;
    return m === 1;
  };
  const IBAN_LEN = { CH: 21, LI: 21, DE: 22, AT: 20, FR: 27, IT: 27, ES: 24, NL: 18, BE: 16, LU: 20, GB: 22, PT: 25, IE: 22, DK: 18, SE: 24, NO: 15, FI: 18, PL: 28, CZ: 24, HU: 28, GR: 27, TR: 26, MC: 27 };
  /**
   * The prefix of `run` (cut at a space or "-") that `ok` accepts, as its length; 0 when none. An IBAN has the length of its country (CH 21, DE 22 ...): a prefix of exactly that
   * length wins, so a second number after it is not swallowed; otherwise the longest one (at least 9 characters: the shortest reference is "RF" + 2 + 1).
   */
  function ibanEnd(run, ok) {
    const cuts = [];
    for (let e = run.length; e >= 9; e--) if (!/[\s-]/.test(run[e - 1]) && (e === run.length || /[\s-]/.test(run[e]))) cuts.push(e);
    const want = ok === ibanLike ? IBAN_LEN[run.slice(0, 2).toUpperCase()] : 0;
    const exact = want ? cuts.find((e) => run.slice(0, e).replace(/[\s-]/g, '').length === want && ok(run.slice(0, e))) : 0;
    return exact || cuts.find((e) => ok(run.slice(0, e))) || 0;
  }
  /**
   * Every IBAN-like number in `str` (`re` finds a run of groups: IBAN_RUN, RF_RUN): the longest prefix of the run that passes `ok` is handed to on(prefix), which returns what
   * stands in its place, and the scan goes on right after it. A run can hold more than one number ("CH93 ... 5295 7 CH56 0483 ...") or start with a word that is not one
   * ("AB12 3 CH93 ..."): without a valid prefix the scan moves on by one token.
   */
  function scanRuns(str, re, ok, on) {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    let out = '', pos = 0, m;
    while (pos < str.length) {
      g.lastIndex = pos; m = g.exec(str);
      if (!m) break;
      const e = ibanEnd(m[0], ok);
      if (e) { out += str.slice(pos, m.index) + on(m[0].slice(0, e)); pos = m.index + e; continue; }
      const k = m[0].search(/[\s-]/), adv = m.index + (k < 0 ? m[0].length : k);
      out += str.slice(pos, adv); pos = adv;
    }
    return out + str.slice(pos);
  }
  /** The same for card numbers: the longest prefix of a run of digits that is a card number (not followed by more digits or a decimal part); the amount after it stays. */
  function scanCards(str, on) {
    const g = new RegExp(CARD_RUN.source, 'g');
    let out = '', pos = 0, m;
    while (pos < str.length) {
      g.lastIndex = pos; m = g.exec(str);
      if (!m) break;
      const ends = []; for (let i = 0, n = 0; i < m[0].length; i++) if (/\d/.test(m[0][i]) && ++n >= 13) ends.push(i + 1);
      const e = ends.reverse().find((x) => !cardGlued(str.slice(m.index + x)) && luhnOk(m[0].slice(0, x)) && cardShape(m[0].slice(0, x)));
      if (e) { out += str.slice(pos, m.index) + on(m[0].slice(0, e)); pos = m.index + e; continue; }
      const k = m[0].search(/[\s-]/), adv = m.index + (k < 0 ? m[0].length : k);
      out += str.slice(pos, adv); pos = adv;
    }
    return out + str.slice(pos);
  }
  /** Replaces the personal values `found` (and the patterns) everywhere in `text`. */
  function apply(text, found) {
    let out = text;
    const counts = {};
    const hit = (type) => { counts[type] = (counts[type] || 0) + 1; return TAG[type]; };
    const sub = (re, type, test) => { out = out.replace(re, (m0, ...g) => (test && !test(m0, ...g) ? m0 : hit(type))); };
    // 1. the values found by label and in the address block, wherever they occur (longest first, before any pattern can split them)
    const values = [];
    for (const f of found) {
      if (f.type === 'name') for (const v of nameVariants(f.value)) values.push({ type: 'name', v });
      else values.push({ type: f.type, v: f.value });
    }
    values.sort((a, b) => b.v.length - a.v.length);
    for (const { type, v } of values) {
      if (v.length < 3 || (/^\d+$/.test(v) && v.length < 4)) continue;
      const flex = esc(v).replace(/(?:\\\s|\s)+/g, '[\\s,]+');
      out = out.replace(new RegExp('(^|[^A-Za-z0-9À-ɏ\\[])(' + flex + ')(?![A-Za-z0-9À-ɏ])', 'gi'), (m0, pre) => pre + hit(type));
    }
    // a first name (and middle initial) next to a redacted surname: "JIMMY D [NAME]", "PEGGY [NAME] SR" -> one tag
    for (const f of found) {
      if (f.type !== 'name') continue;
      const first = f.value.trim().split(/\s+/)[0];
      if (!first || first.length < 3) continue;
      out = out.replace(new RegExp('(^|[^A-Za-z]|INDN:?)' + esc(first) + '(?:\\s+[A-Z]\\.?)?\\s+\\[NAME\\]', 'gi'), (m0, pre) => pre + '[NAME]').replace(new RegExp('\\[NAME\\],?\\s+' + esc(first) + '\\b', 'gi'), '[NAME]');
    }
    // whatever is left in a name field (US direct debits: "INDN:" — OCR sometimes drops the colon) is a name
    out = out.replace(NAME_FIELD, (m0, label, value) => (value.includes('[NAME]') || !/[A-Za-z]{2}/.test(value) ? m0 : m0.replace(value, hit('name'))));
    // 2. the same numbers written differently ("0007 0724 6862" in the header, "000707246862" in a row; in a line of text the number can be followed by the row's amount)
    for (const f of found) {
      if (!['account', 'customer', 'card', 'tax', 'iban'].includes(f.type)) continue;
      const d = digits(f.value); if (d.length < 6) continue;
      out = out.replace(/\d(?:[\d .-]{4,40}\d)?/g, (m0) => {
        const x = digits(m0);
        if (x === d || (x.length >= 8 && x.endsWith(d))) return hit(f.type);
        const head = idHead(m0);   // "99887766 29.00": only the number itself
        return head !== m0 && digits(head) === d ? hit(f.type) + m0.slice(head.length) : m0;
      });
    }
    // 3. patterns, anywhere: checksummed numbers, card masks, tax numbers, e-mail, phone (never an amount like 1'234.50 or a date)
    // IBANs: the match can run into the next word ("KONTO: CH29...239 VERARBEITUNG"), so the longest prefix that checks out is taken
    const ibans = [];
    out = scanRuns(out, IBAN_RUN, ibanLike, (iban) => { ibans.push(iban.replace(/[\s-]/g, '')); return hit('iban'); });
    // the same account wrapped over two lines (MT940 ":86:" fields): "...KONTO: C" / "H2909000000250094239"
    for (const ib of new Set(ibans)) {
      const bban = ib.slice(4); if (bban.length < 10) continue;
      out = out.replace(new RegExp('(?<![A-Za-z0-9])[A-Z]{0,2}\\d{0,2}' + esc(bban) + '(?![A-Za-z0-9])', 'g'), () => hit('iban'));
    }
    // payment references: ISO 11649 creditor references ("RF18 5390 0754 7034") and the 27 digits of a Swiss QR reference ("21 00000 00003 13947 14300 09017")
    out = scanRuns(out, RF_RUN, rfOk, () => hit('ref'));
    out = out.replace(QR_REF, () => hit('ref'));
    // card numbers: the longest prefix of a run of digits that is a card number (the amount after it, "... 1111 18.90", stays)
    out = scanCards(out, () => hit('card'));
    sub(/\b\d{4}[ -]?(?:[X*•]{4}[ -]?){2}\d{4}\b|\b(?:[X*•]{4}[ -]?){3}\d{4}\b|[X*•]{2,}[ -]?\d{2,4}\b/gi, 'card');
    sub(AHV_RUN, 'tax');   // by shape: a number that looks like an AHV number is removed even when its check digit is wrong
    sub(UID_RUN, 'tax');
    sub(/\b\d{3}-\d{2}-\d{4}\b/g, 'tax');
    sub(EMAIL_RUN, 'email');
    sub(PHONE_INTL, 'phone', phoneOk);
    sub(PHONE_CH, 'phone');
    sub(PHONE_US, 'phone');
    // 4. a date of birth. With a label ("geb. 14.03.91", "Geburtsdatum 14.03.1991"): whatever the year looks like, also when the amount is glued on
    // ("geb. 14.03.1991180.00": the date goes, the amount stays). Without one: a full date 16 or more years older than the newest date in the statement.
    out = out.replace(DOB_LABELLED, (m0, label, date) => m0.slice(0, m0.length - date.length) + hit('dob'));
    const years = []; DATE_RE.lastIndex = 0; let dm;
    while ((dm = DATE_RE.exec(out))) { const y = Number(dm[3] || dm[4] || dm[9] || dm[12]); if (y >= 1900 && y <= 2100) years.push(y); }
    const twoYear = (yy) => (yy <= 50 ? 2000 + yy : 1900 + yy);   // a statement is not 50 years long: 26 is 2026, 91 is 1991
    DATE2.lastIndex = 0; while ((dm = DATE2.exec(out))) years.push(twoYear(Number(dm[3])));
    const newest = years.length ? Math.max(...years) : 0;
    if (newest) {
      sub(DATE_RE, 'dob', (m0, ...g) => { const y = Number(g[2] || g[3] || g[8] || g[11]); return y >= 1900 && y <= newest - 16; });
      sub(DATE2, 'dob', (m0, ...g) => twoYear(Number(g[2])) <= newest - 16);
      sub(DATE_GLUED, 'dob', (m0, ...g) => Number(g[0]) <= newest - 16);
    }
    return { text: out, counts, found, holderFound: found.some((f) => f.type === 'name') };
  }

  // ------------------------------------------------------------------ PDF text and OCR words -> text lines
  /**
   * Positioned words ({ str, x, y, w, page }, y up as in PDF; for OCR pass y down with yDown: true) -> text.
   * Words on the same line join with one space; a wide gap starts a new cell, written as " | ". Pages are marked.
   */
  /** Positioned words ({ str, x, y, w, page }; y up as in PDF, or yDown: true for OCR) -> lines of cells with their page position. */
  function layout(items, opts = {}) {
    const down = !!opts.yDown;
    // OCR reads table borders and rules as words ("|", "—", "[") : they are dropped, so they do not split or glue cells
    const words = items.filter((it) => it.str && it.str.trim() && !(down && /^[|[\]{}—–_=~‘’'"]+$/.test(it.str.trim()))).sort((a, b) => a.page - b.page || (down ? a.y - b.y : b.y - a.y) || a.x - b.x);
    const rows = [];
    for (const it of words) {
      const l = rows[rows.length - 1], tol = Math.max(2.5, (it.h || 8) * 0.45);
      if (l && l.page === it.page && Math.abs(l.y - it.y) <= tol) l.items.push(it); else rows.push({ page: it.page, y: it.y, items: [it] });
    }
    const out = [], lines = []; let page = 0, size = 0;
    for (const l of rows) {
      if (l.page !== page) { if (page) { out.push(''); lines.push({ segs: [] }); } out.push('--- page ' + l.page + ' ---'); lines.push({ segs: [] }); page = l.page; }
      l.items.sort((a, b) => a.x - b.x);
      const avg = l.items.reduce((n, it) => n + (it.w || it.str.length * 5) / Math.max(1, it.str.length), 0) / l.items.length;
      size = Math.max(size, avg);
      const segs = []; let end = null;
      for (const it of l.items) {
        const gap = end == null ? Infinity : it.x - end;
        if (gap > Math.max(10, avg * 2.2)) segs.push({ text: it.str.trim(), x: it.x });
        else { const s = segs[segs.length - 1]; s.text += (gap > avg * 0.25 ? ' ' : '') + it.str.trim(); }
        end = it.x + (it.w || it.str.length * avg);
      }
      out.push(segs.map((s) => s.text).join(' | '));
      lines.push({ segs });
    }
    return { text: out.join('\n'), model: { lines, columnar: false, tol: Math.max(12, size * 3) } };
  }
  /** PDF text or OCR words -> the text that is redacted and sent (cells joined by " | ", pages marked). */
  const textFromItems = (items, opts) => layout(items, opts).text;

  /**
   * The one entry point. input: { text, kind: 'csv' | 'text' } for CSV/TXT (kept exactly as they are, only the values replaced), or
   * { items, yDown } for PDF text or OCR words (written out as lines, cells separated by " | ").
   * Returns { text, counts: {type: n}, found: [{type, value}], holderFound }.
   */
  function redact(input) {
    if (typeof input === 'string') input = { text: input };
    // Names the person typed in ("Your name"): many exports (Raiffeisen, N26, Revolut) never print the holder's name, so only the
    // person can say it; it is then redacted like a name found on the statement.
    const typed = (input.names || []).map((n) => String(n).trim()).filter((n) => n.split(/\s+/).length >= 1 && n.length >= 3).map((value) => ({ type: 'name', value }));
    // input.extra: values found elsewhere ({type, value}), e.g. the owner of a camt XML file that was turned into CSV rows (isoOwner): replaced wherever they appear.
    for (const x of input.extra || []) if (x && x.value && String(x.value).trim().length >= 3) typed.push({ type: x.type, value: String(x.value).trim() });
    const run = (text, m, extra = []) => {
      const found = find(m);
      for (const t of [...extra, ...typed]) if (!found.some((f) => f.type === t.type && f.value.toLowerCase() === t.value.toLowerCase())) found.push(t);
      return apply(text, found);
    };
    if (input.items) { const l = layout(input.items, input); return run(l.text, l.model); }
    const x = isoOwner(input.text);
    const r = run(x.text, model(x.text, input.kind), x.found);
    for (const [k, n] of Object.entries(x.counts)) r.counts[k] = (r.counts[k] || 0) + n;
    return r;
  }

  /**
   * ISO 20022 statements (camt.052/053/054, the XML every Swiss bank delivers): the account owner is <Acct><Ownr>, its name in <Nm>
   * and its postal address in <PstlAdr> (<StrtNm>, <BldgNb>, <PstCd>, <TwnNm>, <AdrLine> ...). Those element values are replaced in
   * place; the name (and an account id that is not an IBAN, <Othr><Id>) is also returned so it is replaced wherever else it appears.
   */
  function isoOwner(text) {
    const found = [], counts = {};
    if (!/<(?:\w+:)?(?:Ownr|BkToCstmrStmt|BkToCstmrAcctRpt|BkToCstmrDbtCdtNtfctn)\b/.test(text)) return { text, found, counts };
    const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
    const tag = (type) => { counts[type] = (counts[type] || 0) + 1; return TAG[type]; };
    let out = text.replace(/(<(?:\w+:)?Ownr>)([\s\S]*?)(<\/(?:\w+:)?Ownr>)/g, (m0, a, body, b) => a + body.replace(
      /(<(?:\w+:)?(Nm|StrtNm|BldgNb|BldgNm|Flr|PstBx|Room|PstCd|TwnNm|TwnLctnNm|DstrctNm|AdrLine)>)([^<]*)(<\/)/g,
      (x, open, el, val, close) => {
        if (!val.trim()) return x;
        if (el === 'Nm') { found.push({ type: 'name', value: unesc(val) }); return open + tag('name') + close; }
        return open + tag('address') + close;
      }) + b);
    out = out.replace(/(<(?:\w+:)?Acct>\s*<(?:\w+:)?Id>\s*<(?:\w+:)?Othr>\s*<(?:\w+:)?Id>)([^<]+)(<\/)/g, (m0, a, val, b) => {
      found.push({ type: 'account', value: unesc(val) }); return a + tag('account') + b;
    });
    return { text: out, found, counts };
  }


  // ------------------------------------------------------------------ the final check: is anything of the kind we remove still in the text?
  /**
   * leakCheck(text, { values }) -> { ok, kinds, hits: [{ kind, line }] }. Run on the EXACT text that is about to leave the device (the browser) and again on the
   * server, over what the server's own pass left. A pattern check, nothing more: it looks for the shapes of an IBAN (check digits, or the shape alone for CH, LI, DE,
   * FR, IT, AT), a phone number, an e-mail address, a payment card (13-19 digits, Luhn, a card's prefix and length), an AHV/AVS number (756 + 10 digits, check
   * digit not required), a Swiss company UID (CHE-123.456.789), a payment reference (Swiss QR, ISO 11649), and for the values in `values` (what the person typed
   * and what the redactor found: exact, upper or lower case). It cannot recognise names or addresses it was not told about. Tags the redactor writes
   * ("[IBAN]") hold no digits and amounts and dates are never one of these shapes, so neither can trigger it. Lines are numbered from 1; a value is never returned.
   */
  const LEAK_ORDER = ['iban', 'phone', 'email', 'card', 'ahv', 'uid', 'reference', 'holder'];
  function leakCheck(text, opts = {}) {
    const all = String(text == null ? '' : text), hits = [], seen = new Set();
    const add = (kind, line) => { const k = kind + ':' + line; if (!seen.has(k) && hits.length < 200) { seen.add(k); hits.push({ kind, line }); } };
    all.split('\n').forEach((ln, i) => {
      const line = i + 1;
      if (!/[\d@]/.test(ln)) return;
      scanRuns(ln, IBAN_RUN, ibanLike, () => { add('iban', line); return ''; });
      for (const m of ln.matchAll(PHONE_INTL)) if (phoneOk(m[0])) add('phone', line);
      if (new RegExp(PHONE_CH.source).test(ln) || new RegExp(PHONE_US.source).test(ln)) add('phone', line);
      if (new RegExp(EMAIL_RUN.source).test(ln)) add('email', line);
      scanCards(ln, () => { add('card', line); return ''; });
      if (new RegExp(AHV_RUN.source).test(ln)) add('ahv', line);
      if (new RegExp(UID_RUN.source, 'i').test(ln)) add('uid', line);
      scanRuns(ln, RF_RUN, rfOk, () => { add('reference', line); return ''; });
      if (new RegExp(QR_REF.source).test(ln)) add('reference', line);
    });
    // what the person typed and what the redactor found: wherever it still stands (the same rule as when it is replaced: 3+ characters, not a short number)
    for (const raw of new Set((opts.values || []).map((v) => String((v && typeof v === 'object' ? v.value : v) || '').trim()))) {
      if (raw.length < 3 || (/^\d+$/.test(raw) && raw.length < 4) || /^\[[A-Z ]+\]$/.test(raw)) continue;
      const re = new RegExp('(^|[^A-Za-z0-9À-ɏ\\[])(' + esc(raw).replace(/(?:\\\s|\s)+/g, '[\\s,]+') + ')(?![A-Za-z0-9À-ɏ])', 'gi');
      for (const m of all.matchAll(re)) add('holder', all.slice(0, m.index + m[1].length).split('\n').length);
    }
    hits.sort((a, b) => a.line - b.line || LEAK_ORDER.indexOf(a.kind) - LEAK_ORDER.indexOf(b.kind));
    return { ok: !hits.length, kinds: LEAK_ORDER.filter((k) => hits.some((h) => h.kind === k)), hits };
  }

  /** File bytes -> text: UTF-8 (with or without BOM), UTF-16, or Windows-1252 (older Swiss exports). */
  function decode(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b).replace(/^﻿/, ''); } catch { return new TextDecoder('windows-1252').decode(b); }
  }

  root.SZRedact = { redact, isoOwner, find, model, layout, textFromItems, decode, ibanOk, luhnOk, ahvOk, labelType, nameLike, postcodeLine, leakCheck, TAG };
})(typeof window !== 'undefined' ? window : globalThis);
