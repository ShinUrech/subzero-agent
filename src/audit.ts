/**
 * Statement audit = the subscription-audit skill behind an API.
 * A headless Claude (read-only: Read + Skill tools, no Bash, no browser) runs the skill's steps 1-2 on the uploaded CSV
 * and returns the recurring charges as JSON. Nothing here cancels anything.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { usageCost } from './pricing.js';
import type { Service } from './types.js';

export interface FoundSub {
  id: string; name: string; amount: number; cycle: 'month' | 'year'; lastCharge: string | null;
  cancelUrl: string | null; note: string | null;
  /** Set when Subzero has a guarded cancellation flow for this service. */
  service: Service | null;
}
export interface AuditResult { currency: string; subs: FoundSub[]; stats: { seconds: number; costUsd: number | null } }
export interface AuditConfig { bin: string; model: string; timeoutMs?: number }
/** Takes the path of the CSV, returns Claude's raw stdout (the CLI's JSON envelope). Injectable for tests. */
export type AuditRunner = (csvPath: string) => Promise<string>;

export const MAX_CSV_BYTES = 1_000_000;

const PROMPT = (csvPath: string) => `Use the subscription-audit skill, but ONLY its steps 1 and 2 (read the statement, find the recurring charges). Do not ask questions, do not build the HTML report, do not open a browser.
The bank statement is the CSV file at: ${csvPath}
For every recurring charge look up the service in the skill's references/common-services.md.
Reply with ONLY one JSON object, no other text, in this shape:
{"currency":"CHF","subscriptions":[{"name":"Spotify","amount":12.95,"cycle":"month","lastCharge":"2026-10-09","cancelUrl":"https://...or null","note":"one short sentence from the skill's guide, or null"}]}
"amount" is the price of ONE charge; "cycle" is "month" or "year".`;

export const claudeRunner = (cfg: AuditConfig): AuditRunner => (csvPath) => new Promise((resolve, reject) => {
  execFile(cfg.bin, [
    '-p', PROMPT(csvPath), '--model', cfg.model, '--tools', 'Read,Skill', '--allowedTools', 'Read', 'Skill',
    '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json',
  ], { timeout: cfg.timeoutMs ?? 180_000, maxBuffer: 8_000_000 }, (err, stdout) => (err && !stdout ? reject(err) : resolve(stdout)))
    .stdin?.end();
});

const SERVICE_NAMES: [RegExp, Service][] = [[/disney/i, 'disney'], [/spotify/i, 'spotify'], [/netflix/i, 'netflix'], [/github/i, 'github']];
const safeUrl = (u: unknown) => (typeof u === 'string' && /^https:\/\/[^\s]+$/.test(u) ? u : null);
const text = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

/** Claude's reply -> clean list. Tolerates a ```json fence; drops anything malformed rather than trusting it. */
export function parseAudit(stdout: string, seconds = 0): AuditResult {
  const env = JSON.parse(stdout) as { result?: string; is_error?: boolean; total_cost_usd?: number };
  if (env.is_error || typeof env.result !== 'string') throw new Error('The statement reader failed.');
  const m = env.result.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('The statement reader gave no list.');
  const j = JSON.parse(m[0]) as { currency?: unknown; subscriptions?: unknown };
  if (!Array.isArray(j.subscriptions)) throw new Error('The statement reader gave no list.');
  const subs: FoundSub[] = [];
  for (const raw of j.subscriptions as Record<string, unknown>[]) {
    const name = text(raw.name, 60), amount = Number(raw.amount);
    if (!name || !Number.isFinite(amount) || amount <= 0) continue;
    subs.push({
      id: `s${subs.length}`, name, amount: Math.round(amount * 100) / 100, cycle: raw.cycle === 'year' ? 'year' : 'month',
      lastCharge: text(raw.lastCharge, 10), cancelUrl: safeUrl(raw.cancelUrl), note: text(raw.note, 160),
      service: SERVICE_NAMES.find(([re]) => re.test(name))?.[1] ?? null,
    });
  }
  return { currency: text(j.currency, 3) ?? 'CHF', subs, stats: { seconds, costUsd: typeof env.total_cost_usd === 'number' ? env.total_cost_usd : null } };
}

/**
 * Splits CSV/TSV text into records. Quotes are parsed BEFORE lines are split, so a quoted cell may hold line breaks, separators and
 * "" quotes (banks wrap long descriptions over several lines). A quote only opens at the start of a cell, so a stray quote in the
 * middle of a header line cannot swallow the file.
 */
