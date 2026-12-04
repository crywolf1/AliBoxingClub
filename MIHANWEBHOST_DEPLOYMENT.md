# MihanWebHost deployment

## Compatibility

This project is a single Node.js HTTP application backed by PostgreSQL. The MihanWebHost Node.js/Python plan page lists PostgreSQL, cPanel, SSH/Terminal, SSL, and Node.js support. The current source tree is about 5 MB excluding `.git` and `node_modules`, so the 1 GB disk plan has ample room for the app itself. Database and backup usage also count toward whatever quota the host applies to the account.

## cPanel application setup

1. In **Setup Node.js App**, create the application for the site's domain (or a temporary subdomain while the main domain's DNS is being connected).
2. Select Node.js 22 if it is available. Set the application root to a folder outside `public_html`, and set the startup file to `passenger.js`.
3. Upload the tracked project files to the application root. Do not upload `.env`, `.git`, or `node_modules`.
4. Run the panel's **Run NPM Install** action in that root. The app's production dependency is `pg`.
5. In the app's environment-variable section, configure `NODE_ENV=production`, `DATABASE_URL` with the PostgreSQL connection string from cPanel, `PG_DATABASE_NAME` to the database name, and the required coach/SMS settings. Keep credentials in the panel, not in Git.
6. If enabling ZarinPal, set `PUBLIC_BASE_URL=https://aliboxingclub.ir`, add `ZARINPAL_MERCHANT_ID`, and set `ZARINPAL_SANDBOX=false`. Do this only after HTTPS is active and the merchant/domain is approved in ZarinPal.
7. Start or restart the app from the panel, then verify the homepage, registration/login, PostgreSQL persistence, SMS, and payment callback before sending users to it.

The app listens on `127.0.0.1` and uses port 3000 by default, which is compatible with cPanel Passenger reverse port binding. If MihanWebHost gives a specific port/listener instruction for its Node.js app manager, follow their instruction and set the matching `PORT`/`HOST` app variables.

## Domain and DNS

Attach the intended domain in cPanel's domain/application selector, enable the host's SSL certificate, and only then change DNS. If the domain is registered at MihanWebHost, use the nameservers shown in the service activation email/panel. If DNS is managed elsewhere, use the exact A/AAAA or nameserver records supplied by MihanWebHost; do not guess an IP or nameserver. Keep the current site reachable until the new domain passes the checks above.

## Database/data

Create a PostgreSQL database and user in cPanel, grant the user access, and use the exact connection string/host/port supplied by the panel. On first startup, this app creates its own schema and initial classes. Decide whether to restore the current local PostgreSQL data or start with an empty database before directing real athletes to this site.

The requested current-data export is saved as `mihan-deploy/ring_boxing.dump`. It is a PostgreSQL custom-format backup and is excluded from Git. Restore it into the new host database before the first production startup; preserve the backup until the new database has been checked.

## cPanel details to obtain

- Available Node.js versions and whether the app manager uses `server.js` as its startup file.
- PostgreSQL connection host, port, database name, username, and whether SSL is required.
- The assigned DNS nameservers or records, plus the required DNS target IP if using A records.
- Confirmation that outbound HTTPS from the Node process to ZarinPal and SMS.ir is allowed.

Never put passwords, merchant IDs, or API keys in this document or commit them to Git.
