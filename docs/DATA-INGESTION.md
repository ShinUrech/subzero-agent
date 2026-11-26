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
