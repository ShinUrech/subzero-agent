/**
 * Bank presets: Swiss export layouts known by their real column titles (src/audit.ts BANK_PRESETS, twin in public/anonymizer.js).
 * The header rows below are the banks' own (sources in src/audit.ts: pfeffersack.ch/banken, kokonut-ch/SwissBankCsvParser fixtures,
 * tarioch/beancounttools); the rows under them are invented. Each case is one the column guessing alone got wrong or could not read.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { BANK_PRESETS, DirectionAmbiguousError, minimizeCsv, presetFor } from '../src/audit.js';

interface Anon {
  BANK_PRESETS: unknown[];
  presetFor(names: string[]): { bank: string } | null;
  readCsv(text: string): { bank: string | null; columns: { date: string; text: string[]; amount: string | null; debit: string | null } };
  anonymise(files: { name?: string; text: string }[]): { series: { label: string; count: number; amount: number }[] };
}
let A: Anon;
// @ts-expect-error plain browser script, no types: it sets globalThis.SZAnon
beforeAll(async () => { await import('../public/anonymizer.js'); A = (globalThis as unknown as { SZAnon: Anon }).SZAnon; });

const months = ['06', '07', '08', '09'];
const body = (out: string) => out.split('\n').slice(1);
/** Netflix and Spotify every month, a salary and a refund in: more rows IN than OUT, so a sign alone would not say which way the money went. */
type Row = { d: string; text: string; out?: string; in?: string };
const rowsOf = (): Row[] => months.flatMap((m) => [
  { d: `2026-${m}-05`, text: 'NETFLIX.COM', out: '15.90' },
  { d: `2026-${m}-09`, text: 'SPOTIFY P3A91C2', out: '12.95' },
  { d: `2026-${m}-25`, text: 'Lohn ACME AG', in: '5400.00' },
  { d: `2026-${m}-26`, text: 'Rueckzahlung Kunde Muster', in: '40.00' },
  { d: `2026-${m}-27`, text: 'Zahlungseingang Kunde Beispiel', in: '120.00' },
]);
const dmy = (iso: string) => iso.split('-').reverse().join('.');

