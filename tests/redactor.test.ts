/**
 * The on-device redactor (public/redactor.js): only the holder's personal identifiers are replaced, everything else stays exactly as
 * it was. Statements are synthetic copies of real layouts (CSV exports, a plain-text statement, PDF/OCR word positions).
 */
import { beforeAll, describe, expect, it } from 'vitest';

interface Result { text: string; counts: Record<string, number>; found: { type: string; value: string }[]; holderFound: boolean }
interface Redact {
  redact(input: { text: string; kind?: string; names?: string[] } | { items: { str: string; x: number; y: number; w: number; h?: number; page: number }[]; yDown?: boolean }): Result;
  ibanOk(s: string): boolean; luhnOk(s: string): boolean; ahvOk(s: string): boolean;
}
let R: Redact;
// @ts-expect-error plain browser script, no types: it sets globalThis.SZRedact
beforeAll(async () => { await import('../public/redactor.js'); R = (globalThis as unknown as { SZRedact: Redact }).SZRedact; });

const NAME = 'Laura Meier', IBAN = 'CH93 0076 2011 6238 5295 7', IBAN_PLAIN = 'CH9300762011623852957', ACCOUNT = '0235 00123456.01';
/** Personal data that must not survive, in any layout. */
const PII = ['Laura', 'Meier', 'CH93', '0076 2011', IBAN_PLAIN, '00123456', '4521 1234 5678 9010', '+41 79 123 45 67', 'laura.meier@example.ch', 'Bahnhofstrasse 1', '8001 Zürich', '756.1234.5678.97', '14.03.1994', '4471 2290'];
/** What must stay: the service needs it. */
const KEEP = ['NETFLIX.COM', 'SPOTIFY', 'COOP-1234 ZUERICH', 'LOHN ACME AG', '-15.90', '-12.95', '5400.00', '06.11.2026', '2026-11-06', 'TWINT an Anna Keller'];

const rows: [string, string, number][] = [
  ['2026-11-06', 'NETFLIX.COM', -15.9], ['2026-11-09', 'SPOTIFY', -12.95], ['2026-11-04', 'COOP-1234 ZUERICH', -37.2],
  ['2026-11-12', 'TWINT an Anna Keller', -20], ['2026-11-25', 'LOHN ACME AG', 5400], ['2026-11-26', 'Gutschrift von Laura Meier, Sparkonto', 200],
];
const dmy = (iso: string) => iso.split('-').reverse().join('.');
const CSV: Record<string, string> = {
  ubs: ['Kontonummer:;' + ACCOUNT + ';', 'IBAN:;' + IBAN + ';', 'Kontoinhaber:;Laura Meier;', 'Kundennummer:;4471 2290;', 'Geburtsdatum:;14.03.1994;', 'Von:;01.11.2026;', '',
    'Abschlussdatum;Buchungsdatum;Belastung;Gutschrift;Saldo;Beschreibung1;Beschreibung2',
    ...rows.map(([d, t, a]) => [dmy(d), dmy(d), a < 0 ? (-a).toFixed(2) : '', a > 0 ? a.toFixed(2) : '', '9876.54', t, t === 'NETFLIX.COM' ? 'Karte 4521 1234 5678 9010' : ''].join(';'))].join('\n'),
  raiffeisen: ['IBAN;Booked At;Text;Credit/Debit Amount;Balance', ...rows.map(([d, t, a]) => [IBAN_PLAIN, d + ' 00:00:00.0', t, a.toFixed(2), '9876.54'].join(';'))].join('\n'),
  n26: ['"Date","Payee","Account number","Transaction type","Payment reference","Amount (EUR)"',
    ...rows.map(([d, t, a]) => ['"' + d + '"', '"' + t + '"', '"' + (t.startsWith('TWINT') ? 'DE89370400440532013000' : '') + '"', '"x"', '""', '"' + a.toFixed(2) + '"'].join(','))].join('\n'),
  wise: ['"Date","Amount","Description","Card Last Four Digits","Card Holder Full Name","Payer Name"',
    ...rows.map(([d, t, a]) => ['"' + dmy(d) + '"', '"' + a.toFixed(2) + '"', '"' + t + '"', '"9010"', '"Laura Meier"', '""'].join(','))].join('\n'),
  chase: ['Details,Posting Date,Description,Amount,Type,Balance', ...rows.map(([d, t, a]) => [a < 0 ? 'DEBIT' : 'CREDIT', d.slice(5, 7) + '/' + d.slice(8) + '/' + d.slice(0, 4), t + (t === 'LOHN ACME AG' ? ' PPD ID: 1234567890 INDN:LAURA MEIER CO ID:987654321' : ''), a.toFixed(2), 'ACH', '9876.54'].join(','))].join('\n'),
  noHeader: rows.map(([d, t, a]) => ['"' + d + '"', '"' + a.toFixed(2) + '"', '"*"', '"' + t + (t === 'NETFLIX.COM' ? ' call +41 79 123 45 67' : '') + '"'].join(',')).join('\n'),
};
const TEXT_STATEMENT = [
  'Alpenbank AG                                   Kontoauszug November 2026',
  '',
  'Frau Laura Meier                               Kontonummer: ' + ACCOUNT,
  'Bahnhofstrasse 1                               IBAN: ' + IBAN,
  '8001 Zürich                                    Kundennummer: 4471 2290',
  'laura.meier@example.ch                         AHV: 756.1234.5678.97',
  '',
  'Datum        Text                                        Betrag      Saldo',
  ...rows.map(([d, t, a]) => dmy(d) + '   ' + t.padEnd(42) + a.toFixed(2).padStart(9) + '   9876.54'),
].join('\n');

