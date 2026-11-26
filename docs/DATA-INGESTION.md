# How similar tools get a user's data (research, 27 Nov 2026)

Web research by an assistant, not verified by us. "Not confirmed" means no primary source was found.

## What comparable products do
- **Rocket Money / Truebill**: bank aggregation through Plaid. [Help: linking accounts](https://help.rocketmoney.com/en/articles/934328-linking-account-s)
- **Bobby**: manual entry only, iPhone only. [App Store](https://apps.apple.com/app/bobby-track-subscriptions/id1059152023)
- **Emma**: Open Banking via Yapily. [Yapily case study](https://www.yapily.com/blog/open-banking-case-study-emma/)
- **Monarch**: Plaid, Mastercard Data Connect (Finicity) and MX, with manual accounts as a fallback. [Monarch help](https://help.monarch.com/hc/en-us/articles/33707613533972-Understanding-Data-Providers-and-Connections)
- **Cleo**: Plaid for UK accounts; EU set-up not confirmed. **Yolt**: consumer app closed in 2021.
- **Swiss/EU subscription trackers**: none found with real Swiss bank aggregation. Swiss multibanking apps (BlueBudget, Liquid) use SIX bLink. [bLink multibanking](https://blink.six-group.com/en/multibanking)
- Gmail scanning, store lists, OCR, browser extensions: no evidence for any of these products (not confirmed).

## Bank-aggregation options for Switzerland and the EU
- **SIX bLink** (Swiss standard, retail multibanking since 25 Nov 2025): lists UBS, PostFinance (entry-level data) and ZKB; Raiffeisen and Revolut not in the tables. SIX vets third parties (company registration, IT security, participation contract); sandbox and terms not confirmed. [Service offering](https://docs.blink.six-group.com/docs/services/account-and-payment-services/service-provider-offering)
- **Plaid**: its European list excludes Switzerland. [Plaid support](https://support.plaid.com/hc/en-us/articles/17549112773783-What-European-institutions-does-Plaid-support-)
- **GoCardless Bank Account Data**: EEA/PSD2 countries, works under GoCardless's own AISP licence, up to 24 months of history, 90-day access; a free plan of 50 connections a month is mentioned; Swiss and Revolut CH coverage not confirmed. [Docs](https://docs.gocardless.com/bank-account-data/overview)
- **Tink**: free sandbox; no public pricing; Swiss coverage not confirmed. **TrueLayer, Yapily, finAPI, Salt Edge**: coverage of the five banks not confirmed.
- **Revolut's own API** needs a regulated third party (eIDAS or OBIE certificate). [Revolut developer docs](https://developer.revolut.com/docs/guides/build-banking-apps/introduction-to-the-open-banking-api/who-can-access-the-api)
- A student project holds no AISP licence. Result: **no confirmed self-serve, free route** for about 100 users across Swiss banks plus Revolut.

## Licence-free alternatives
- **PDF statement upload** (banks issue it, easier than a CSV export; an AI model can parse it): low risk, needs parsing work.
- **Screenshot upload** of the app-store subscription page: lowest effort, lower accuracy, only app-store subscriptions.
- **Forward receipt emails** to a dedicated address: good privacy, patchy coverage.
- **Gmail read-only scan**: a restricted scope; production use needs OAuth verification and an annual security assessment (cost unclear); highest privacy risk. [Google: restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)

## Recommendation
- **Next two weeks:** add PDF statement upload (AI parsing) next to the CSV, and optionally a screenshot upload for app-store subscriptions.
- **Real product later:** SIX bLink for Swiss banks (confirm Raiffeisen, Revolut and the onboarding terms with SIX first) plus a PSD2 aggregator (GoCardless or Tink) for EU users and Revolut, after checking their Swiss coverage directly.

---

# Deeper check of the bank-API routes (27 Nov 2026, primary sources)

Read from each provider's own pages or contract annexes unless marked. "Not stated" means the page did not say.

## 1. SIX bLink (Swiss banks)
- **Who can join as a third-party app ("Service User")**: general admission criteria, Annex 1 to the participation contract: (1) "Is entered in the commercial register as a legal entity", (2) documented business model, (3) "a resilient business plan and a budget plan for 1-3 years" with annual financial statements, (4) organisation chart, (5) accounting standards and auditors, (6) sanctions check, (7) criminal-record and debt-register extracts of management, (8) licences, (9) CVs of management. Re-tested every 12 months. [Annex 1 PDF](https://www.six-group.com/dam/download/sites/blink/annex1-admission-criteria-en.pdf)
- **Security criteria even with SIX's Consent-as-a-Service**: two-factor login or a strict password policy, session time-out (1 hour), tokens deleted within 24 hours of a user leaving, data stored in Switzerland unless the user consents, monitoring of failed logins, change and subcontractor management, criminal-record and debt-register extracts for administrators. [CaaS Annex 1 PDF](https://www.six-group.com/dam/download/sites/blink/caas-annex1-admission-criteria-en.pdf)
- **Contracts and cost**: participation contract plus annexes (admission criteria, service annex, SLA, price list, data security), direct-debit authorisation for billing. Prices are in a price-list annex and are not stated on the web pages. [Contracts page](https://docs.blink.six-group.com/docs/onboarding/contract)
- **Timeline and sandbox**: "Within three months you will be up and running". The support portal and test environment (a simulator with test data) can be requested before any commitment: "we don't need your final commitment". [Start with bLink](https://docs.blink.six-group.com/docs/onboarding/start-with-blink), [Guide for fintechs](https://blink.six-group.com/en/get-started/guide-for-fintechs)
- **Banks for retail account information** (provider table): UBS (history "max. 2Y"), PostFinance (retail, "entry-level transaction data only", 2 years), ZKB, BCV (1 year) and other cantonal and regional banks. Raiffeisen, Revolut, Neon and Yuh are not in the table. [Service provider offering](https://docs.blink.six-group.com/docs/services/account-and-payment-services/service-provider-offering)
- **Live for private customers since 25 Nov 2025**: eight banks and two fintechs (Blue Budget, Liquid). [Multibanking](https://blink.six-group.com/en/multibanking)
- **Verdict**: needs a registered company with financials. Not possible for a student team now; the test environment is the only part within reach.

## 2. GoCardless Bank Account Data
- Its own page: "New signups for Bank Account Data are currently disabled." No date, reason or replacement given. [Page](https://bankaccountdata.gocardless.com/new-signups-disabled). **Verdict: closed.**

## 3. Enable Banking (EU/EEA aggregator, Finland)
- **Licence**: describes itself as a registered account information service provider regulated by the Finnish FSA; its terms say production calls rely on Enable Banking acting as the authorised provider (via search summaries of its site and terms, not read line by line).
- **Free "restricted mode"**: "Using restricted applications you can only fetch data from accounts linked to the application", for "individual non-commercial use", until an agreement is signed. [Linked accounts docs](https://enablebanking.com/docs/api/linked-accounts/), [FAQ](https://enablebanking.com/docs/faq)
- **Going public**: "applications can't be made available to the public before a contract is signed"; needs a contract and company verification (KYB); "Our pricing is volume based" with "a minimum invoicing per month" (amount not stated). [FAQ](https://enablebanking.com/docs/faq)
- **Coverage**: 30 countries including Liechtenstein; **no Switzerland entry**, so no UBS, PostFinance, Raiffeisen or ZKB. [Markets](https://enablebanking.com/docs/markets)
- **Revolut**: listed as Revolut Bank UAB (Lithuania). A Swiss-resident Revolut user reported (GitHub, Nov 2026) that linking worked in the Enable Banking control panel by choosing Germany as the country ("Revolut (Germany)"); the failures in that thread were in the third-party app's pop-up handling. User report, not provider documentation. [Issue](https://github.com/GiroCrab/GiroCrab/issues/289)
- **Consent lifetime**: 90 days at most per the Actual Budget guide; about 180 days for most banks per Enable Banking's FAQ. The two differ. [Actual Budget guide](https://actualbudget.org/docs/advanced/bank-sync/enable-banking)
- **Verdict**: the one realistic way to show a live bank connection, on our own Revolut accounts only. Serving other people needs a company and a paid contract.

## 4. Revolut's own API
- Only for regulated third parties with an eIDAS or Open Banking certificate. Swiss users "are being gradually migrated ... to the Revolut Bank UAB entity". No route for an unlicensed developer is stated. [Who can access the API](https://developer.revolut.com/docs/guides/build-banking-apps/introduction-to-the-open-banking-api/who-can-access-the-api)

## 5. Other aggregators
- Yapily: country list has no Switzerland. [Coverage](https://www.yapily.com/coverage). Tink: "18 countries", unnamed on the page; sandbox with test data, then enterprise pricing, no pay-per-use. [FAQ](https://tink.com/faq/). Salt Edge: no Swiss statement on its coverage page. Plaid: Europe list excludes Switzerland. Directory sites claiming broad Swiss coverage could not be verified (rate-limited or generic).

## 6. Legal position (secondary sources, not legal advice)
- Switzerland has no PSD2-style law or licence category for reading account data; access is market-driven and contractual, which is what bLink is. [Chambers Fintech 2026](https://practiceguides.chambers.com/practice-guides/fintech-2026/switzerland/trends-and-developments/O24573), [Mondaq: Open banking in Switzerland](https://www.mondaq.com/financial-services/1756024/open-banking-and-open-finance-in-switzerland). One low-quality site claims a FINMA licence is needed; it contradicts the law-firm sources.
- In the EU, showing account information is a regulated service: own registration, or work under a licensed provider's contract.

## Conclusion
- **100 testers on Swiss banks plus Revolut through an API this term: not possible.** bLink needs a registered company; Enable Banking covers Revolut but not Swiss banks, and needs a contract for anyone beyond ourselves; GoCardless is closed.
- **Within reach now**: (a) PDF and CSV upload for everyone; (b) a live "Connect your bank" demo on our own Revolut through Enable Banking's free restricted mode; (c) ask SIX for test-environment access to show a bLink integration against their simulator.
- **Real product**: found a company, sign Enable Banking for Revolut and EU banks, then go through bLink admission for Swiss banks (about three months; prices unknown until the price list is requested).
