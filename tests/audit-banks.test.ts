/**
 * The raw-upload path: src/audit.ts is the only filter between a bank export and the AI model.
 * Fixtures under tests/fixtures/ are SYNTHETIC (invented people, merchants and numbers) trimmed from a stress-test corpus.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { minimizeCsv, minimizeStatements, parseAmount, scrubDescription } from '../src/audit.js';

const fx = (name: string, enc = 'utf-8') => new TextDecoder(enc, { ignoreBOM: true }).decode(readFileSync(join(__dirname, 'fixtures', name)));
const lines = (out: string) => out.split('\n');
const body = (out: string) => lines(out).slice(1);
/**
 * Everything a person would not want sent as a "subscription": rent, family, doctor, income, transfers.
 * Known residual, NOT asserted here: a person's name inside a RECURRING description (holder name in the text, "TWINT Max Muster" paid twice)
 * still passes, because the server cannot tell a name from a merchant. The on-device anonymiser is the layer for that.
 */
const SENSITIVE = /Miete|Mietzins|Hauser|Praxis|Keller|Alimente|Sophie|Fakewerk|Lohn|Gutschrift|Dauerauftrag|Sparkonto/i;
/** Identifiers that must never survive in a description. */
const IDENTIFIERS = /CH44|CH93|DE89|3199|5412|7534|\b3456\b|079 555|@|80\.123\.456|KREF/;
const SUBS = ['NETFLIX', 'SPOTIFY', 'DISNEY'];