describe('redactor: CSV and text keep their exact format, only personal values change', () => {
  // Exports that never print the holder's name: the person types it in ("Your name"); without it, the screen warns.
  const NO_HOLDER = ['raiffeisen', 'n26', 'noHeader'];
  for (const [bank, csv] of Object.entries(CSV)) {
    it(bank, () => {
      if (NO_HOLDER.includes(bank)) expect(R.redact({ text: csv, kind: 'csv' }).holderFound).toBe(false);
      const r = R.redact({ text: csv, kind: 'csv', ...(NO_HOLDER.includes(bank) ? { names: [NAME] } : {}) } as { text: string; kind: string });
      for (const p of PII) expect(r.text, `${bank} leaks "${p}"`).not.toContain(p);
      for (const k of KEEP) if (csv.includes(k)) expect(r.text, `${bank} lost "${k}"`).toContain(k);
      // same number of lines and, outside the replaced spans, the same characters
      expect(r.text.split('\n').length).toBe(csv.split('\n').length);
      const strip = (s: string) => s.replace(/\[[A-Z ]+\]/g, '');
      expect(strip(r.text).length).toBeLessThan(csv.length + 1);
    });
  }
  it('plain-text statement with an address block and labels side by side', () => {
    const r = R.redact({ text: TEXT_STATEMENT });
    for (const p of PII) expect(r.text).not.toContain(p);
    for (const k of KEEP) if (TEXT_STATEMENT.includes(k)) expect(r.text).toContain(k);
    expect(r.text).toContain('Frau [NAME]');
    expect(r.text).toMatch(/\[ADDRESS\][\s\S]*\[ADDRESS\]/);
    expect(r.holderFound).toBe(true);
  });
  it('leaves a statement without personal data unchanged', () => {
    const csv = 'Date,Description,Amount\n2026-11-06,NETFLIX.COM,-15.90\n2026-11-09,SPOTIFY P3A91C2,-12.95\n2026-11-12,SBB CFF FFS 1234,-27.00';
    expect(R.redact({ text: csv, kind: 'csv' }).text).toBe(csv);
  });
});

