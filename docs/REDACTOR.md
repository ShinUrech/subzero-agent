# Statement redactor (on the device)

`public/redactor.js` (rules), `public/redact-io.js` (reading files, OCR), test page `/redact-lab`, command line `npm run redact -- <file>`.
Used by:
- **The product (`/` and the demo `/preview`), Dec 2026**, on the opt-in path only: when the user ticks "Remove my personal details
  on my device first" (`#f-anon`). Name first (`#f-name`, not needed for the sample statement), then the statement (CSV/TXT, text PDF,
  scanned PDF or photo; the OCR files load only on this path, and only when a scan or photo needs them). The privacy screen (`SZPrivacy.redactedPanel` with
  `product: true`, both A/B variants) lists what was removed; the `review` variant also offers "Show exactly what will be sent".
  On continue the redacted statement goes to `POST /api/audit` as `{ statement }` with `x-anon-mode: clean`; the server
  (`src/hosted/redacted.ts`) runs the redactor over it once more and the AI model reads it whole. Unticked (the default), the file is
  sent as it is, as before. `/preview` has no model: its mock in `public/preview.js` reads the redacted text with simple rules.
- **The stand-alone pilot (`/pilot`, task 1)**, which is no longer used as a separate study (its questions now run inside the
  product, `docs/STUDY.md`). There the AI (when on) gets the redacted text through `/api/study` (action `detect`), which also
  redacts it once more.

**The person's name is always asked first** (decided Dec 2026). A name has no shape or check digit, so the rules find the holder only
from context (a label, the postal address under it); a statement that prints the name with neither would send it. The test page
therefore takes the name before the file (a file dropped first waits for it; joint accounts: both names, comma-separated, or
"Joe and Jane Smith"), and warns when the typed name does not occur in the text. The pilot and the product do the same: in the
product a real file is not read without the name ("Type your name first (it is removed on this device)."). The typed name is
kept in memory only, never sent, tracked or stored, and cleared once a read used it and on logout. The server's second pass runs
without it, so it catches patterns, labels and the address block, not a holder name printed with neither.

## What it does
Replaces the account holder's personal identifiers with tags and **keeps everything else exactly as it was**, so the AI reads the
whole statement (rows, columns, order). CSV and text files come out byte for byte the same except the tagged values; PDFs and scans
come out as text lines, cells separated by ` | `, pages marked.

| Tag | What | How it is found |
|---|---|---|
| `[NAME]` | holder name (and names in direct-debit name fields, `INDN:`) | label ("Kontoinhaber", "Account holder", "Titulaire" …), the names above the postal address in the header, or typed in by the person ("Your name") |
| `[ADDRESS]` | street and postcode/town of the holder | the address block in the statement header (postcode line, street above it) |
| `[IBAN]` | any IBAN | label, or the IBAN check digits (mod 97) anywhere |
| `[ACCOUNT NO]` | account numbers | label (same line, next cell, under a column header such as "Account/plan number"), then every other spelling of the same digits |
| `[CUSTOMER NO]` | customer, client, contract, member numbers | label |
| `[CARD NO]` | card numbers | Luhn check digits anywhere, masked forms (`XXXX 1234`), label |
| `[PHONE]` `[EMAIL]` | phone numbers, e-mail addresses | shape (never an amount or a date) |
| `[TAX ID]` | AHV/AVS (check digit), US SSN, labelled tax numbers | shape and label |
| `[DATE OF BIRTH]` | birth date | label, or any full date 16+ years older than the newest date in the statement |

Labels are matched in English, German, French, Italian, Dutch, Spanish, plus letter-spaced headings. No bank layout is coded anywhere.

