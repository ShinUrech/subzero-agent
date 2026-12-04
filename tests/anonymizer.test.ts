/**
 * The on-device statement anonymizer (public/anonymizer.js).
 * Statements are synthetic but copy the column layouts of real exports (studied from Firefly III's import configurations,
 * Beancount importers and public parser fixtures, see docs/ANONYMIZER.md). Each one carries personal data that must NOT come out.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';

type Series = { id: string; label: string; cycle: string; count: number; amount: number; known?: boolean; rows: { date: string; amount: number }[] };
type Result = { series: Series[]; rowsKept: number; transactions: number; removed: Record<string, any>; period: { from: string; to: string } | null };
interface Anon {
  decode(b: Uint8Array): string;
  parseAmount(s: string): number;
  toIsoDate(s: string, order?: string, ref?: number): string | null;
  scrub(s: string, names?: string[], tally?: Record<string, number>): string;
  anonymise(files: ({ name?: string; text: string } | { name?: string; lines: unknown[] })[], opts?: { spending?: 'negative' | 'positive' }): Result;
  toCsv(r: Result, excluded?: string[]): string;
  groupPdfItems(items: { str: string; x: number; y: number; w: number; page: number }[]): unknown[];
  findSubscriptions(r: Result, pages: unknown[], excluded?: string[]): { name: string; amount: number; cycle: string; known: boolean }[];
  describeRemoved(r: Result): string[];
}
let A: Anon;
const pages = JSON.parse(readFileSync('public/cancel-pages.json', 'utf8'));
// @ts-expect-error plain browser script, no types: it sets globalThis.SZAnon
beforeAll(async () => { await import('../public/anonymizer.js'); A = (globalThis as unknown as { SZAnon: Anon }).SZAnon; });

// ---- one person's six months (June to November 2026), the same in every bank layout ----
const NAME = 'Laura Meier', IBAN = 'CH93 0076 2011 6238 5295 7', IBAN_PLAIN = 'CH9300762011623852957';
type Kind = 'card' | 'debit' | 'salary' | 'rent' | 'p2p' | 'atm' | 'topup';
interface T { date: string; text: string; amount: number; kind: Kind }
function sixMonths(): T[] {
  const out: T[] = [];
  const shops = [['COOP-1234 ZUERICH', 37.2], ['MIGROS ZUERICH HB', 52.85], ['RESTAURANT KRONE', 64.5], ['SBB CFF FFS', 27.0], ['GALAXUS.CH', 129.0], ['APOTHEKE AM PLATZ', 18.4]] as const;
  for (let m = 6; m <= 11; m++) {
    const d = (day: number) => `2026-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    out.push({ date: d(1), text: 'Dauerauftrag Hans Muster Miete', amount: -1450, kind: 'rent' });
    out.push({ date: d(2), text: 'FITNESS PARK ZURICH', amount: -59, kind: 'debit' });
    out.push({ date: d(3), text: 'DISNEY PLUS', amount: -13.9, kind: 'card' });
    out.push({ date: d(6), text: 'NETFLIX.COM', amount: m >= 10 ? -18.9 : -15.9, kind: 'card' });   // price rise in October
    out.push({ date: d(9), text: 'SPOTIFY P3A91C2', amount: -12.95, kind: 'card' });
    out.push({ date: d(9), text: 'APPLE.COM/BILL', amount: -2.9, kind: 'card' });
    out.push({ date: d(25), text: 'LOHN ACME AG', amount: 5400, kind: 'salary' });
    out.push({ date: d(12), text: 'TWINT an Anna Keller +41 79 123 45 67', amount: -20 - m, kind: 'p2p' });
    out.push({ date: d(14), text: 'BANCOMAT ZUERICH', amount: -200, kind: 'atm' });
    // Shops: two or three visits a month, the bill different every time.
    shops.forEach(([t, a], i) => { for (let v = 0; v < 2 + ((m + i) % 2); v++) out.push({ date: d(4 + i * 3 + v * 9), text: t, amount: -Math.round(a * (0.55 + (((m * 7 + i * 13 + v * 5) % 10) / 10) * 0.9) * 100) / 100, kind: 'card' }); });
  }
  out.push({ date: '2026-07-19', text: 'ADOBE *CREATIVE CLOUD', amount: -239.88, kind: 'card' });   // yearly, only once: not findable
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}
const PII = [NAME, 'Laura', 'Meier', 'Hans Muster', 'Muster', 'Anna Keller', IBAN, IBAN_PLAIN, '0235 00123456', '4521', 'XXXX1234', '1234 ', '79 123 45 67', 'laura.meier@example.ch', 'LOHN', 'ACME', 'BANCOMAT', 'Balance', 'Saldo', '9876.54'];
const dmy = (iso: string, sep = '.') => iso.split('-').reverse().join(sep);
const mdy = (iso: string) => { const [y, m, d] = iso.split('-'); return `${m}/${d}/${y}`; };
const num = (n: number, dec = '.') => n.toFixed(2).replace('.', dec);
const q = (s: string) => `"${s}"`;
const cardText = (t: T) => (t.kind === 'card' ? `${t.text} Karte 4521 XXXX XXXX 1234` : t.text);

const LAYOUTS: Record<string, () => string | Uint8Array> = {
  revolut: () => ['Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
    ...sixMonths().map((t) => [t.kind === 'p2p' ? 'TRANSFER' : t.kind === 'salary' ? 'TOPUP' : t.kind === 'atm' ? 'ATM' : 'CARD_PAYMENT', 'Current', `${t.date} 10:12:33`, `${t.date} 11:00:01`,
      t.kind === 'p2p' ? 'To Anna Keller' : t.kind === 'salary' ? 'Payment from Laura Meier' : t.text, num(t.amount), '0.00', 'CHF', 'COMPLETED', '9876.54'].join(',')),
    'CARD_PAYMENT,Current,2026-11-20 10:00:00,,NETFLIX.COM,-15.90,0.00,CHF,REVERTED,9876.54'].join('\n'),
  ubs: () => ['Kontonummer:;0235 00123456.01;', `IBAN:;${IBAN};`, 'Von:;01.06.2026;', 'Bis:;30.11.2026;', 'Anfangssaldo:;9876.54;', 'Schlusssaldo:;9876.54;', 'Bewertet in:;CHF;', 'Anzahl Transaktionen in diesem Zeitraum:;60;', '',
    'Abschlussdatum;Abschlusszeit;Buchungsdatum;Valutadatum;Währung;Belastung;Gutschrift;Einzelbetrag;Saldo;Transaktions-Nr.;Beschreibung1;Beschreibung2;Beschreibung3;Fussnoten',
    ...sixMonths().map((t) => [dmy(t.date), '10:00:00', dmy(t.date), dmy(t.date), 'CHF', t.amount < 0 ? num(-t.amount) : '', t.amount > 0 ? num(t.amount) : '', '', '9876.54', '9930' + t.date.replace(/-/g, '') + 'TI1234567',
      t.kind === 'rent' ? 'Hans Muster' : t.text, t.kind === 'card' ? '8001 Zuerich; Zahlung Debitkarte' : t.kind === 'rent' ? 'Dauerauftrag' : '', t.kind === 'card' ? 'Kartennummer: 4521 XXXX XXXX 1234' : 'Referenz RF18 5390 0754 7034', ''].join(';'))].join('\n'),
  postfinanceLegacy: () => {
    const text = ['Datum von:;01.06.2026', 'Buchungsart:;Alle Buchungen', `Konto:;${IBAN_PLAIN}`, 'Währung:;CHF', 'Kontoinhaber:;Laura Meier', 'Buchungsdatum;Avisierungstext;Gutschrift in CHF;Lastschrift in CHF;Valuta;Saldo in CHF',
      ...sixMonths().map((t) => [dmy(t.date), t.kind === 'card' ? `KAUF/ONLINE-SHOPPING VOM ${dmy(t.date)} KARTEN NR. XXXX1234 ${t.text} Zürich` : t.kind === 'rent' ? 'GIRO POST Dauerauftrag Hans Muster Bahnhofstrasse 1 8000 Zürich' : t.text,
        t.amount > 0 ? num(t.amount) : '', t.amount < 0 ? num(t.amount) : '', dmy(t.date), '9876.54'].join(';')), '', 'Disclaimer:', 'Dies ist kein durch PostFinance AG erstelltes Dokument.'].join('\r\n');
    return Uint8Array.from([...text].map((c) => ({ 'ä': 0xe4, 'ü': 0xfc, 'ö': 0xf6 } as Record<string, number>)[c] ?? c.charCodeAt(0)));   // Windows-1252
  },
  zkb: () => ['"Datum";"Buchungstext";"Whg";"Betrag Detail";"ZKB-Referenz";"Referenznummer";"Belastung CHF";"Gutschrift CHF";"Valuta";"Saldo CHF"',
    ...sixMonths().map((t) => [dmy(t.date), t.kind === 'card' ? `Einkauf ZKB Maestro Karte Nr. 12345678, ${t.text}` : t.kind === 'rent' ? 'Dauerauftrag: Hans Muster' : t.kind === 'salary' ? 'Gutschrift: LOHN ACME AG' : t.text,
      '', '', 'Z' + t.date.replace(/-/g, '') + '123', '', t.amount < 0 ? num(-t.amount) : '', t.amount > 0 ? num(t.amount) : '', dmy(t.date), '9876.54'].map(q).join(';'))].join('\n'),
  raiffeisenCh: () => ['IBAN;Booked At;Text;Credit/Debit Amount;Balance;Valuta Date',
    ...sixMonths().map((t) => [IBAN_PLAIN, `${t.date} 00:00:00.0`, t.kind === 'rent' ? 'Dauerauftrag Hans Muster' : cardText(t), num(t.amount), '9876.54', `${t.date} 00:00:00.0`].join(';'))].join('\n'),
  neon: () => ['"Date";"Amount";"Original amount";"Original currency";"Exchange rate";"Description";"Subject";"Category";"Tags";"Wise";"Spaces"',
    ...sixMonths().map((t) => [t.date, num(t.amount), '', '', '', t.kind === 'p2p' ? 'Anna Keller' : t.kind === 'salary' ? 'ACME AG' : t.text, t.kind === 'p2p' ? 'Pizza' : t.kind === 'rent' ? 'Miete' : '', t.kind === 'salary' ? 'income' : 'shopping', '', 'no', 'no'].map(q).join(';'))].join('\n'),
  n26: () => ['"Date","Payee","Account number","Transaction type","Payment reference","Amount (EUR)","Amount (Foreign Currency)","Type Foreign Currency","Exchange Rate"',
    ...sixMonths().map((t) => [t.date, t.kind === 'p2p' ? 'Anna Keller' : t.kind === 'rent' ? 'Hans Muster' : t.kind === 'salary' ? 'ACME AG' : t.text,
      t.kind === 'p2p' || t.kind === 'rent' ? 'DE89370400440532013000' : '', t.kind === 'card' ? 'MasterCard Payment' : t.kind === 'salary' ? 'Income' : t.kind === 'atm' ? 'MasterCard Payment' : t.kind === 'debit' ? 'Direct Debit' : 'Outgoing Transfer',
      t.kind === 'salary' ? 'Lohn Juni' : '', num(t.amount), '', '', ''].map(q).join(','))].join('\n'),
  monzo: () => ['Transaction ID,Date,Time,Type,Name,Emoji,Category,Amount,Currency,Local amount,Local currency,Notes and #tags,Address,Receipt,Description,Category split,Money Out,Money In',
    ...sixMonths().map((t, i) => ['tx_0000' + i, dmy(t.date, '/'), '10:00:00', t.kind === 'p2p' ? 'Faster payment' : t.kind === 'salary' ? 'Faster payment' : 'Card payment', t.kind === 'p2p' ? 'Anna Keller' : t.kind === 'salary' ? 'ACME AG' : t.text, '',
      'general', num(t.amount), 'GBP', num(t.amount), 'GBP', '', '1 High Street London', '', t.text, '', t.amount < 0 ? num(t.amount) : '', t.amount > 0 ? num(t.amount) : ''].join(','))].join('\n'),
  chase: () => ['Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #',
    ...sixMonths().map((t) => [t.amount < 0 ? 'DEBIT' : 'CREDIT', mdy(t.date), t.kind === 'p2p' ? 'Zelle payment to Anna Keller 1234567890' : t.kind === 'salary' ? 'ACME AG PAYROLL PPD ID: 1234567890' : t.kind === 'rent' ? 'ONLINE TRANSFER TO Hans Muster REF #IB0ABCDEF' : t.text,
      num(t.amount), t.kind === 'card' ? 'DEBIT_CARD' : 'ACH_DEBIT', '9876.54', ''].join(','))].join('\n'),
  ingNl: () => ['"Datum";"Naam / Omschrijving";"Rekening";"Tegenrekening";"Code";"Af Bij";"Bedrag (EUR)";"Mutatiesoort";"Mededelingen"',
    ...sixMonths().map((t) => [t.date.replace(/-/g, ''), t.kind === 'p2p' ? 'Anna Keller' : t.kind === 'rent' ? 'Hans Muster' : t.kind === 'salary' ? 'ACME AG' : t.text, 'NL91ABNA0417164300',
      t.kind === 'p2p' || t.kind === 'rent' ? 'NL20INGB0001234567' : '', t.kind === 'card' ? 'BA' : 'OV', t.amount < 0 ? 'Af' : 'Bij', num(Math.abs(t.amount), ','),
      t.kind === 'card' ? 'Betaalautomaat' : t.kind === 'p2p' || t.kind === 'rent' ? 'Overschrijving' : 'Diversen', t.kind === 'card' ? 'Pasvolgnr: 001 Transactie: 12345678 Term: AB1234' : 'Naam: Laura Meier IBAN: NL91ABNA0417164300'].map(q).join(';'))].join('\n'),
  wellsFargoNoHeader: () => sixMonths().map((t) => [mdy(t.date), num(t.amount), '*', '', t.kind === 'p2p' ? 'ZELLE TO ANNA KELLER ON 06/12 REF # PP0ABC123' : t.kind === 'salary' ? 'ACME AG PAYROLL' : t.kind === 'rent' ? 'ONLINE TRANSFER REF #IBEABC TO HANS MUSTER' : `${t.text} CARD 1234`].map(q).join(',')).join('\n'),
  swisscardCredit: () => ['Transaction date,Booking date,Description,Card number,Currency,Amount,Debit/Credit,Status,Merchant Category,Registered Category',
    ...sixMonths().filter((t) => t.kind === 'card' || t.kind === 'debit').map((t) => [dmy(t.date), dmy(t.date), t.text, '4521 XXXX XXXX 1234', 'CHF', num(-t.amount), 'Debit', 'Posted', 'Shopping', 'Other'].join(',')),
    '30.09.2026,30.09.2026,PAYMENT THANK YOU,4521 XXXX XXXX 1234,CHF,-400.00,Credit,Posted,,'].join('\n'),
  wise: () => ['"TransferWise ID","Date","Amount","Currency","Description","Payment Reference","Running Balance","Exchange From","Exchange To","Exchange Rate","Payer Name","Payee Name","Payee Account Number","Merchant","Card Last Four Digits","Card Holder Full Name","Attachment","Note","Total fees"',
    ...sixMonths().map((t, i) => ['CARD-' + (1000000 + i), dmy(t.date, '-'), num(t.amount), 'CHF', t.kind === 'p2p' ? 'Sent money to Anna Keller' : t.kind === 'salary' ? 'Received money from ACME AG with reference Lohn' : t.kind === 'card' || t.kind === 'debit' ? `Card transaction of ${num(-t.amount)} CHF issued by ${t.text}` : t.text,
      '', '9876.54', '', '', '', t.kind === 'salary' ? 'ACME AG' : '', t.kind === 'p2p' ? 'Anna Keller' : '', t.kind === 'p2p' ? 'CH5604835012345678009' : '', t.kind === 'card' || t.kind === 'debit' ? t.text : '', t.kind === 'card' ? '1234' : '', NAME, '', '', '0.00'].map(q).join(','))].join('\n'),
};

const textOf = (x: string | Uint8Array) => (typeof x === 'string' ? x : A.decode(x));

describe('anonymizer: every studied bank layout', () => {
  for (const [bank, make] of Object.entries(LAYOUTS)) {
    it(`${bank}: keeps the subscriptions and nothing personal`, () => {
      const r = A.anonymise([{ name: bank, text: textOf(make()) }]);
      const csv = A.toCsv(r);
      if (process.env.DEBUG_ANON) console.log(bank, r.series.map((s) => `${s.cycle} ${s.count}x ${s.amount} ${s.label}`), r.removed);
      for (const p of PII) expect(csv.toLowerCase(), `${bank} leaks "${p}"`).not.toContain(p.toLowerCase());
      for (const s of [/netflix/i, /spotify/i, /disney/i, /apple\.com/i, /fitness park/i]) expect(csv, `${bank} misses ${s}`).toMatch(s);
      for (const s of [/coop/i, /migros/i, /restaurant/i, /galaxus/i, /twint|zelle|anna/i, /miete|muster/i]) expect(csv, `${bank} keeps ${s}`).not.toMatch(s);
      expect(csv).not.toMatch(/P3A91C2/);
      // Netflix: six charges, the October price rise stays in the same series.
      const nf = r.series.find((s) => /netflix/i.test(s.label))!;
      expect(nf.count).toBe(6);
      expect(nf.cycle).toBe('month');
      expect(nf.amount).toBe(18.9);
      // The only thing that leaves is these columns.
      expect(csv.split('\n')[0]).toBe('Date,Description,Amount,Currency');
      const subs = A.findSubscriptions(r, pages).map((s) => s.name);
      expect(subs).toEqual(expect.arrayContaining(['Netflix', 'Spotify', 'Disney+', 'Apple subscriptions']));
    });
  }
  it('says in plain words what it removed', () => {
    const r = A.anonymise([{ text: textOf(LAYOUTS.ubs!()) }]);
    const lines = A.describeRemoved(r).join('\n');
    expect(lines).toMatch(/name, address, account number and balances/);
    expect(lines).toMatch(/incoming payment/);
    expect(lines).toMatch(/do not repeat/);
    expect(r.removed.columns.map((c: { name: string }) => c.name)).toEqual(expect.arrayContaining(['Saldo', 'Transaktions-Nr.']));
  });
  it('leaves out the series the user unticks', () => {
    const r = A.anonymise([{ text: textOf(LAYOUTS.revolut!()) }]);
    const nf = r.series.find((s) => /netflix/i.test(s.label))!;
    expect(A.toCsv(r, [nf.id])).not.toMatch(/netflix/i);
  });
  it('merges several statements and counts overlapping rows once', () => {
    const all = textOf(LAYOUTS.revolut!()).split('\n');
    const head = all[0]!, rows = all.slice(1);
    const a = [head, ...rows.filter((l) => l.includes('2026-06-') || l.includes('2026-07-') || l.includes('2026-08-'))].join('\n');
    const b = [head, ...rows.filter((l) => !l.includes('2026-06-') && !l.includes('2026-07-'))].join('\n');   // August in both files
    const r = A.anonymise([{ text: a }, { text: b }]);
    expect(r.series.find((s) => /netflix/i.test(s.label))!.count).toBe(6);
  });
  it('refuses a file without transactions, saying so', () => {
    expect(() => A.anonymise([{ text: 'Hello\nworld' }])).toThrow(/could not find|no transactions/i);
  });
});

describe('anonymizer: pieces', () => {
  it('reads amounts in many formats', () => {
    expect(A.parseAmount("1'234.50")).toBe(1234.5);
    expect(A.parseAmount('1.234,50')).toBe(1234.5);
    expect(A.parseAmount('-218,55 €')).toBe(-218.55);
    expect(A.parseAmount('18.90-')).toBe(-18.9);
    expect(A.parseAmount('(18.90)')).toBe(-18.9);
    expect(A.parseAmount('9 408,58')).toBe(9408.58);
    expect(A.parseAmount('CHF -13.90')).toBe(-13.9);
    expect(A.parseAmount('12.00 CR')).toBe(12);
    expect(A.parseAmount('Netflix')).toBeNaN();
  });
  it('reads dates in many formats', () => {
    expect(A.toIsoDate('06.11.2026')).toBe('2026-11-06');
    expect(A.toIsoDate('11/06/2026', 'mdy')).toBe('2026-11-06');
    expect(A.toIsoDate('20261106')).toBe('2026-11-06');
    expect(A.toIsoDate('2026-11-06 10:12:33')).toBe('2026-11-06');
    expect(A.toIsoDate('02 janv. 25')).toBe('2025-01-02');
    expect(A.toIsoDate('1 mei', 'dmy', 2025)).toBe('2025-05-01');
    expect(A.toIsoDate('Nov 6, 2026')).toBe('2026-11-06');
    expect(A.toIsoDate('31.02.2026')).toBeNull();
  });
  it('cuts personal tokens out of descriptions', () => {
    const t: Record<string, number> = {};
    const out = A.scrub('KAUF VOM 05.06.2026 KARTEN NR. XXXX1234 NETFLIX.COM laura.meier@example.ch +41 79 123 45 67 CH93 0076 2011 6238 5295 7 Ref: ABC123456 Laura Meier', ['Laura Meier'], t);
    expect(out).toBe('KAUF VOM NETFLIX.COM');
    expect(t).toMatchObject({ names: 1, ibans: 1, cards: 1, emails: 1, phones: 1 });
  });
  it('cuts the person named in US direct debits (Bank of America INDN:, Chase IND NAME:) and the payment codes around it', () => {
    const t: Record<string, number> = {};
    expect(A.scrub('STATE FARM LIFE DES:L00SF6007 ID:XXXXXXXXXLU0720 INDN:JANE Q DOE 77MOR CO ID:9L00SF6007 PPD', [], t)).toBe('STATE FARM LIFE');
    expect(A.scrub('DOMINION ENERGY DES:DRAFT ID:2210054339250 INDN:JANE Q DOE CO ID:9570248695 WEB', [], t)).toBe('DOMINION ENERGY');
    expect(A.scrub('ORIG CO NAME:NETFLIX.COM ORIG ID:1234567890 DESC DATE:240801 CO ENTRY DESCR:SUBSCRIPT SEC:WEB TRACE#:021000021234567 EED:240801 IND ID:ABC123 IND NAME:JOHN SMITH TRN: 2141234567TC', [], t)).toBe('NETFLIX.COM');
    expect(t.names).toBe(3);
  });
  it('one-month statement: keeps a single charge from a known subscription service, nothing else that is single', () => {
    const csv = ['Date,Description,Amount',
      '2026-11-03,DISNEY PLUS,-13.90', '2026-11-06,CARD PAYMENT NETFLIX.COM 4521,-15.90', '2026-11-09,SPOTIFY P3A91C2,-12.95', '2026-11-09,APPLE.COM/BILL,-2.90',
      '2026-11-12,SWISSCOM (SCHWEIZ) AG,-65.00', '2026-11-04,COOP-1234 ZUERICH,-37.20', '2026-11-05,MIGROS ZUERICH HB,-52.85', '2026-11-07,AMAZON DE MARKETPLACE,-49.90',
      '2026-11-08,APPLE STORE ZURICH,-1299.00', '2026-11-10,SBB CFF FFS RAILWAY TICKET,-27.00', '2026-11-11,TWINT an Claude Martin,-20.00', '2026-11-25,LOHN ACME AG,5400.00'].join('\n');
    const r = A.anonymise([{ text: csv }]);
    expect(r.series.map((s) => s.label).sort()).toEqual(['APPLE.COM/BILL', 'CARD PAYMENT NETFLIX.COM', 'DISNEY PLUS', 'SPOTIFY', 'SWISSCOM (SCHWEIZ) AG']);
    expect(r.series.every((s) => s.cycle === 'once' && s.known)).toBe(true);
    const subs = A.findSubscriptions(r, pages);
    expect(subs.map((s) => s.name)).toEqual(expect.arrayContaining(['Netflix', 'Spotify', 'Disney+', 'Apple subscriptions']));
    expect(subs.every((s) => s.cycle === 'month')).toBe(true);
  });
  it('does not take groceries for a subscription when the price differs', () => {
    const csv = ['Date,Description,Amount', '2026-06-03,COOP BERN,-95.55', '2026-07-04,COOP BERN,-101.20', '2026-08-03,COOP BERN,-88.10', '2026-06-06,NETFLIX.COM,-15.90', '2026-07-06,NETFLIX.COM,-15.90'].join('\n');
    const labels = A.anonymise([{ text: csv }]).series.map((s) => s.label);
    expect(labels).toEqual(['NETFLIX.COM']);
  });
  it('finds a monthly service inside a merchant with other purchases (Amazon Prime)', () => {
    const rows = ['Date,Description,Amount'];
    for (let m = 6; m <= 11; m++) rows.push(`2026-${String(m).padStart(2, '0')}-21,AMAZON PRIME DE,-8.90`, `2026-${String(m).padStart(2, '0')}-${10 + m},AMAZON DE,-${(20 + m * 7.3).toFixed(2)}`);
    const s = A.anonymise([{ text: rows.join('\n') }]).series;
    expect(s.map((x) => [x.label, x.count])).toEqual([['AMAZON PRIME DE', 6]]);
  });
});

describe('anonymizer: PDF statements (text lines with positions, as pdf.js gives them)', () => {
  /** A statement page: name and IBAN on top, columns Date | Description | Debit | Credit | Balance, two-line descriptions, a split thousands number. */
  function page(): { str: string; x: number; y: number; w: number; page: number }[] {
    const it = (str: string, x: number, y: number, p = 1) => ({ str, x, y, w: str.length * 5, page: p });
    const out = [it('Laura Meier', 40, 760), it('Bahnhofstrasse 1, 8001 Zürich', 40, 748), it(`IBAN ${IBAN}`, 40, 736), it('Statement 01.06.2026 - 30.11.2026', 300, 760),
      it('Date', 40, 700), it('Description', 110, 700), it('Debit', 330, 700), it('Credit', 400, 700), it('Balance', 480, 700)];
    let y = 680;
    for (const t of sixMonths()) {
      const amt = Math.abs(t.amount).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
      out.push(it(t.date.split('-').reverse().join('.'), 40, y), it(t.kind === 'rent' ? 'Standing order' : t.text, 110, y), it(amt, t.amount < 0 ? 340 : 410, y), it("9'876.54", 480, y));
      if (t.kind === 'rent') out.push(it('Hans Muster', 110, y - 9));
      if (t.kind === 'card') out.push(it('Card 4521 XXXX XXXX 1234', 110, y - 9));
      y -= 22;
    }
    return out;
  }
  it('reads the table and keeps nothing personal', () => {
    const r = A.anonymise([{ name: 'statement.pdf', lines: A.groupPdfItems(page()) }]);
    const csv = A.toCsv(r);
    for (const p of [NAME, 'Muster', 'Keller', '4521', 'Bahnhofstrasse', IBAN, '9876', "9'876"]) expect(csv).not.toContain(p);
    for (const s of [/netflix/i, /spotify/i, /disney/i, /apple\.com/i, /fitness park/i]) expect(csv).toMatch(s);
    expect(csv).not.toMatch(/coop|migros|standing order|lohn/i);
    expect(r.series.find((s) => /netflix/i.test(s.label))!.count).toBe(6);
    expect(r.removed.holderNameFound).toBe(true);
  });
});

