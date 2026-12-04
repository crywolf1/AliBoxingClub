# Local PostgreSQL development

1. Install and start Docker Desktop.
2. From this folder, run `docker compose up -d postgres`.
3. Run `npm install` once to install the app dependencies.
4. In `.env`, set `COACH_PASSWORD` to a value 12-128 characters long before the first app startup.
5. Run `npm start` to start the site and API against the local PostgreSQL database.

The app creates its PostgreSQL tables and initial class data on first startup. The local database is persisted in the `boxing_postgres_data` Docker volume. `.env.example` contains the local connection URL; `.env` is configured for the same local database.

## ZarinPal subscriptions

Online subscriptions stay unavailable until ZarinPal and the public site URL are configured. In the Vercel project settings, add `ZARINPAL_MERCHANT_ID` from the club's ZarinPal panel, set `PUBLIC_BASE_URL` to the production site's HTTPS origin (for example, `https://your-domain.example`), and set `ZARINPAL_SANDBOX` to `false` for real payments. Keep the merchant value in deployment environment settings; do not commit it or paste it into chat.

ZarinPal returns to `https://your-domain.example/api/payments/zarinpal/callback`. The site starts a subscription only after it verifies the payment with ZarinPal. Localhost is not reachable by ZarinPal for callbacks, so a full checkout requires a publicly reachable HTTPS callback URL. Sandbox mode uses `ZARINPAL_SANDBOX=true` and must be paired with the matching sandbox merchant setup.
