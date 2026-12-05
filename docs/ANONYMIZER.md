# The on-device statement anonymizer

`public/anonymizer.js` (logic) and `public/privacy.js` (reading files, the review screen).

> **Status (Dec 2026): replaced by the redactor (`docs/REDACTOR.md`) in the product.** The product's opt-in "Remove my personal details on my device first" (`/` and `/preview`) no longer sends this anonymizer's list of regular payments: it now works like the pilot, with the redactor (the user types their name, the holder's identifiers are replaced by tags, the user sees what was removed, and the whole redacted statement is sent). The anonymizer still runs on the device inside `SZPrivacy.readStatements` / `readSample`, where it counts the rows shown on the privacy screen (and, in `/pilot`, finds the subscriptions when the AI is off); nothing of its result is sent by the product. By default (box not ticked) the statement is sent as it is and only the server-side minimisation in `src/audit.ts` applies. Everything below describes what the anonymizer does and what its opt-in sent until then.

## Why on the device
Sending a raw statement to a server or an AI model sends everything on it: name, address, IBAN, balance, salary, rent, who you pay. The old path (`minimizeCsv` in `src/audit.ts`) cleaned the statement **on our server**, so the raw file still left the user's computer. Now the browser cleans it first and the user sees the result. The server-side cleaning stays as a second layer.

## What leaves the device
Only payments that repeat at a steady rhythm at about the same price, plus any charge from a **known subscription service** even if it appears once (most banks issue one statement a month, which has one Netflix charge), as `Date,Description,Amount,Currency`, and only the ones the user leaves ticked. For the class fake statement: 127 rows in, 52 rows out (10 regular payments). For the demo UBS export: 142 in, 52 out.

The known-service list (`KNOWN_SERVICES` in `public/anonymizer.js`) covers the services of `public/cancel-pages.json` (whose patterns now also match whole words and known aliases only) plus more Swiss and European ones (Swisscom, Sunrise, Salt, Zattoo, Teleboy, Blick+, NZZ, DAZN, Deezer, gyms …). Its patterns are strict on purpose: "apple" alone would keep an Apple Store laptop, "railway" a train ticket, "claude" a transfer to someone called Claude. On one-month samples it now finds Netflix, Spotify, Apple, Adobe and Verizon where the rhythm rule alone found nothing.

| Removed | How |
|---|---|
| Name, address, account number, period, balances at the top | Only the transaction table is read; lines above it are never used. Name phrases found there are also cut from descriptions. |
| Every column except date, description, amount, currency | Columns are recognised by name (German, French, Italian, English, Dutch, Spanish) or, without a header, by their values. IBAN, BIC, balance, references, transaction ids, card numbers, categories, notes, addresses: dropped. |
| Incoming money (salary, refunds, money from people) | Sign, debit/credit columns or a D/C indicator column. |
| Transfers, standing orders, TWINT/Zelle/Tikkie/PayNow to people, top-ups, exchanges | Bank wording in any text column, the transaction-type column (Revolut, N26), and descriptions that start with a common first name. |
| Cash withdrawals, declined/reverted/pending payments | Keywords and the state column. |
| One-off and irregular purchases (shops, restaurants, travel) | A series needs the same merchant, the same price (2 charges within 1%, 3 within 10%, 4+ within 25% for a price rise) and a steady rhythm (weekly … yearly). |
| IBANs, card numbers, e-mails, UPI handles, phone numbers, reference codes, dates and times inside descriptions | Patterns, counted for the review screen. |

## Layouts studied
- **120 bank import configurations** from Firefly III (30 countries: CH, DE, AT, FR, NL, BE, IT, ES, UK, IE, US, CA …): delimiter, date format, header or not, column roles. Lessons: about 12 banks export no header; dates come as d.m.Y, d/m/Y, m/d/Y, Y-m-d, Ymd, "d M Y"; amounts are signed, split into debit/credit, positive for card spending, or come with a D/C column; most files carry the account IBAN, counterparty names and IBANs, references and notes. [Source](https://github.com/firefly-iii/import-configurations)
- **Swiss Beancount importers** (PostFinance, ZKB, Neon, Revolut, Swisscard, Raiffeisen): PostFinance's legacy export is Windows-1252 (umlauts break if read as UTF-8, now handled); ZKB puts the card number in the description ("Einkauf ZKB Maestro Karte Nr. …"); Neon has Description + Subject; Revolut has Type and State columns. [Source](https://github.com/tarioch/beancounttools)
- **8 synthetic PDF statements**: 5 from the Bankstatemently benchmark (Singapore, US credit card, Netherlands, Hong Kong bilingual, French Canada; MIT) and 3 from AyonPal's sample pack (India; MIT). [Benchmark](https://github.com/bankstatemently/bank-statement-parsing-benchmark), [samples](https://github.com/AyonPal/bank-statement-pdf-parser)

The downloaded files are not in the repo (licences, size). The tests (`tests/anonymizer.test.ts`) rebuild 13 layouts synthetically (Revolut, UBS, PostFinance legacy, ZKB, Raiffeisen CH, Neon, N26, Monzo, Chase, ING NL, Wells Fargo without header, Swisscard credit card, Wise), each with personal data that must not come out, plus a PDF page.

## Accuracy on the public PDF samples (text read correctly, before any filtering)
| File | Transactions read / in the file | Challenges |
|---|---|---|
| bsb-001 (SG) | 12 / 12 | debit/credit/balance columns, 4-line descriptions |
| bsb-002 (US card) | 15 / 15 | charges positive, two date columns |
| bsb-003 (NL) | 21 / 22 | "1 mei" dates without year, counterparty IBAN lines; the miss shares a line with the page footer |
| bsb-004 (HK) | 25 / 25 | bilingual headers, two accounts |
| bsb-005 (CA-FR) | 25 / 25 | "9 408,58" split thousands, "02 janv. 25" |
| AyonPal × 3 (IN) | 54 / 54 | letter-spaced headers, the date centred in tall rows |
These are single-month statements, so no subscription can repeat in them; they test reading, not finding. A real statement export should cover 3 to 12 months.

## Should the user see the extracted data?
We think yes, and we test it rather than guess: the pilot randomised **A** (summary + the list with tick boxes + the exact rows) against **B** (summary only) and compared who continues and how much they trust it (`docs/STUDY.md`). With the redactor the same A/B runs in the product (`user.variant`): `review` = what was removed plus "Show exactly what will be sent", `summary` = what was removed only; there are no tick boxes any more (the whole redacted statement is sent). Our reasons: the list lets people untick what they consider private (rent, a payment to a person), it makes the "nothing else leaves" claim checkable, and it costs one screen.

## Limits
- Heuristic, not a guarantee: a regular payment to a person whose description has no bank keyword and no common first name (e.g. a monthly debit to a landlord's company) can remain; that is why the list is shown and can be unticked.
- A yearly subscription charged once in the file cannot be found (ask for 12+ months).
- Scanned PDFs (images) have no text; the user is asked for a CSV.
- PDF layouts vary most; CSV is the reliable path.
- **Which sign is money out is never guessed.** The server (`src/audit.ts`) and this reader decide it from the file itself: separate debit/credit columns, an S/H, D/C or CR/DR marker, explicit "+" next to "-", or at least half of the rows negative. Anything else (an incoming-heavy account, a credit-card export with only positive charges) is ambiguous: nothing is read out or sent, and the page asks "Which sign means money going out?". The answer is used for that read only and not remembered. Raw path: `POST /api/audit` answers 422 `{code: 'ambiguous-direction', file}` and the page resends the same files with `spending: 'negative' | 'positive'`. Opt-in path: `SZAnon.anonymise(files, { spending })` throws an error with `code: 'ambiguous-direction'` and `file` (index) first. The cleaned list (`toCsv`) always writes money out as negative, so the server never has to ask about it.
- **Raw PDF direction.** A PDF is turned into `Date,Description,Amount` rows in the browser (`SZPrivacy.readRaw`). An amount keeps the sign the PDF prints. If the table has separate Debit and Credit columns (titles such as Debit/Credit, Soll/Haben, Belastung/Gutschrift, Withdrawals/Deposits) the amount is read by its column (nearest title): "-" for debit, "+" for credit, the Balance column is dropped. Limits: a PDF without printed signs or those column titles is sent unsigned and the server asks; a description that wraps onto a second line loses that line; a table whose titles are written differently, or whose amounts sit far from their titles, falls back to "first amount on the line, as written". PDFs are read less reliably than CSV.
- Error messages from reading a file carry no file name (the pilot stores them in `t1_error`); `error.file` is the index and the page adds the name on its own screen.
- Rent and insurance repeat and are shared unless unticked; the local finder and the AI then leave them out of the subscription list.