describe('the presets', () => {
  it('server and device read with the same table', () => {
    expect(JSON.parse(JSON.stringify(A.BANK_PRESETS))).toEqual(JSON.parse(JSON.stringify(BANK_PRESETS)));
    expect(new Set(BANK_PRESETS.map((p) => p.bank))).toEqual(new Set(['UBS', 'Credit Suisse', 'PostFinance', 'ZKB', 'Raiffeisen', 'Revolut', 'Neon', 'Yuh']));
  });
  it('a preset matches only when all its titles are there ({CCY}: any currency code)', () => {
    expect(presetFor(['Datum', 'Bewegungstyp', 'Avisierungstext', 'Gutschrift in EUR', 'Lastschrift in EUR', 'Label', 'Kategorie'])?.bank).toBe('PostFinance');
    expect(presetFor(['Datum', 'Avisierungstext', 'Gutschrift in CHFX', 'Lastschrift in CHF'])).toBeNull();
    expect(presetFor(['Date', 'Description', 'Amount'])).toBeNull();
    expect(A.presetFor(['"Datum"', 'Buchungstext', 'ZKB-Referenz', 'Belastung CHF', 'Gutschrift CHF'].map((s) => s.replace(/"/g, '')))?.bank).toBe('ZKB');
  });
});

describe('server (src/audit.ts) with the presets', () => {
  it('UBS (English, wide export): the booking is in Description 1-3, not the plain Description column with the account name', () => {
    const head = 'Valuation date;Banking relationship;Portfolio;Product;IBAN;Ccy.;Date from;Date to;Description;Trade date;Booking date;Value date;Description 1;Description 2;Description 3;Transaction no.;Exchange rate;Individual amount;Debit;Credit;Balance';
    const csv = [head, ...rowsOf().map((r) => ['07.10.26', '0240 00254061', '', '0240 00254061.01C', 'CH9300762011623852957', 'CHF', '01.06.26', '30.09.26', 'UBS Personal Account', dmy(r.d), dmy(r.d), dmy(r.d), r.text, 'Zahlung Debitkarte', '', 'ZD81181TI0690091', '', '', r.out ?? '', r.in ?? '', '7854.90'].join(';'))].join('\n');
    const out = minimizeCsv(csv);
    expect(out.split('\n')[0]).toBe('Booking date;Description 1;Debit');
    expect(body(out)).toHaveLength(8);
    expect(out).not.toMatch(/UBS Personal Account|ACME|CH93/);
    expect(body(out)[0]).toMatch(/^05\.06\.2026;NETFLIX\.COM Zahlung Debitkarte;15\.90$/);
  });
  it('UBS (Italian, one signed amount): the minus is money out, without asking', () => {
    const head = "Data dell'operazione;Ora dell'operazione;Data di registrazione;Data di valuta;Moneta;Importo della transazione;Addebito/Accredito;Saldo;N. di transazione;Descrizione1;Descrizione2;Descrizione3;Note a piè di pagina";
    const csv = [head, ...rowsOf().map((r) => [r.d, '', r.d, r.d, 'CHF', r.out ? '-' + r.out : r.in, r.out ? 'Addebito' : 'Accredito', '600.00', '123456TI1234567', r.text, '', '', ''].join(';'))].join('\n');
    const out = minimizeCsv(csv);
    expect(out.split('\n')[0]).toBe('Data di registrazione;Descrizione1;Importo della transazione');
    expect(body(out)).toHaveLength(8);
    expect(out).not.toMatch(/ACME|Muster|Beispiel/);
    // without the preset (the same table, columns renamed) the sign alone does not say it
    expect(() => minimizeCsv(csv.replace('N. di transazione', 'Riferimento'))).toThrow(DirectionAmbiguousError);
  });
  it('UBS (older layout): one signed Betrag, positive is money in', () => {
    const csv = ['Kontonummer;Valuta;Buchungsdatum;Währung;Betrag;Buchungstext', ...rowsOf().map((r) => ['0235 00123456.40', dmy(r.d), dmy(r.d), 'CHF', r.out ? '-' + r.out : r.in, r.text].join(';'))].join('\n');
    const out = minimizeCsv(csv);
    expect(out.split('\n')[0]).toBe('Buchungsdatum;Buchungstext;Betrag');
    expect(body(out).every((l) => /;-\d+\.\d\d$/.test(l))).toBe(true);
    expect(body(out)).toHaveLength(8);
  });
  it('Credit Suisse ("Buchungen suchen" export): Belastung is money out, the Text column is the description', () => {
    const csv = ['Buchungsdatum;Text;Belastung;Gutschrift;Valutadatum;Saldo', ...rowsOf().map((r) => [dmy(r.d), r.text, r.out ?? '', r.in ?? '', dmy(r.d), ''].join(';')), 'TOTAL SPALTE;;250.80;22240.00;;'].join('\n');
    const out = minimizeCsv(csv);
    expect(out.split('\n')[0]).toBe('Buchungsdatum;Text;Belastung');
    expect(body(out)).toHaveLength(8);
    expect(out).not.toMatch(/TOTAL|ACME/);
  });
  it('PostFinance e-finance in Italian and English: an empty row under the titles, "Testo di avviso" is the description', () => {
    const pre = ['Data dal:;01.06.2026;;;;;', 'Data al:;30.09.2026;;;;;', 'Conto:;CH9300762011623852957;;;;;', 'Moneta:;CHF;;;;;', ';;;;;;'];
    const rows = (r: Row) => [dmy(r.d), 'Registrazione contabile', r.text, r.in ?? '', r.out ? '-' + r.out : '', '', 'Varie'].join(';');
    const it = [...pre, 'Data;Tipo di movimento;Testo di avviso;Accredito in CHF;Addebito in CHF;Tag;Categoria', ';;;;;;', ...rowsOf().map(rows), ';;;;;;', 'Disclaimer:;;;;;;'].join('\n');
    const out = minimizeCsv(it);
    expect(out.split('\n')[0]).toBe('Data;Testo di avviso;Addebito in CHF');
    expect(body(out)).toHaveLength(8);
    expect(out).not.toMatch(/CH93|ACME|Disclaimer/);
    const en = it.replace('Data;Tipo di movimento;Testo di avviso;Accredito in CHF;Addebito in CHF;Tag;Categoria', 'Date;Booking type;Notification text;Credit in CHF;Debit in CHF;Tag;Category');
    expect(minimizeCsv(en).split('\n')[0]).toBe('Date;Notification text;Debit in CHF');
  });
  it('ZKB (two Zahlungszweck columns): Buchungstext and Belastung CHF', () => {
    const head = '"Datum";"Buchungstext";"Zahlungszweck";"Whg";"Betrag Detail";"ZKB-Referenz";"Referenznummer";"Belastung CHF";"Gutschrift CHF";"Valuta";"Saldo CHF";"Zahlungszweck";"Details"';
    const csv = [head, ...rowsOf().map((r) => [dmy(r.d), r.text, '', '', '', 'L123456789', '', r.out ?? '', r.in ?? '', dmy(r.d), "23'951.80", '', ''].map((c) => `"${c}"`).join(';'))].join('\n');
    const out = minimizeCsv(csv);
    expect(out.split('\n')[0]).toBe('Datum;Buchungstext;Belastung CHF');
    expect(body(out)).toHaveLength(8);
  });
  it('Raiffeisen: one signed amount, more money in than out, no question', () => {
    const csv = ['IBAN;Booked At;Text;Details;Credit/Debit Amount;Balance;Valuta Date', ...rowsOf().map((r) => ['CH9300762011623852957', r.d + ' 00:00:00.0', r.text, '', r.out ? '-' + r.out : r.in, '2078.76', r.d + ' 00:00:00.0'].join(';'))].join('\n');
    const out = minimizeCsv(csv);
    expect(out.split('\n')[0]).toBe('Booked At;Text;Credit/Debit Amount');
    expect(body(out)).toHaveLength(8);
    expect(out).not.toMatch(/ACME|Muster/);
  });
});

describe('on the device (public/anonymizer.js) with the presets', () => {
  it('UBS wide export: the description comes from Description 1, not the account name', () => {
    const head = 'Valuation date;Banking relationship;Portfolio;Product;IBAN;Ccy.;Date from;Date to;Description;Trade date;Booking date;Value date;Description 1;Description 2;Description 3;Transaction no.;Exchange rate;Individual amount;Debit;Credit;Balance';
    const csv = [head, ...rowsOf().map((r) => ['07.10.26', '0240 00254061', '', '0240 00254061.01C', 'CH9300762011623852957', 'CHF', '01.06.26', '30.09.26', 'UBS Personal Account', dmy(r.d), dmy(r.d), dmy(r.d), r.text, '', '', 'ZD81181TI0690091', '', '', r.out ?? '', r.in ?? '', '7854.90'].join(';'))].join('\n');
    const read = A.readCsv(csv);
    expect(read.bank).toBe('UBS');
    expect(read.columns).toMatchObject({ date: 'Booking date', text: ['Description 1', 'Description 2', 'Description 3'], debit: 'Debit' });
    const labels = A.anonymise([{ text: csv }]).series.map((s) => s.label.toUpperCase());
    expect(labels.some((l) => l.includes('NETFLIX'))).toBe(true);
    expect(labels.join(' ')).not.toMatch(/UBS PERSONAL/);
  });
  it('PostFinance in Italian and UBS in Italian (signed, mostly money in) are read without a question', () => {
    const pf = ['Data;Tipo di movimento;Testo di avviso;Accredito in CHF;Addebito in CHF;Tag;Categoria', ';;;;;;', ...rowsOf().map((r) => [dmy(r.d), 'Registrazione contabile', r.text, r.in ?? '', r.out ? '-' + r.out : '', '', 'Varie'].join(';'))].join('\n');
    expect(A.readCsv(pf).columns).toMatchObject({ text: ['Testo di avviso'], debit: 'Addebito in CHF' });
    const ubs = ["Data dell'operazione;Ora dell'operazione;Data di registrazione;Data di valuta;Moneta;Importo della transazione;Addebito/Accredito;Saldo;N. di transazione;Descrizione1;Descrizione2;Descrizione3;Note a piè di pagina",
      ...rowsOf().map((r) => [r.d, '', r.d, r.d, 'CHF', r.out ? '-' + r.out : r.in, r.out ? 'Addebito' : 'Accredito', '600.00', '123456TI1234567', r.text, '', '', ''].join(';'))].join('\n');
    for (const text of [pf, ubs]) {
      const s = A.anonymise([{ text }]).series.map((x) => x.label.toUpperCase()).join(' ');
      expect(s).toMatch(/NETFLIX/);
      expect(s).toMatch(/SPOTIFY/);
      expect(s).not.toMatch(/ACME|LOHN/);
    }
  });
});