## Formats
CSV/TXT/TSV (UTF-8 or Windows-1252), ISO 20022 XML (camt.052/053/054: the `<Ownr>` name and address) and MT940, PDF with text (pdf.js), PDF without text and photos (Tesseract OCR in the browser, English,
German, French and Italian models, ~7 MB, loaded only when needed). OCR of a 14-page statement took about 50 s in a background tab.
Scanned PDFs usually store pages as fax (CCITT) or JBIG2 images: pdf.js decodes those with the WebAssembly modules in
`public/vendor/pdfjs-6.5.438/wasm` (`wasmUrl`). Without them the page is drawn blank and OCR reads nothing (seen with an eCopy scan; fixed).
A 2-page scanned statement took about 12 s.
Before redacting, `redact-io.js` turns two kinds of file into CSV rows on the device (`public/statement-formats.js`): an Excel workbook (.xlsx, its first
worksheet) and a camt XML file (one row per booking: date, the other party and remittance text, debit, credit, currency). For camt the owner found by
`isoOwner` (`<Ownr>` name and address, a non-IBAN account id) is passed to `redact()` as `extra`, so it is replaced wherever a row names it.
The default upload path (`SZPrivacy.readRaw`) uses the same converters, and runs the same OCR on scanned PDFs and photos before turning the words into rows.

## Tested on
- **Swiss banks** (Dec 2026). No Swiss bank publishes a sample PDF statement, so the test used the real export layouts kept as test
  fixtures by the open-source parser [kokonut-ch/SwissBankCsvParser](https://github.com/kokonut-ch/SwissBankCsvParser) (35 CSVs: UBS
  account ×2 and card, PostFinance e-finance ×6 incl. Latin-1, card ×3 and legacy, Raiffeisen ×2, ZKB, BCV, BEKB, Banca Stato, Bank
  Cler, Migros Bank card, Neon, Yuh, Corner, Cornèrcard ×3, Swisscard ×4, Viseca, EFG, TWINT ×2, Hypo Vorarlberg) and PostFinance's
  official sample files (camt.053 V2009/V2019, camt.052, MT940 ×2; the ISO 20022 / SWIFT formats every Swiss bank delivers).
  Every holder name, IBAN, account, banking-relationship and card number in them is tagged; 12 of the 40 carry none (ZKB, Neon,
  Viseca, BEKB … print only transactions). The holder's postal address appears only in camt (`<Ownr><PstlAdr>`), and is tagged there.
  Fixed on the way: company holders ("Account holder : Muster SA"), card owner / titulaire / titolare labels in 4 languages,
  "Kartenkonto", "Banking relationship", "Conto No.", "Numero di carta", an IBAN followed by a word, an IBAN cut by an MT940 line
  wrap, and a 17-digit creditor ID taken for a card (card numbers now also need a real brand prefix and length).
- 13 synthetic CSV layouts (UBS, Raiffeisen, N26, Wise, Chase, header-less …), a plain-text statement, PDF and OCR word positions: `tests/redactor.test.ts`.
- 8 public synthetic PDF statements (Singapore, US card, Netherlands, Hong Kong, French Canada, India ×3) and a real Bank of America
  statement (14 pages, text and forced OCR): holder names found in 7 of 9, every printed holder address, every account number;
  no holder name, address or account number left in the Bank of America output.
- The browser self-test on `/redact-lab` draws a scanned page full of personal data and checks none survives OCR + redaction.

## Limits
- Some exports never print the holder's name (Raiffeisen, N26, headerless CSVs); others print it where only the typed name catches
  it (in a transfer text). Both are covered by the required name; it must be typed the way the statement prints it.
- Names of **other people** (TWINT/transfer counterparties, a landlord) are kept: they are not on the list. So are salary, employer,
  shops and places. That is the point (the AI sees the whole statement), but it is more than the old extractor sent.
- Over-redaction is preferred to a leak: the bank's own address or a "PAYMENT PLAN" in a name field can be tagged too.
- OCR quality decides for scans: a badly misread name cannot be matched. Phone photos at an angle read worse than flat scans.
  Small pictures (screenshots ~700 px wide) are scaled up to ~2400 px before OCR; without that a postcode such as "M6K 1V2" was
  read as "wei" and the holder above it was missed.
- How the holder is found, in order: a label ("Account holder", "Karteninhaber" ...), the names above a recognised postal address,
  a name right above a street line in the header (when the postcode line is unreadable), the camt `<Ownr>`, or the typed name.
  A name printed with none of these (no label, no address under it) is found only through the typed name, which is why it is required.