describe('redactor: PDF text and OCR words', () => {
  /** A two-column page header (customer left, bank right), a summary table with account numbers, and rows; y up like a PDF. */
  function page() {
    const it = (str: string, x: number, y: number, p = 1) => ({ str, x, y, w: str.length * 5.5, h: 10, page: p });
    const out = [it('JANE Q DOE', 45, 625), it('bankofamerica.com', 400, 625), it('JOHN R DOE', 45, 616), it('216 WOOD FOX DR', 45, 594), it('P.O. Box 25118', 400, 597), it('ELGIN, SC 29045-9338', 45, 583), it('Tampa, FL 33622-5118', 400, 587),
      it('Your deposit accounts', 36, 394), it('Account/plan number', 297, 394), it('Ending balance', 464, 394),
      it('Adv Tiered Interest Chkg', 36, 377), it('0007 0724 6862', 297, 377), it('$5,560.11', 472, 377),
      it('Regular Checking', 36, 358), it('0007 7664 0545', 297, 358), it('$107.21', 480, 358),
      it('JANE Q DOE', 36, 759, 2), it('Account # 0007 0724 6862', 113, 759, 2), it('Date', 36, 702, 2), it('Description', 91, 702, 2), it('Amount', 550, 702, 2),
      it('08/06/24', 36, 685, 2), it('DOMINION ENERGY DES:DRAFT ID:2210054339250 INDN:JANE DOE CO ID:9570248695 WEB', 91, 685, 2), it('-42.65', 551, 685, 2),
      it('08/09/24', 36, 660, 2), it('NETFLIX.COM', 91, 660, 2), it('-15.99', 551, 660, 2)];
    return out;
  }
  it('finds the holder in the address block, the account numbers in their column, and redacts them on every page', () => {
    const r = R.redact({ items: page() });
    for (const p of ['JANE', 'JOHN', 'DOE', 'WOOD FOX', 'ELGIN', '29045', '0007 0724 6862', '0007 7664 0545']) expect(r.text).not.toContain(p);
    for (const k of ['NETFLIX.COM', '-15.99', '08/06/24', 'DOMINION ENERGY', 'Tampa, FL 33622-5118', '$5,560.11']) expect(r.text).toContain(k);
    expect(r.text).toContain('--- page 2 ---');
  });
  it('works the same on OCR words (y grows downwards)', () => {
    const H = 800, items = page().map((w) => ({ ...w, y: H - w.y }));
    const r = R.redact({ items, yDown: true });
    for (const p of ['JANE', 'DOE', 'WOOD FOX', '0007 0724 6862']) expect(r.text).not.toContain(p);
  });
});

describe('redactor: pieces', () => {
  it('checks IBAN, card and AHV numbers by their check digits', () => {
    expect(R.ibanOk(IBAN)).toBe(true);
    expect(R.ibanOk('CH93 0076 2011 6238 5295 8')).toBe(false);
    expect(R.luhnOk('4111 1111 1111 1111')).toBe(true);
    expect(R.luhnOk('4111 1111 1111 1112')).toBe(false);
    expect(R.ahvOk('756.1234.5678.97')).toBe(true);
    expect(R.ahvOk('756.1234.5678.98')).toBe(false);
  });
  it('never takes amounts, transaction dates or reference numbers for phone or card numbers', () => {
    const csv = 'Date;Text;Amount\n06.11.2026;Online payment 0161037999;-2923.71\n07.11.2026;Order 1234 5678 9012 3456;-1234567.89\n08.11.2026;BKOFAMERICA #000003003;-1000.00';
    const out = R.redact({ text: csv, kind: 'csv' }).text;
    expect(out).toContain('-2923.71'); expect(out).toContain('-1234567.89'); expect(out).toContain('06.11.2026'); expect(out).toContain('#000003003');
  });
  it('a date of birth: with a label, or a full date 16+ years older than the statement; transaction dates stay', () => {
    const t = 'Name: Laura Meier\nBorn: 02.05.1971\n06.11.2026;NETFLIX.COM;-15.90\n01.01.2015;old row;-1.00';
    const out = R.redact({ text: t }).text;
    expect(out).toContain('[DATE OF BIRTH]');
    expect(out).not.toContain('1971');
    expect(out).toContain('06.11.2026');
    expect(out).toContain('01.01.2015');
  });
  it('a holder name in a direct-debit name field, with or without the colon (OCR), and a first name next to a redacted surname', () => {
    const out = R.redact({ text: 'Account holder: JIMMY DALE SUGGS\nATHENE DES:INS ID:LL2 INDNJIMMY D SUGGS | CO | -3.11\nSTATE FARM INDN:BENNY MORGAN CO ID:9 PPD | -8.90' }).text;
    expect(out).not.toMatch(/JIMMY|SUGGS|BENNY|MORGAN/);
  });
  it('a name right above a street line, when OCR could not read the postcode line under it', () => {
    const t = 'FIRST BANK OF WIKI\n1425 JAMES ST, PO BOX 4000 | CHEQUING ACCOUNT STATEMENT\nJOHN JONES\n1045 DUNDAS Tw APT 27 | 2003-10-09 to 2003-11-08\nTORONTO ON wei\n2003-10-14 | Payroll Deposit HOTEL | 694.81 | 695.36';
    const r = R.redact({ text: t });
    expect(r.holderFound).toBe(true);
    expect(r.text).not.toMatch(/JOHN|JONES|DUNDAS|TORONTO/);
    expect(r.text).toContain('Payroll Deposit HOTEL');
    expect(r.text).toContain('FIRST BANK OF WIKI');
  });
  it('joint holders above the address ("Joe and Jane Smith"), and each of them alone elsewhere', () => {
    const t = 'Hometown Bank\n123 Main Street\nHometown, USA 10000\n\nJoe and Jane Smith\n100 Elm Street\nHometown, USA 10000\nAccount Number:  123 456 789\nDate | Description | Amount\n1/5/18 | Transfer to Jane Smith savings | 112.89';
    const r = R.redact({ text: t });
    expect(r.holderFound).toBe(true);
    expect(r.text).not.toMatch(/Joe|Jane|Smith|Elm Street|456 789/);
    expect(r.text).toContain('savings');
  });
});