function parseRecords(text: string, sep: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [], cur = '', quoted = false, hadQuote = false;
  const endField = () => { row.push(cur); cur = ''; hadQuote = false; };
  const endRow = () => { endField(); out.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else quoted = false; } else cur += c;
    } else if (c === '"' && !hadQuote && cur.trim() === '') { quoted = true; hadQuote = true; cur = ''; }
    else if (c === sep) endField();
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; endRow(); }
    else cur += c;
  }
  if (cur !== '' || row.length) endRow();
  return out;
}
const quote = (v: string) => (/[",;\t\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

// ---- column semantics ------------------------------------------------------------------------------------------------------
/** Date columns. "Buchungstext"/"Booking text" are descriptions, not dates; "Valuta" is a date only when its values say so. */
const DATE_NAME = /date|datum|\bdata\b|fecha|buchungstag|^buchung$|\bbooked\b|\bbooking\b(?!\s*(?:text|type|ref))|valuta|wertstellung|started|completed/i;
const DEBIT_RE = /debit|soll|belastung|d[ée]bit|addebit|ausgang|lastschrift|abbuchung|ausgaben|uscite|paid out|money out|withdraw/i;
const CREDIT_RE = /credit|haben|gutschrift|cr[ée]dit|accredit|eingang|entrate|paid in|money in|deposit/i;
/** "Argent entrant/sortant" (Revolut FR), "Betrag", "Importo", "Montant", "Amount", "Valeur"... never balances (Solde, Saldo, Balance). */
const AMOUNT_RE = /amount|betrag|montant|importo|importe|valeur|value|summe|argent|entrant|sortant/i;
const BALANCE_RE = /solde|saldo|balance|kontostand/i;
/** Columns that look like money by name but are not (card and account numbers, references, currency codes, rates). */
const NOT_MONEY = /card|karte|carte|iban|konto|account|number|nummer|\bnr\b|\bid\b|referenz|reference|currency|w[äa]hrung|devise|\bcurr\b|rate|kurs/i;
/** Bank-side wording of transfers, standing orders and incoming money, plus rent, alimony and debt collection: people's names and addresses live here, subscriptions do not. */
const NOT_A_SUBSCRIPTION = /dauerauftrag|standing order|ordre permanent|virement|\bvir\b|[uü]berweisung|bank transfer|\btransfer\b|sent money|payment to|zahlung an|gutschrift|salary|lohn\b|salaire|gehalt|e-?banking|twint (an|von|to|from)|paiement envoy|change en|retrait d.esp|bargeldbezug|geldautomat|cash withdrawal|atm withdrawal|\batm\b|recharge|vers le compte|top.?up|\bmiete\b|mietzins|\bloyer\b|\brent\b|alimente|betreibung|steueramt|zahlungsauftrag|poursuite/i;
/** Columns that say what KIND of booking a row is ("TRANSFER", "Dauerauftrag"): read to drop rows, never sent. */
const TYPE_NAME = /^(?:type|typ|art|buchungsart|umsatzart|activity type|transaction type|transaktionsart)$/i;

// ---- bank presets -------------------------------------------------------------------------------------------------------------
/**
 * Known Swiss export layouts, by their real column titles: when a header row has all of a preset's `sig` titles, its columns are taken from the preset
 * instead of being guessed (the guess still decides anything the preset leaves out or that the file lacks). `{CCY}` stands for a currency code.
 * `spending`: which sign is money out in the one amount column, where the layout is known to say it by sign (no question then).
 * Sources: the bank exports documented by pfeffersack.ch/banken (UBS, Credit Suisse) and the profiles and fixtures of kokonut-ch/SwissBankCsvParser
 * (UBS, PostFinance e-finance in four languages, ZKB, Raiffeisen, Neon, Yuh); Revolut and Neon also tarioch/beancounttools. The same table is in
 * public/anonymizer.js (BANK_PRESETS) for the on-device reader; tests/bank-presets.test.ts keeps the two equal.
 */
export interface BankPreset {
  bank: string; sig: string[]; date?: string[]; text?: string[]; debit?: string; credit?: string; amount?: string; type?: string; spending?: 'negative';
}
export const BANK_PRESETS: BankPreset[] = [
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
const titleKey = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
/** Index of the column with this title in `names` ({CCY}: any three-letter currency code), or -1. */
function titleAt(names: string[], title: string | undefined): number {
  if (!title) return -1;
  const want = titleKey(title), cur = want.indexOf('{ccy}');
  return names.findIndex((n) => { const k = titleKey(n); return cur < 0 ? k === want : k.length === want.length - 2 && k.startsWith(want.slice(0, cur)) && k.endsWith(want.slice(cur + 5)) && /^[a-z]{3}$/.test(k.slice(cur, cur + 3)); });
}
/** The preset whose titles are all in this header row, if any. */
export function presetFor(names: string[]): BankPreset | null {
  return BANK_PRESETS.find((p) => p.sig.every((t) => titleAt(names, t) >= 0)) ?? null;
}

type Kind = 'date' | 'balance' | 'debit' | 'credit' | 'signed' | 'amount' | 'text' | 'other';
/** 0 = the description proper, 1 = a booking-text column, 2 = a payee column (mostly people's names), -1 = not a text column. */
const textTier = (n: string) =>
  /verwendung|zweck|beschreib|descri|libell|avisierung|merchant|causale|motivo|concepto|dettagli|activity name|^details?$|^texte?$/i.test(n) ? 0
    : /text|d[ée]tails?/i.test(n) ? 1 : /empf|payee/i.test(n) ? 2 : -1;
/** A booking date beats a plain date, which beats a value/settlement date. */
const dateRank = (n: string) => (/valuta|wert|valeur|value|completed|abschluss|settle|posted/i.test(n) ? 2 : /buchung|booking|booked|started|op[ée]ration|transaction/i.test(n) ? 0 : 1);

function kindOf(name: string): Kind {
  const n = name.trim();
  if (!n) return 'other';
  if (BALANCE_RE.test(n)) return 'balance';
  if (DATE_NAME.test(n) && !/text|zweck|descr|beschreib|libell/i.test(n)) return 'date';
  if (!NOT_MONEY.test(n)) {
    const d = DEBIT_RE.test(n), c = CREDIT_RE.test(n);
    if (d && c) return 'signed';   // "Credit/Debit Amount" (one signed column) or a Debit/Credit marker column: the values tell which
    if (d) return 'debit';
    if (c) return 'credit';
    if (AMOUNT_RE.test(n)) return 'amount';
  }
  return textTier(n) >= 0 ? 'text' : 'other';
}

const DATE_VALUE = [
  /\b\d{4}[-./]\d{1,2}[-./]\d{1,2}\b/, /\b\d{1,2}[-./]\d{1,2}[-./](?:\d{4}|\d{2})\b/,
  /\b\d{1,2}\.?\s+\p{L}{3,9}\.?,?\s+\d{2,4}\b/u, /\b\p{L}{3,9}\.?\s+\d{1,2},?\s+\d{4}\b/u, /^\d{8}$/,
];
const isDate = (s: string) => s.length > 0 && s.length <= 32 && DATE_VALUE.some((re) => re.test(s));
/** Something that is only a number: "-1'234.50", "1.200,00 H", "CHF -18.90", "(18.90)", "18.90-", "-16,90 CHF". */
const AMOUNT_CELL = /^[+\-‐-―−(]?\s*(?:[A-Za-z]{1,3}\.?\s*)?[+\-‐-―−]?\s*\d[\d.,'’   ]*\s*[)+\-‐-―−]?\s*(?:[A-Za-z€$£]{1,5})?$/;
const isNum = (s: string) => s.length <= 40 && AMOUNT_CELL.test(s);

/** Soll/Haben, Debit/Credit written next to the number: "1.200,00 H", "S 59,00", "59.00 CR". */
function marker(t: string): 'debit' | 'credit' | null {
  const m = /(?:^|[\d\s.,)])([A-Za-z]{1,6})\s*$/.exec(t) ?? /^\s*([A-Za-z]{1,5})\s*[-+(]?\s*\d/.exec(t);
  const w = m?.[1]?.toUpperCase();
  return !w ? null : /^(?:S|SOLL|D|DR|DB|DEBIT)$/.test(w) ? 'debit' : /^(?:H|HABEN|C|CR|CREDIT)$/.test(w) ? 'credit' : null;
}

/**
 * "1'234.50", "1.234,50", "1,234", "CHF -18.90", "(18.90)", "18.90-", "1.200,00 H" -> number (NaN when it is not one).
 * A single separator followed by exactly three digits is a thousands separator ("1,234" and "1.234" are both 1234: money has
 * two decimals), unless the integer part is 0. S/D/Soll/Debit marks money out (negative), H/C/Haben/Credit money in. Every dash
 * variant counts as a minus sign (U+2010..2015, U+2212).
 */
export function parseAmount(raw: string): number {
  let t = raw.trim().replace(/[‐-―−]/g, '-');
  const mark = marker(t);
  const neg = mark === 'debit' || (mark !== 'credit' && (/^\(.*\)$/.test(t) || t.includes('-')));
  t = t.replace(/[^0-9.,]/g, '');
  const lastDot = t.lastIndexOf('.'), lastCom = t.lastIndexOf(',');
  if (lastDot >= 0 && lastCom >= 0) t = lastCom > lastDot ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else if (lastDot >= 0 || lastCom >= 0) {
    const parts = t.split(lastDot >= 0 ? '.' : ','), tail = parts[parts.length - 1]!;
    t = parts.length > 2 || (tail.length === 3 && parts[0] !== '0' && parts[0] !== '') ? parts.join('') : parts.join('.');
  }
  const n = Number(t);
  return Number.isFinite(n) && t !== '' ? (neg ? -n : n) : NaN;
}

/** Removes IBANs, card digits, e-mail addresses (also written "[at]", "(at)", "[dot]"), phone, policy and reference numbers from a description. */
export function scrubDescription(d: string): string {
  const AT = String.raw`(?:@|\s*[\[({]\s*(?:at|ät|@)\s*[\])}]\s*)`, DOT = String.raw`(?:\.|\s*[\[({]\s*dot\s*[\])}]\s*)`;
  const email = new RegExp(String.raw`[\w.+-]+${AT}[\w-]+(?:${DOT}[\w-]+)+`, 'gi');
  const iban = (m: string) => (m.replace(/[^A-Za-z0-9]/g, '').length >= 15 ? ' ' : m);   // an IBAN has 15..34 characters
  return d
    .replace(email, ' ')
    .replace(/\b[A-Z]{2}\d{2}(?:[\s.-]?[A-Z]{4})?(?:[\s.-]?(?=[A-Z0-9]*\d)[A-Z0-9]{1,4}){3,}\b/g, iban)   // CH44 3199.. / CH44-3199-.. / CH4431999123..
    .replace(/\b[a-z]{2}\d{2}(?:[\s.-]?\d{1,4}){3,}\b/gi, iban)
    .replace(/\b(?:EREF|KREF|MREF|CRED|BIC)[+:]\s*\S+/g, ' ')                                                  // SEPA reference tags
    .replace(/\b(?:karten?(?:nummer|nr\.?)?|card|carte)\b\.?\s*(?:nr\.?|no\.?|n°|nummer|number)?\s*\d{4}(?:[\s-]?\d{2,4}){0,3},?/gi, ' ')   // "Karte 3456", "Karte Nr. 54127534"
    .replace(/[x*•]{2,}\s?\d{2,4}/gi, ' ')
    .replace(/\+?\d[\d ()/.-]{6,}\d/g, ' ')
    .replace(/\d{5,}/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
const merchantKey = (d: string) => d.toLowerCase().replace(/[0-9]+/g, ' ').replace(/[^\p{L}+ ]/gu, ' ').replace(/\s+/g, ' ').trim();

/** Thrown when a file does not say which amounts are money out. The caller shows a question and may retry with `spending`. */
export class DirectionAmbiguousError extends Error {
  readonly code = 'ambiguous-direction';
  file?: number;
  constructor(message: string, file?: number) { super(message); this.name = 'DirectionAmbiguousError'; if (file !== undefined) this.file = file; }
}
export interface MinimizeOptions {
  /** The user's answer when the sign is ambiguous: which sign marks spending in the single amount column. Ignored when the file is explicit. */
  spending?: 'negative' | 'positive';
}

/**
 * Data minimisation. Only three things leave this server: the date, a scrubbed description and the amount.
 *  1. columns: everything but date, description and amount is dropped (account numbers, balances, names, references). Columns are
 *     chosen by their header AND by their values (a "Valuta" column is a date only if it holds dates; "Betrag Detail" is not the
 *     amount if it is empty; a balance column is never the amount);
 *  2. rows: only spending that repeats (same merchant at least twice) is kept; one-off payments, transfers, standing orders and
 *     incoming money (salary, refunds from people) are dropped, which also removes most personal names. Money in vs money out comes
 *     from the file's own semantics (separate debit/credit columns, an S/H or D/C marker, explicit signs). It FAILS CLOSED: if the
 *     file does not say (fewer than half of the rows negative and no marker; a 30 percent rule would still read a credit-card file with a few refunds the wrong way round) nothing is sent and the caller gets a DirectionAmbiguousError;
 *  3. text: IBANs, card digits, e-mails, phone and reference numbers are cut out of the descriptions that remain.
 * The header row is searched for in the whole file (banks put account summaries first and one table per currency); the first table
 * with transactions is used. Fails closed: if no such table is found, nothing is sent. Heuristic, not a guarantee: a monthly
 * payment to a named person (rent) would still leave in its description.
 */
/** One statement reduced to its spending rows: [date, scrubbed description, amount as written], plus how the file names and separates them. */
interface Spending { sep: string; header: [string, string, string]; rows: [string, string, string][] }
interface Plan { iDate: number; iText: number[]; iFilter: number[]; outCol: number; spend: (f: string[]) => boolean }

const NO_TABLE = 'Could not find a table with date, description and amount columns. Rename those headers (or delete the other columns) and try again. Nothing was passed to the AI model.';
const NO_DESCRIPTION = 'Could not tell which column holds the description of each payment (looked for headers like Description, Text, Verwendungszweck, Libellé). Rename that header and try again. Nothing was passed to the AI model.';
const AMBIGUOUS = 'We could not tell money in from money out in this file: it has no debit/credit columns or S/H marker, and fewer than half of the amounts are negative, so we cannot tell which sign is spending. Nothing was passed to the AI model.';
const DEBIT_MARKS = new Set(['S', 'D', 'DR', 'DB', 'SOLL', 'DEBIT', 'DBIT']), CREDIT_MARKS = new Set(['H', 'C', 'CR', 'HABEN', 'CREDIT', 'CRDT', 'GUTSCHRIFT']);
const MARKER_NAME = /s\/h|soll|haben|d\/c|c\/d|cr\/dr|dr\/cr|debit|credit|indicator|kennz|vorzeichen|\bsign\b|^dc$|^sh$/i;

/** Decides, from the header AND the values, which columns are date, description and amount, and which rows are money out. */
function plan(names: string[], all: string[][], opts: MinimizeOptions, preset: BankPreset | null = null): Plan | 'description' | null {
  const kinds = names.map(kindOf);
  const at = (t: string | undefined) => titleAt(names, t);
  const cell = (f: string[], i: number) => (f[i] ?? '').trim();
  const idx = (...ks: Kind[]) => kinds.flatMap((k, i) => (ks.includes(k) ? [i] : []));
  const shareOf = (rows: string[][], i: number, ok: (s: string) => boolean) => rows.reduce((a, f) => a + (ok(cell(f, i)) ? 1 : 0), 0) / (rows.length || 1);

  const iDate = (preset?.date ?? []).map(at).find((i) => i >= 0 && shareOf(all, i, isDate) >= 0.6)
    ?? idx('date').filter((i) => shareOf(all, i, isDate) >= 0.6).sort((a, b) => dateRank(names[a]!) - dateRank(names[b]!) || a - b)[0];
  if (iDate === undefined) return null;
  const body = all.filter((f) => isDate(cell(f, iDate)));   // footers, disclaimers and totals have no date

  // amount: a debit and/or credit pair, or one signed column, whichever is actually filled
  const best = (...ks: Kind[]) => idx(...ks).map((i) => [i, shareOf(body, i, isNum)] as const).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? -1;
  const pDebit = at(preset?.debit), pCredit = at(preset?.credit), pAmount = at(preset?.amount);
  const fromPreset = pDebit >= 0 || pCredit >= 0 || pAmount >= 0;
  const iDebit = fromPreset ? pDebit : best('debit'), iCredit = fromPreset ? pCredit : best('credit'), iSingle = fromPreset ? pAmount : best('amount', 'signed');
  if (iDebit < 0 && iCredit < 0 && iSingle < 0) return null;
  const dcFill = body.filter((f) => (iDebit >= 0 && isNum(cell(f, iDebit))) || (iCredit >= 0 && isNum(cell(f, iCredit)))).length;
  const singleFill = iSingle >= 0 ? body.filter((f) => isNum(cell(f, iSingle))).length : 0;
  const useDC = (iDebit >= 0 || iCredit >= 0) && dcFill >= singleFill;
  const nonZero = (s: string) => isNum(s) && parseAmount(s) !== 0;

  // description: the best-ranked column that holds text; numbered siblings (Beschreibung1..3) belong together
  // a preset names the description column(s) of its bank (UBS's plain "Description" column holds the account's name, the booking is in "Description 1..3")
  const pText = (preset?.text ?? []).map(at).filter((i) => i >= 0 && shareOf(body, i, (s) => /\p{L}/u.test(s)) >= 0.05);
  const texts = idx('text').filter((i) => shareOf(body, i, (s) => s.length >= 2 && /\p{L}/u.test(s)) >= 0.5).sort((a, b) => textTier(names[a]!) - textTier(names[b]!) || a - b);
  if (!pText.length && !texts.length) return 'description';
  const stem = /^(.*\D)\s*\d$/.exec(names[texts[0] ?? 0]!)?.[1]?.trim().toLowerCase();
  const iText = pText.length ? pText : stem ? idx('text').filter((i) => /^(.*\D)\s*\d$/.exec(names[i]!)?.[1]?.trim().toLowerCase() === stem && shareOf(body, i, (s) => /\p{L}/u.test(s)) >= 0.05) : [texts[0]!];
  const iFilter = [...new Set([...idx('text'), ...iText, ...names.flatMap((n, i) => (TYPE_NAME.test(n.trim()) || i === at(preset?.type) ? [i] : []))])];
  const base = { iDate, iText, iFilter };

  if (useDC) {
    const out = iDebit >= 0 ? iDebit : iCredit;
    return { ...base, outCol: out, spend: (f) => iDebit >= 0 && nonZero(cell(f, iDebit)) };
  }

  // one amount column: a separate marker column wins, then letters inside the numbers, then the signs
  const iMark = names.findIndex((n, i) => {
    if (i === iSingle || i === iDate || ['text', 'date', 'balance'].includes(kinds[i]!)) return false;
    const vals = body.map((f) => cell(f, i).toUpperCase()).filter(Boolean);
    if (vals.length < body.length * 0.5 || vals.length === 0) return false;
    const known = vals.filter((v) => DEBIT_MARKS.has(v) || CREDIT_MARKS.has(v)).length;
    return known >= vals.length * 0.9 && ((vals.some((v) => DEBIT_MARKS.has(v)) && vals.some((v) => CREDIT_MARKS.has(v))) || MARKER_NAME.test(n));
  });
  if (iMark >= 0) return { ...base, outCol: iSingle, spend: (f) => nonZero(cell(f, iSingle)) && DEBIT_MARKS.has(cell(f, iMark).toUpperCase()) };

  const vals = body.map((f) => cell(f, iSingle)).filter(isNum);
  const nums = vals.map(parseAmount).filter((n) => Number.isFinite(n) && n !== 0);
  const neg = nums.filter((n) => n < 0).length;
  const marked = vals.filter((v) => marker(v)).length;
  let spendNegative: boolean;
  if (marked > 0 && marked >= vals.length * 0.5) spendNegative = true;                     // "59,00 S" / "1.200,00 H"
  else if (neg > 0 && vals.some((v) => /^\s*\+/.test(v))) spendNegative = true;             // "+4200.00" next to "-18.90": both signs are explicit
  else if (preset?.spending) spendNegative = preset.spending === 'negative';                 // the bank's layout says it (BANK_PRESETS)
  else if (opts.spending) spendNegative = opts.spending === 'negative';                      // the user told us
  else if (nums.length === 0 || neg / nums.length >= 0.5) spendNegative = true;
  else throw new DirectionAmbiguousError(AMBIGUOUS);
  return { ...base, outCol: iSingle, spend: (f) => { const n = parseAmount(cell(f, iSingle)); return Number.isFinite(n) && n !== 0 && (n < 0) === spendNegative; } };
}

function spendingRows(csv: string, opts: MinimizeOptions = {}): Spending {
  const text = csv.replace(/^(?:﻿|ï»¿)/, '');
  let best: { sep: string; names: string[]; body: string[][]; p: Plan } | null = null;
  let ambiguous: DirectionAmbiguousError | null = null, noDescription = false;

  // Banks put summaries, account details and one table per currency in one file: use the first table that has transactions.
  // The separator is not guessed from a line: each candidate is tried on the whole text and the one that yields most rows wins.
  for (const sep of [';', '\t', ',']) {
    const recs = parseRecords(text, sep);
    for (let n = 0; n < recs.length; n++) {
      const names = recs[n]!.map((c) => c.replace(/\s+/g, ' ').trim());
      const ks = names.map(kindOf), preset = presetFor(names);
      if (!preset && (!ks.includes('date') || !ks.some((k) => k === 'amount' || k === 'signed' || k === 'debit' || k === 'credit'))) continue;
      const body: string[][] = [];
      for (let m = n + 1; m < recs.length; m++) {
        const f = recs[m]!, first = (f[0] ?? '').trim();
        if (f.every((c) => !c.trim())) { if (body.length) break; continue; }   // an empty row ends the table (PostFinance puts one right under the titles)
        if (/^-{3,}/.test(first) || /^total\b/i.test(first)) break;   // end of this table
        body.push(f);
      }
      if (!body.length) continue;
      let p: Plan | 'description' | null;
      try { p = plan(names, body, opts, preset); } catch (e) { if (e instanceof DirectionAmbiguousError) { ambiguous ??= e; break; } throw e; }
      if (p === 'description') { noDescription = true; continue; }
      if (p) { if (!best || body.length > best.body.length) best = { sep, names, body, p }; break; }
    }
  }
  if (!best) throw ambiguous ?? new Error(noDescription ? NO_DESCRIPTION : NO_TABLE);

  const { sep, names, body, p } = best;
  const cell = (f: string[], i: number) => (f[i] ?? '').trim();
  const rows: [string, string, string][] = [];
  for (const f of body) {
    const date = cell(f, p.iDate), amount = cell(f, p.outCol);
    if (!isDate(date) || !isNum(amount) || !p.spend(f)) continue;
    if (NOT_A_SUBSCRIPTION.test(p.iFilter.map((i) => cell(f, i)).join(' '))) continue;
    const description = scrubDescription(p.iText.map((i) => cell(f, i)).filter(Boolean).join(' ')).slice(0, 160);
    if (description) rows.push([date, description, amount]);
  }
  const head = (i: number) => (names[i] ?? '').slice(0, 60);
  return { sep, header: [head(p.iDate), head(p.iText[0]!), head(p.outCol)], rows };
}

/** Keeps only merchants that appear at least twice (a subscription repeats; a one-off payment does not). */
function recurring(rows: [string, string, string][]): [string, string, string][] {
  const seen = new Map<string, number>();
  for (const r of rows) { const k = merchantKey(r[1]); seen.set(k, (seen.get(k) ?? 0) + 1); }
  return rows.filter((r) => { const k = merchantKey(r[1]); return k !== '' && (seen.get(k) ?? 0) >= 2; });
}

export function minimizeCsv(csv: string, opts: MinimizeOptions = {}): string {
  const s = spendingRows(csv, opts);
  return [s.header.map(quote).join(s.sep), ...recurring(s.rows).map((r) => r.map(quote).join(s.sep))].join('\n');
}

export const MAX_STATEMENTS = 5;
/**
 * Several statements at once (other months, other accounts, other banks). Each file is stripped on its own, then the rows are merged
 * BEFORE the "repeats at least twice" test, so a charge that appears once in each of two files still counts as recurring.
 * A transaction present in two overlapping exports is counted once: per identical row we keep the largest count seen in any one file.
 * An unreadable file fails the whole request with its position ("File 2: ..."), so nothing is silently skipped.
 */
export function minimizeStatements(csvs: string[], opts: MinimizeOptions = {}): string {
  if (csvs.length === 1) return minimizeCsv(csvs[0]!, opts);
  const merged = new Map<string, { row: [string, string, string]; n: number }>();
  csvs.forEach((csv, i) => {
    let s: Spending;
    try { s = spendingRows(csv, opts); } catch (e) {
      const msg = `File ${i + 1}: ${e instanceof Error ? e.message : 'could not be read.'}`;
      throw e instanceof DirectionAmbiguousError ? new DirectionAmbiguousError(msg, i + 1) : new Error(msg);
    }
    const inFile = new Map<string, { row: [string, string, string]; n: number }>();
    for (const r of s.rows) {
      const amount = parseAmount(r[2]);
      const key = `${r[0].trim()}|${r[1]}|${Number.isFinite(amount) ? amount : r[2].trim()}`;
      const have = inFile.get(key);
      if (have) have.n++; else inFile.set(key, { row: r, n: 1 });
    }
    for (const [key, v] of inFile) { const have = merged.get(key); if (!have || v.n > have.n) merged.set(key, v); }
  });
  const all: [string, string, string][] = [];
  for (const { row, n } of merged.values()) for (let k = 0; k < n; k++) all.push(row);
  return ['Date,Description,Amount', ...recurring(all).map((r) => r.map(quote).join(','))].join('\n');
}

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['currency', 'subscriptions'],
  properties: {
    currency: { type: 'string' },
    subscriptions: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['name', 'amount', 'cycle', 'lastCharge', 'cancelUrl', 'note'],
      properties: {
        name: { type: 'string' }, amount: { type: 'number' }, cycle: { type: 'string', enum: ['month', 'year'] },
        lastCharge: { type: ['string', 'null'] }, cancelUrl: { type: ['string', 'null'] }, note: { type: ['string', 'null'] },
      },
    } },
  },
} as const;

export interface ApiAuditConfig { model?: string; skillDir?: string; maxTokens?: number }

/** The skill's own files stay the source of truth: SKILL.md (steps) + references/common-services.md (cancel pages, warnings). */
export async function loadSkill(dir = process.env.SKILL_DIR ?? join(homedir(), '.claude', 'skills', 'subscription-audit')) {
  const [steps, services] = await Promise.all([readFile(join(dir, 'SKILL.md'), 'utf8'), readFile(join(dir, 'references', 'common-services.md'), 'utf8')]);
  return `You are the analysis engine of a subscription audit. Follow the skill below, but ONLY its steps 1 and 2: read the statement and find the recurring charges. Do not ask questions, do not build a report, do not cancel anything. Use the cancel-pages guide for each service's cancelUrl and note (null when the guide has no entry). "amount" is the price of ONE charge, "cycle" is month or year, "lastCharge" is an ISO date.\n\n<skill>\n${steps}\n</skill>\n\n<common-services>\n${services}\n</common-services>`;
}

/**
 * Hosted backend: the same job through the Messages API with an API key (no Claude Code needed). The skill text goes in a cached
 * system prompt and the reply is schema-constrained JSON. Returns the same envelope shape parseAudit already understands.
 */
export const apiRunner = (cfg: ApiAuditConfig = {}, client?: Pick<Anthropic, 'messages'>): AuditRunner => {
  const model = cfg.model ?? 'claude-sonnet-5-5';
  let system: Promise<string> | undefined;
  return async (csvPath) => {
    const sdk = client ?? new (await import('@anthropic-ai/sdk')).default();
    system ??= loadSkill(cfg.skillDir);
    const csv = minimizeCsv(await readFile(csvPath, 'utf8'));
    const res = await sdk.messages.create({
      model, max_tokens: cfg.maxTokens ?? 16000, thinking: { type: 'adaptive' },
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA as unknown as Record<string, unknown> } },
      system: [{ type: 'text', text: await system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: `Here is the bank statement (CSV):\n\n${csv}` }],
    });
    if (res.stop_reason === 'refusal' || res.stop_reason === 'max_tokens') return JSON.stringify({ is_error: true, result: res.stop_reason });
    const cost = usageCost(model, res.usage);
    const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    return JSON.stringify({ result: text, total_cost_usd: cost });
  };
};

export async function auditStatement(csv: string, run: AuditRunner): Promise<AuditResult> {
  if (Buffer.byteLength(csv) > MAX_CSV_BYTES) throw new Error('That file is too large (1 MB max).');
  if (csv.trim().split('\n').length < 2) throw new Error('That does not look like a bank statement.');
  const dir = await mkdtemp(join(tmpdir(), 'subzero-audit-'));
  try {
    const path = join(dir, 'statement.csv');
    const minimal = minimizeCsv(csv);   // only date, description, amount leave this server
    if (minimal.split('\n').length < 2) throw new Error('No recurring charges found in that file.');
    await writeFile(path, minimal, { mode: 0o600 });
    const t0 = Date.now();
    const out = await run(path);
    return parseAudit(out, Math.round((Date.now() - t0) / 1000));
  } finally {
    await rm(dir, { recursive: true, force: true });   // the statement never stays on disk
  }
}