// ---- direction fails closed (F2): the sign of spending is never guessed; amount formats of the server (src/audit.ts) ----
describe('anonymizer: which sign is money out', () => {
  const months = [6, 7, 8, 9, 10, 11].map((m) => `2026-${String(m).padStart(2, '0')}`);
  /** R01: an incoming-heavy account. Three clients pay every month (positive), one Netflix charge a month (negative, a quarter of the rows). */
  const incomingHeavy = (fmt: (n: number) => string) => ['Date,Description,Amount',
    ...months.flatMap((m) => [`${m}-01,Honorar Kunde Anna Weber Fakeprojekt,${fmt(1200)}`, `${m}-02,Miete Eingang Mieter Fakemieter Wohnung 3,${fmt(1500)}`, `${m}-03,Rolf Meier Fakeauftrag,${fmt(800)}`, `${m}-05,NETFLIX.COM,${fmt(-15.9)}`])].join('\n');
  const labels = (r: Result) => r.series.map((s) => s.label).join('|');

  it('R01: an incoming-heavy file is ambiguous, so it asks instead of sending client names as spending', () => {
    const text = incomingHeavy((n) => n.toFixed(2));
    let err: (Error & { code?: string; file?: number }) | null = null;
    try { A.anonymise([{ name: 'a.csv', text }]); } catch (e) { err = e as Error; }
    expect(err?.code).toBe('ambiguous-direction');
    expect(err?.file).toBe(0);
    expect(err?.message).toMatch(/could not tell money in from money out/);
  });
  it('R01 with the user\'s answer: only Netflix remains', () => {
    const neg = A.anonymise([{ name: 'a.csv', text: incomingHeavy((n) => n.toFixed(2)) }], { spending: 'negative' });
    expect(labels(neg)).toMatch(/netflix/i);
    expect(labels(neg)).not.toMatch(/weber|meier|fakemieter/i);
    expect(A.toCsv(neg)).toMatch(/NETFLIX.COM,-15.90/);   // out is always written as a negative amount, so the server never has to ask
  });
  it('a credit-card export with only positive charges asks (it used to be guessed)', () => {
    const text = ['Date,Description,Amount', ...months.map((m) => `${m}-05,NETFLIX.COM,15.90`), ...months.map((m) => `${m}-09,SPOTIFY,12.95`)].join('\n');
    expect(() => A.anonymise([{ name: 'card.csv', text }])).toThrow(/could not tell money in from money out/);
    expect(labels(A.anonymise([{ name: 'card.csv', text }], { spending: 'positive' }))).toMatch(/netflix/i);
  });
  it('names the file that is ambiguous when there are several', () => {
    const ok = ['Date,Description,Amount', ...months.map((m) => `${m}-05,NETFLIX.COM,-15.90`), ...months.map((m) => `${m}-09,SPOTIFY,-12.95`)].join('\n');
    let err: (Error & { file?: number }) | null = null;
    try { A.anonymise([{ name: 'ok.csv', text: ok }, { name: 'bad.csv', text: incomingHeavy((n) => n.toFixed(2)) }]); } catch (e) { err = e as Error; }
    expect(err?.file).toBe(1);
    expect(err?.message).toMatch(/^bad\.csv: /);
  });
  it('explicit signs ("+" next to "-") are not ambiguous', () => {
    const r = A.anonymise([{ name: 'a.csv', text: incomingHeavy((n) => (n > 0 ? '+' : '') + n.toFixed(2)) }]);
    expect(labels(r)).toMatch(/netflix/i);
    expect(labels(r)).not.toMatch(/weber|meier|fakemieter/i);
  });
  it('S/H markers decide the direction, also with thousands separators ("1.200,00 H" is money in)', () => {
    const text = ['Datum;Text;Betrag', ...months.flatMap((m) => [`${m}-01;Honorar Kunde Anna Weber Fakeprojekt;1.200,00 H`, `${m}-02;Miete Eingang Mieter Fakemieter;1.500,00 H`, `${m}-03;Rolf Meier Fakeauftrag;800,00 H`, `${m}-05;NETFLIX.COM;15,90 S`])].join('\n');
    const r = A.anonymise([{ name: 'sh.csv', text }]);
    expect(labels(r)).toMatch(/netflix/i);
    expect(labels(r)).not.toMatch(/weber|meier|fakemieter/i);
    expect(A.toCsv(r)).toMatch(/NETFLIX.COM,-15.90/);   // out is always written as a negative amount, so the server never has to ask
  });
  it('parses S/H, thousand separators and every minus sign like the server', () => {
    expect(A.parseAmount('1.200,00 H')).toBe(1200);
    expect(A.parseAmount('59,00 S')).toBe(-59);
    expect(A.parseAmount('S 59,00')).toBe(-59);
    expect(A.parseAmount('1.200,00 S')).toBe(-1200);
    expect(A.parseAmount('1,234')).toBe(1234);
    expect(A.parseAmount('1.234')).toBe(1234);
    expect(A.parseAmount('0.500')).toBe(0.5);
    expect(A.parseAmount('12,50')).toBe(12.5);
    expect(A.parseAmount('1,234,567.80')).toBe(1234567.8);
    expect(A.parseAmount('‑' + '18.90')).toBe(-18.9);       // non-breaking hyphen
    expect(A.parseAmount('−' + '18,90')).toBe(-18.9);       // minus sign
    expect(A.parseAmount('–' + '18.90')).toBe(-18.9);       // en dash
    expect(A.parseAmount('CHF ‑' + '13.90')).toBe(-13.9);
  });
});