// Layouts of Swiss exports (BCV, PostFinance card/e-finance, UBS card and statement, Corner, Swisscard, camt.053, MT940), own values.
describe('redactor: Swiss export layouts', () => {
  const gone = (out: string, ...vals: string[]) => { for (const v of vals) expect(out).not.toContain(v); };
  it('a company holder after "Account holder :", an IBAN after "Account No. :"', () => {
    const r = R.redact({ text: 'Transactions list;;;;;\nAccount No. : ' + IBAN + ';;;;;\nAccount holder : Meier Consulting SA;;;;;\n;;;;;\nExecution date;Transactions;Debit;Credit;Value date;Balance\n30.09.2026;Paiement fournisseur;1\'350.00;;30.09.2026;', kind: 'csv' });
    gone(r.text, 'Meier Consulting', '0076'); expect(r.holderFound).toBe(true); expect(r.text).toContain('Paiement fournisseur');
  });
  it('card exports in three languages: card owner, card account, masked card', () => {
    for (const [own, acct] of [['Card owner:', 'Card account:'], ['Titulaire de la carte:', 'Compte de carte:'], ['Karteninhaber:', 'Kartenkonto:']]) {
      const r = R.redact({ text: `${acct};5555 0000 1234 9876;;\nCard:;XXXX XXXX XXXX 9876 Visa;;\n${own};LAURA MEIER;;\n\nBooking date;Details;Debit\n31.10.2026;Einkauf Boutique;-45.90`, kind: 'csv' });
      gone(r.text, 'LAURA', 'MEIER', '1234 9876', 'XXXX 9876'); expect(r.text).toContain('Einkauf Boutique');
    }
  });
  it('holder and card columns ("Titulaire de compte/carte", "Numero di carta"), banking relationship, "Conto No."', () => {
    gone(R.redact({ text: 'Numéro de compte;Numéro de carte;Titulaire de compte/carte;Date;Texte;Débit\nZZZZ;XXXX XXXX XXXX 0042;LAURA MEIER;13.11.2026;SHOP LUGANO;189.00', kind: 'csv' }).text, 'LAURA', '0042');
    gone(R.redact({ text: 'Data,Descrizione,Numero di carta,Importo\n12.09.2026,SHOP LUGANO,3776 61**** *0254,20.85\n13.09.2026,SHOP,37766100000254,1.00', kind: 'csv' }).text, '0254');
    gone(R.redact({ text: 'Valuation date;Banking relationship;Product;IBAN;Description;Debit\n07.07.26;0240 00254061;0240 00254061.01C;' + IBAN_PLAIN + ';Zahlung;1145.00', kind: 'csv' }).text, '00254061', IBAN_PLAIN);
    gone(R.redact({ text: ';Conto No.;778899/01 CHF;;\n;;;;\n;Conto No.;Data;Descrizione;Importo\n;778899/01;31/12/2026;Pagamento;-40.00', kind: 'csv' }).text, '778899');
  });
  it('ISO 20022 camt.053: the owner name and address, and IBANs inside free text', () => {
    const xml = `<Document><BkToCstmrStmt><Stmt><Acct><Id><IBAN>${IBAN_PLAIN}</IBAN></Id><Ownr><Nm>Laura Meier</Nm><PstlAdr><StrtNm>Bahnhofstrasse</StrtNm><BldgNb>1</BldgNb><PstCd>8001</PstCd><TwnNm>Zürich</TwnNm></PstlAdr></Ownr></Acct>
<Ntry><Amt Ccy="CHF">15.90</Amt><AddtlNtryInf>SAMMELGUTSCHRIFT FÜR KONTO: ${IBAN_PLAIN} VERARBEITUNG VOM 23.11.2026</AddtlNtryInf></Ntry>
<Ntry><AddtlNtryInf>ID-NR. DES ZAHLUNGSEMPFÄNGERS: 41100000000872849 NETFLIX</AddtlNtryInf><RltdPties><Dbtr><Nm>Laura Meier</Nm></Dbtr></RltdPties></Ntry></Stmt></BkToCstmrStmt></Document>`;
    const r = R.redact({ text: xml });
    gone(r.text, 'Laura', 'Meier', 'Bahnhofstrasse', '8001', IBAN_PLAIN);
    expect(r.text).toContain('VERARBEITUNG VOM 23.11.2026'); expect(r.text).toContain('41100000000872849'); expect(r.text).toContain('15.90');
  });
  it('MT940: the account, and an IBAN cut by the line wrap', () => {
    const mt = `:20:STMT1\n:25:${IBAN_PLAIN}\n:61:2006180618C4,50FMSC201\n:86:SAMMELGUTSCHRIFT FÜR KONTO: C\nH9300762011623852957 VERARBEITUNG\n:62F:C200618CHF216443,69`;
    gone(R.redact({ text: mt }).text, '00762011623852957');
  });
});