/** What every parsed bank export must satisfy: three columns only, known services found, nothing sensitive, no income. */
function expectClean(out: string, header: string, opts: { amounts?: RegExp; sep?: string } = {}) {
  const sep = opts.sep ?? ';';
  expect(lines(out)[0]).toBe(header);
  const rows = body(out);
  expect(rows.length).toBeGreaterThanOrEqual(6);
  for (const s of SUBS) expect(rows.filter((r) => r.toUpperCase().includes(s)).length).toBeGreaterThanOrEqual(2);
  expect(out).not.toMatch(SENSITIVE);
  expect(out).not.toMatch(IDENTIFIERS);
  expect(out).not.toMatch(/5'?\.?400|9'?\.?876|9'?\.?936|5001|3\.0\d\d,\d\d/);   // salary and balances
  for (const r of rows) expect(r.split(sep).length).toBeGreaterThanOrEqual(3);
  if (opts.amounts) for (const r of rows) expect(r).toMatch(opts.amounts);
}

describe('Swiss exports (F15)', () => {
  it('UBS: ignores the empty Einzelbetrag column and uses Belastung', () => {
    const out = minimizeCsv(fx('ubs.csv'));
    expectClean(out, 'Buchungsdatum;Beschreibung1;Belastung', { amounts: /;\d+\.\d\d$/ });
    expect(out).not.toMatch(/Abschluss|Transaktions|Kartennummer 5412/);
  });
  it('PostFinance (Windows-1252, header lines above the table): Lastschrift is the spending column', () => {
    const out = minimizeCsv(fx('postfinance-win1252.csv', 'windows-1252'));
    expectClean(out, 'Buchungsdatum;Avisierungstext;Lastschrift in CHF', { amounts: /;-\d+\.\d\d$/ });
    expect(out).not.toMatch(/Fakemann|Gutschrift in CHF|Kategorie/);
  });
  it('ZKB: takes Belastung CHF, not the "Betrag Detail" text column, and not Saldo', () => {
    const out = minimizeCsv(fx('zkb.csv'));
    expectClean(out, 'Datum;Buchungstext;Belastung CHF');
    expect(out).not.toMatch(/ZKB-1|RF18|Betrag Detail|Saldo/);
    expect(body(out).find((r) => r.includes('NETFLIX'))).toMatch(/;17\.90$/);
  });
  it('Raiffeisen (BOM, signed Credit/Debit Amount column, Valuta Date ignored)', () => {
    const out = minimizeCsv(fx('raiffeisen-bom.csv'));
    expectClean(out, 'Booked At;Text;Credit/Debit Amount', { amounts: /;-\d+\.\d\d$/ });
    expect(out).not.toMatch(/Valuta|Balance/);
  });
  it('Revolut and Wise: description column, signed Amount, balance never used', () => {
    const rev = minimizeCsv(fx('revolut.csv'), {});
    expectClean(rev, 'Started Date,Description,Amount', { sep: ',', amounts: /,-\d+\.\d\d$/ });
    const wise = minimizeCsv(fx('wise.csv'));
    expect(lines(wise)[0]).toBe('Date,Description,Amount');
    for (const s of SUBS) expect(body(wise).filter((r) => r.toUpperCase().includes(s)).length).toBeGreaterThanOrEqual(2);
    expect(wise).not.toMatch(/5000\.00|Running|TransferWise|CH44|Payer|Payee|Holder/);
    expect(wise).not.toMatch(SENSITIVE);
  });
  it('Neon and Yuh: Amount (not Original amount) and DEBIT (not DEBIT CURRENCY)', () => {
    const neon = minimizeCsv(fx('neon.csv'));
    expectClean(neon, 'Date;Description;Amount', { amounts: /;-\d+\.\d\d$/ });
    const yuh = minimizeCsv(fx('yuh.csv'));
    expectClean(yuh, 'DATE;ACTIVITY NAME;DEBIT', { amounts: /;\d+\.\d\d$/ });
    expect(yuh).not.toMatch(/CHF|FAKEBURG|CARD/);
  });
});

describe('German and French exports', () => {
  it('ING-like: Buchung/Valuta dates, Verwendungszweck as description, Betrag and never the Saldo column', () => {
    const out = minimizeCsv(fx('ing-de-win1252.csv', 'windows-1252'));
    expectClean(out, 'Buchung;Verwendungszweck;Betrag', { amounts: /;"-\d+,\d\d"$/ });
    expect(out).not.toMatch(/Lastschrift|Auftraggeber/);
  });
  it('Sparkasse-like: Verwendungszweck beats Buchungstext, standing orders still dropped, SEPA references cut', () => {
    const out = minimizeCsv(fx('sparkasse-win1252.csv', 'windows-1252'));
    expectClean(out, 'Buchungstag;Verwendungszweck;Betrag', { amounts: /;"-\d+,\d\d"$/ });
    expect(out).not.toMatch(/FOLGELASTSCHRIFT|KARTENZAHLUNG|Beguenstigter|BYLADEM/i);
  });
  it('Commerzbank-like: Buchungstag (not Wertstellung), Buchungstext, Betrag; Umsatzart never read as an amount column', () => {
    const out = minimizeCsv(fx('commerzbank.csv', 'windows-1252'));
    expectClean(out, 'Buchungstag;Buchungstext;Betrag', { amounts: /;"-\d+,\d\d"$/ });
  });
  it('French: Libellé with Débit/Crédit columns, and with a signed Montant', () => {
    const dc = minimizeCsv(fx('fr-debit-credit.csv'));
    expect(lines(dc)[0]).toBe('Date;Libellé;Débit euros');
    expect(body(dc).some((r) => /DISNEY/.test(r)) && body(dc).some((r) => /NETFLIX/.test(r)) && body(dc).some((r) => /SPOTIFY/.test(r))).toBe(true);
    expect(dc).not.toMatch(/HAUSER|LOYER|RUE DES FLEURS|VIR /i);
    const signed = minimizeCsv(fx('fr-montant.csv'));
    expect(lines(signed)[0]).toBe('Date opération;Libellé;Montant');
    expect(signed).not.toMatch(/HAUSER|LOYER|FLEURS|VIR /i);
    expect(body(signed).find((r) => r.includes('NETFLIX'))).toMatch(/"-17,90"$/);
  });
});

describe('Soll/Haben markers', () => {
  it('reads "1.450,00 S" / "5.400,00 H" suffixes: S is spending, H is income', () => {
    const out = minimizeCsv(fx('soll-haben-suffix.csv'));
    expect(lines(out)[0]).toBe('Buchungstag;Verwendungszweck;Betrag');
    expect(body(out).find((r) => r.includes('NETFLIX'))).toBe('06.01.2026;NETFLIX.COM;"17,90 S"');
    expect(out).not.toMatch(/ H$|Lohn|Fakewerk|5\.400/m);
  });
  it('reads a separate S/H indicator column (amounts unsigned)', () => {
    const out = minimizeCsv(fx('soll-haben-indicator.csv'));
    expect(lines(out)[0]).toBe('Valutadatum;Verwendungszweck;Betrag');
    expect(body(out).find((r) => r.includes('NETFLIX'))).toBe('06.01.2026;NETFLIX.COM;"17,90"');
    expect(out).not.toMatch(/Lohn|Fakewerk|5\.400/);
  });
  it('resolves "Valutadatum" as the date by looking at its values', () => {
    const out = minimizeCsv(fx('soll-haben-valuta.csv'));
    expect(lines(out)[0]).toBe('Valutadatum;Verwendungszweck;Betrag');
    expect(body(out).filter((r) => /^\d\d\.\d\d\.2026;/.test(r)).length).toBe(body(out).length);
  });
  it('a lone "1.200,00 H" credit is not spending, and an H-only file has nothing to send', () => {
    const csv = 'Buchungstag;Verwendungszweck;Betrag\n01.03.2026;Honorar Kunde;1.200,00 H\n01.04.2026;Honorar Kunde;1.200,00 H\n05.04.2026;NETFLIX.COM;17,90 S\n05.05.2026;NETFLIX.COM;17,90 S\n';
    expect(lines(minimizeCsv(csv))).toEqual(['Buchungstag;Verwendungszweck;Betrag', '05.04.2026;NETFLIX.COM;"17,90 S"', '05.05.2026;NETFLIX.COM;"17,90 S"']);
  });
  it('a D/C indicator column works the same way', () => {
    const csv = 'Date,Description,Amount,DC\n2026-03-01,SPOTIFY,12.95,D\n2026-04-01,SPOTIFY,12.95,D\n2026-04-02,REFUND,12.95,C\n2026-04-03,REFUND,12.95,C\n';
    expect(lines(minimizeCsv(csv))).toEqual(['Date,Description,Amount', '2026-03-01,SPOTIFY,12.95', '2026-04-01,SPOTIFY,12.95']);
  });
});

describe('quoted multi-line cells', () => {
  it('parses quotes before splitting lines', () => {
    const csv = [
      'Date,Description,Amount',
      '2026-01-03,"DISNEY\nPLUS\nREF 130099 Lukas",-13.90',
      '2026-01-04,"COOP\nFAKEBURG\nREF 140099",-37.13',
      '2026-02-03,"DISNEY\nPLUS\nREF 230099 Lukas",-13.90',
      '2026-02-05,"A ""quoted"", comma",-5.00',
      '2026-03-03,"DISNEY\r\nPLUS\r\nREF 330099 Lukas",-13.90',
    ].join('\n');
    const out = lines(minimizeCsv(csv));
    expect(out).toEqual(['Date,Description,Amount', '2026-01-03,DISNEY PLUS REF Lukas,-13.90', '2026-02-03,DISNEY PLUS REF Lukas,-13.90', '2026-03-03,DISNEY PLUS REF Lukas,-13.90']);
  });
});

describe('payment direction fails closed (F2/F3)', () => {
  const freelancer = [
    'Date,Description,Amount',
    ...[1, 2, 3, 4, 5, 6].flatMap((m) => [`2026-0${m}-03,Rechnung Kunde Meier AG Anna Weber,500.00`, `2026-0${m}-07,Rechnung Kunde Fakeklient GmbH Anna Weber,750.00`, `2026-0${m}-10,Zahlung Frau Anna Weber Honorar,1200.00`]),
    '2026-01-06,NETFLIX.COM,-17.90', '2026-02-06,NETFLIX.COM,-17.90',
  ].join('\n');

  it('refuses a file where fewer than half of the rows are negative and nothing says which side is spending', () => {
    expect(() => minimizeCsv(freelancer)).toThrow(/could not tell money in from money out/);
    expect(() => minimizeCsv(freelancer)).toThrow(/Nothing was passed to the AI model/);
    try { minimizeCsv(freelancer); } catch (e) { expect((e as { code?: string }).code).toBe('ambiguous-direction'); }
  });
  it('refuses a credit-card export with a few refunds (a third of the rows negative) rather than reading the refunds as the spending', () => {
    const cc = 'Date,Description,Amount\n2026-01-03,SPOTIFY,12.95\n2026-02-03,SPOTIFY,12.95\n2026-03-03,SPOTIFY,12.95\n2026-01-05,REFUND SHOP,-20\n2026-02-05,REFUND SHOP,-20\n2026-02-06,COFFEE,4\n';
    expect(() => minimizeCsv(cc)).toThrow(/could not tell money in from money out/);
    expect(minimizeCsv(cc, { spending: 'positive' })).toContain('SPOTIFY');
  });
  it('refuses an all-positive credit-card export, but takes the answer once the user gives it', () => {
    const cc = fx('creditcard-positive.csv');
    expect(() => minimizeCsv(cc)).toThrow(/could not tell money in from money out/);
    const out = minimizeCsv(cc, { spending: 'positive' });
    expect(lines(out)[0]).toBe('Datum;Beschreibung;Betrag');
    expect(body(out).some((r) => r.includes('NETFLIX'))).toBe(true);
    expect(() => minimizeCsv(freelancer, { spending: 'negative' })).not.toThrow();
    expect(minimizeCsv(freelancer, { spending: 'negative' })).toContain('NETFLIX.COM');
    expect(minimizeCsv(freelancer, { spending: 'negative' })).not.toMatch(/Weber|Meier|Rechnung|Honorar/);
  });
  it('an explicit marker makes the answer unambiguous even when almost every row is income', () => {
    const csv = 'Date,Description,Amount\n2026-01-03,Honorar A,+500.00\n2026-02-03,Honorar A,+500.00\n2026-03-03,Honorar B,+750.00\n2026-04-03,Honorar B,+750.00\n2026-01-06,NETFLIX.COM,-17.90\n2026-02-06,NETFLIX.COM,-17.90\n';
    expect(minimizeCsv(csv)).toBe('Date,Description,Amount\n2026-01-06,NETFLIX.COM,-17.90\n2026-02-06,NETFLIX.COM,-17.90');
  });
  it('separate debit and credit columns never need the sign rule', () => {
    const csv = 'Datum;Text;Soll;Haben\n2026-09-03;NETFLIX;18.90;\n2026-10-03;NETFLIX;18.90;\n2026-10-25;ACME;;4200\n2026-11-25;ACME;;4200\n2026-11-26;ACME;;4200\n2026-11-27;ACME;;4200\n';
    expect(minimizeCsv(csv).split('\n')).toEqual(['Datum;Text;Soll', '2026-09-03;NETFLIX;18.90', '2026-10-03;NETFLIX;18.90']);
  });
  it('names the file and carries the error code when several files are uploaded', () => {
    const ok = 'Date,Description,Amount\n2026-01-06,NETFLIX.COM,-17.90\n2026-02-06,NETFLIX.COM,-17.90\n';
    let err: (Error & { code?: string; file?: number }) | undefined;
    try { minimizeStatements([ok, fx('creditcard-positive.csv')]); } catch (e) { err = e as typeof err; }
    expect(err?.message).toMatch(/^File 2: .*could not tell money in from money out/);
    expect(err?.code).toBe('ambiguous-direction');
    expect(err?.file).toBe(2);
    expect(minimizeStatements([ok, fx('creditcard-positive.csv')], { spending: 'positive' })).toContain('NETFLIX');
  });
});

describe('fails closed when the description cannot be found', () => {
  it('a table with date and amount but no description column sends nothing', () => {
    const csv = 'Datum;Name;Kontonummer;Betrag\n01.01.2026;Lukas Fakemann;CH44 3199 9123 0008 8901 2;-13.90\n01.02.2026;Lukas Fakemann;CH44 3199 9123 0008 8901 2;-13.90\n';
    expect(() => minimizeCsv(csv)).toThrow(/description/i);
    expect(() => minimizeCsv(csv)).toThrow(/Nothing was passed to the AI model/);
  });
  it('a "description" column that holds no text is not used either', () => {
    const csv = 'Date,Description,Amount\n2026-01-01,,-13.90\n2026-02-01,,-13.90\n';
    expect(() => minimizeCsv(csv)).toThrow(/Nothing was passed to the AI model/);
  });
  it('a date column whose values are not dates is not sent', () => {
    const csv = 'Date,Description,Amount\nLukas Fakemann,NETFLIX,-13.90\nLukas Fakemann,NETFLIX,-13.90\n';
    expect(() => minimizeCsv(csv)).toThrow(/Nothing was passed to the AI model/);
  });
});

describe('amount formats', () => {
  it('reads Soll/Haben letters, thousands separators and unicode minus signs', () => {
    expect(parseAmount('1.200,00 H')).toBe(1200);
    expect(parseAmount('1.200,00 S')).toBe(-1200);
    expect(parseAmount('59,00 D')).toBe(-59);
    expect(parseAmount('59,00 CR')).toBe(59);
    expect(parseAmount("1'234.50")).toBe(1234.5);
    expect(parseAmount('1,234')).toBe(1234);
    expect(parseAmount('1.234')).toBe(1234);
    expect(parseAmount('1,234,567.89')).toBe(1234567.89);
    expect(parseAmount('1.234.567,89')).toBe(1234567.89);
    expect(parseAmount('12,5')).toBe(12.5);
    expect(parseAmount('0.500')).toBe(0.5);
    expect(parseAmount('‑18.90')).toBe(-18.9);     // non-breaking hyphen
    expect(parseAmount('−18,90 CHF')).toBe(-18.9);   // minus sign
    expect(parseAmount('–18.90')).toBe(-18.9);       // en dash
    expect(parseAmount('-16,90 CHF')).toBe(-16.9);
    expect(parseAmount('18.90 USD')).toBe(18.9);          // "D" inside a currency code is not a debit marker
  });
});

describe('scrubDescription: identifiers', () => {
  it('cuts IBANs written with dashes, dots or no spaces', () => {
    for (const iban of ['CH44-3199-9123-0008-8901-2', 'CH44.3199.9123.0008.8901.2', 'CH4431999123000889012', 'DE89 3704 0044 0532 0130 00', 'ch44 3199 9123 0008 8901 2']) {
      const d = scrubDescription(`Uebertrag auf Sparkonto ${iban} Dank`);
      expect(d).toBe('Uebertrag auf Sparkonto Dank');
    }
  });
  it('cuts obfuscated e-mail addresses', () => {
    for (const mail of ['lukas.fakemann[at]example.org', 'lukas.fakemann (at) example.org', 'lukas.fakemann{at}example.org', 'lukas.fakemann[at]example[dot]org', 'lukas.fakemann@example.org']) {
      expect(scrubDescription(`PayPal Europe ${mail} Abo`)).toBe('PayPal Europe Abo');
    }
  });
  it('keeps cutting policy, AHV and phone numbers, card numbers and SEPA references', () => {
    expect(scrubDescription('HELSANA Police 80.123.456 Abo')).toBe('HELSANA Police Abo');
    expect(scrubDescription('Beitrag AHV 756.1234.5678.97 Mai')).toBe('Beitrag AHV Mai');
    expect(scrubDescription('SWISSCOM Mobile 079 555 12 34')).toBe('SWISSCOM Mobile');
    expect(scrubDescription('Zahlung Maestro NETFLIX.COM, Karte 3456, Lukas')).toBe('Zahlung Maestro NETFLIX.COM, Lukas');
    expect(scrubDescription('Einkauf Karte Nr. 54127534, DISNEY PLUS')).toBe('Einkauf DISNEY PLUS');
    expect(scrubDescription('FITNESS PARK KREF+202612 EREF+AB12 Mai')).toBe('FITNESS PARK Mai');
  });
  it('does not eat ordinary text', () => {
    expect(scrubDescription('PS5 GAME PASS ABO 2 MONATE')).toBe('PS5 GAME PASS ABO 2 MONATE');
    expect(scrubDescription('Card payment at Coop (at) Bahnhof')).toBe('Card payment at Coop (at) Bahnhof');
  });
});
