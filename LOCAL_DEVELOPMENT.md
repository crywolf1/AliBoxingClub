# Local PostgreSQL development

1. Install and start Docker Desktop.
2. From this folder, run `docker compose up -d postgres`.
3. Run `npm install` once to install the app dependencies.
4. In `.env`, set `COACH_PASSWORD` to a value 12-128 characters long before the first app startup.
5. Run `npm start` to start the site and API against the local PostgreSQL database.

The app creates its PostgreSQL tables and initial class data on first startup. The local database is persisted in the `boxing_postgres_data` Docker volume. `.env.example` contains the local connection URL; `.env` is configured for the same local database.