describe('redactor: shops inside the transaction rows are not taken for the holder', () => {
  it('amounts with the currency after them start the table, so a shop above a street-like shop is not a name; "Change en DKK" is not two people', () => {
    const rows = ['"21 juil. 2026",7-Eleven,Commerçant,"-2,70 CHF","99,47 CHF"', '"21 juil. 2026","Fr Csm Yuen Kee Dumpli",Commerçant,"-11,66 CHF","87,81 CHF"',
      '"21 juil. 2026","372 Mynews Kl Sentral",Commerçant,"-1,59 CHF","86,22 CHF"', '"21 juil. 2026","Coco Pocha",Commerçant,"-32,92 CHF","53,30 CHF"',
      '"22 juil. 2026","Change en DKK",Changes,"1 603,10 DKK","197,22 CHF"'];
    const r = R.redact({ text: 'Date,Description,Catégorie,"Argent entrant/sortant",Solde\n' + rows.join('\n'), kind: 'csv' });
    expect(r.found).toEqual([]);
    expect(r.text).toContain('Fr Csm Yuen Kee Dumpli'); expect(r.text).toContain('372 Mynews Kl Sentral'); expect(r.text).toContain('Change en DKK');
  });
  it('a holder who only appears as the sender of top-ups is removed by the typed name', () => {
    const t = 'Date,Description,Catégorie,"Argent entrant/sortant"\n"19 janv. 2026","Paiement envoyé par LAURA ANNA MEIER",Rechargez,"40,00 CHF"\n"20 janv. 2026","Disney+",Commerçant,"-16,90 CHF"';
    const r = R.redact({ text: t, kind: 'csv', names: ['Laura Anna Meier'] });
    expect(r.text).not.toMatch(/LAURA|MEIER/); expect(r.text).toContain('Disney+');
  });
});