// Revolut's consolidated statement (layout of a real fr-CH export, own values): ~300 summary lines first, then one transaction table
// per currency account, amounts with the currency after them in one signed "Argent entrant/sortant" column.
describe('anonymizer: several tables after a long summary (Revolut consolidated statement)', () => {
  const pad = ',,,,,,,,,,,,,,';
  const summary = Array.from({ length: 120 }, (_, i) => `"Solde moyen T${i}","9,95 CHF","Solde d'ouverture","2,61 CHF"${pad}`).join('\n');
  const months = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin'];
  const chf = months.flatMap((m, i) => [`"3 ${m} 2026",Netflix,Commerçant,"-18,90 CHF","${(500 - i * 20).toFixed(2).replace('.', ',')} CHF","0,00 CHF"${pad}`, `"9 ${m} 2026","Change en DKK",Changes,"-50,00 CHF","400,00 CHF","0,00 CHF"${pad}`]).join('\n');
  const dkk = months.map((m) => `"12 ${m} 2026",Spotify,Commerçant,"-99,00 DKK","-12,95 CHF","1 603,10 DKK","197,22 CHF"${pad}`).join('\n');
  const csv = [`"Comptes courants Récapitulatifs"${pad}`, summary, `---------${pad}`, `"Relevé des transactions"${pad}`,
    `Date,Description,Catégorie,"Argent entrant/sortant",Solde,"Impôt retenu"${pad}`, chf, `---------${pad}`, `"Relevé des transactions"${pad}`,
    `Date,Description,Catégorie,"Argent entrant/sortant","Argent entrant/sortant",Solde,Solde${pad}`, dkk].join('\n');
  it('finds the tables below the summary and reads all of them', () => {
    const r = A.anonymise([{ name: 'revolut.csv', text: csv }]);
    expect(r.transactions).toBe(18);
    expect(A.findSubscriptions(r, pages).map((s) => s.name)).toEqual(expect.arrayContaining(['Netflix', 'Spotify']));
  });
});
