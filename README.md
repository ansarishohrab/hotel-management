# Roomchart

Roomchart — every room, at a glance. It is the simple digital register for independent hotels — a hotel property-management system for rooms, reservations, and guest check-in/check-out, developed one verified feature at a time.

## Current scaffold

- `frontend/`: React and Vite web client with account onboarding, room housekeeping statuses, needs-attention filtering, and reservation check-in/check-out management.
- `backend/`: Express API with authenticated, hotel-scoped room-status and booking endpoints and `GET /api/health`.
- `docs/`: requirements, architecture, roadmap, backlog, status, decisions, and test strategy.

## Run locally

Start the API in one terminal:

```powershell
npm --prefix backend start
```

Start the web client in another:

```powershell
npm --prefix frontend run dev
```

The API listens on port `3000` by default; set `PORT` to override it.

## Firebase email and password authentication

The frontend reads its Firebase web-app configuration from `frontend/.env.local`.
Copy `frontend/.env.example` to that file and fill in the values from Firebase
Console. In Firebase Console, enable **Email/Password** as a sign-in provider
and add your deployment domain under Authentication's authorized domains.

## PostgreSQL onboarding

Firebase Authentication manages email/password accounts. Passwords are never
sent to PostgreSQL; admin profiles and hotel onboarding records are stored in
PostgreSQL through the Express API. The frontend does not use Firestore.

For local development:

1. Install PostgreSQL and create a local database, for example:
   `psql -U postgres -h 127.0.0.1 -c "CREATE DATABASE hotel_management;"`.
2. Copy `backend/.env.example` to `backend/.env`, then set `DATABASE_URL` to
   your local PostgreSQL credentials. Set `FIREBASE_PROJECT_ID` to the project
   used by the frontend Firebase authentication configuration. URL-encode
   special characters in the database password.
3. Configure `frontend/.env.local` as described above.
4. Start the API with `npm --prefix backend start`. On startup it creates the
   required `admin_users`, `hotels`, `rooms`, `bookings`, and `activity_logs`
   tables if they do not exist. The API
   verifies Firebase ID tokens before accessing user-owned records.
5. Start the frontend with `npm --prefix frontend run dev`. The frontend defaults
   to the Render API; to use a local backend instead, set
   `VITE_API_BASE_URL=/api` in `frontend/.env.local`. Vite proxies `/api`
   requests to `http://127.0.0.1:3000`.

The admin profile and its primary hotel are saved in PostgreSQL, with hotel
creation/update and the primary-hotel link committed in one database
transaction. Never commit `backend/.env` or `frontend/.env.local`.

## Activity audit trail

The backend writes successful sign-in, sign-up, and sign-out events, along with
profile, hotel, room, and booking changes, to `public.activity_logs`. These
records include the Firebase user ID, action, entity, timestamp, and limited
change details. Passwords, ID tokens, and guest contact details are not stored.
Authentication events are reported by the signed-in client; failed sign-in
attempts are not included.

View recent activity in the Neon SQL Editor:

```sql
SELECT created_at, actor_uid, action, entity_type, entity_id, details
FROM public.activity_logs
ORDER BY created_at DESC
LIMIT 100;
```

## Owner analytics

Roomchart has an owner-only analytics page at `#/admin/analytics` (for
example `https://hotel-management-frontend-x1mk.onrender.com/#/admin/analytics`)
showing totals, growth, daily signups/bookings/revenue, status breakdowns,
top hotels, recent users and a live activity feed across **all** users and
hotels.

Access is controlled on the backend: set `ADMIN_EMAILS` in the backend
service environment (Render → backend service → Environment) to a
comma-separated list of email addresses allowed to view it, then redeploy.
The check runs against the verified Firebase sign-in email. If `ADMIN_EMAILS`
is unset, analytics is disabled for everyone; normal users never see the
Analytics nav item and get an "admin access only" message on the route.

## Production PostgreSQL with Neon

1. Create a Neon project and database, then copy its PostgreSQL connection
   string. Use the pooled connection string when deploying an API that may open
   multiple instances.
2. In the backend hosting provider's secret/environment-variable settings, set
   `DATABASE_URL` to that connection string. Keep Neon's `sslmode=require`
   parameter, URL-encode special characters in the password, and do not put the
   production URL in source control or frontend environment variables.
3. Set `FIREBASE_PROJECT_ID` in the same backend environment. Deploy the
   `backend` directory with `npm start` (or `npm --prefix backend start` from
   the repository root). The API uses `DATABASE_URL` for Neon and creates the
   required tables during startup; the Neon database role must be permitted to
   create and alter these tables in the `public` schema.
4. After deployment, check `https://<your-api-host>/api/health`. A successful
   response includes `"database":"connected"`.

## Continuous deployment to Render

The `Backend CI and Render deploy` workflow validates backend changes on pull
requests and deploys after successful pushes to `master`. To configure it:

1. In Render, create or connect a Web Service for this repository on the
   `master` branch. Set the root directory to `backend`, the build command to
   `npm ci`, the start command to `npm start`, and the health check path to
   `/api/health`. Disable Render's automatic Git deploys to avoid duplicate
   deployments.
2. Set `DATABASE_URL` and `FIREBASE_PROJECT_ID` in the Render service's
   environment settings. Set `FRONTEND_ORIGINS` to the allowed frontend
   origins, comma-separated and without trailing slashes. For local development
   and the current Render frontend, use
   `http://localhost:5173,https://hotel-management-frontend-x1mk.onrender.com`.
   Do not add database credentials to GitHub Actions.
3. Create a deploy hook in the Render service settings. Save its URL as the
   GitHub repository Actions secret `RENDER_DEPLOY_HOOK_URL` under **Settings >
   Secrets and variables > Actions**.

The workflow runs `npm ci` and checks `backend/server.js` syntax before
deploying. Pull requests never receive the deploy-hook secret. A manual run
from the `master` branch is also available through GitHub Actions.

## Feature workflow

Use the Copilot prompt commands in `.github/prompts/`:

1. `/project-status` to see verified progress.
2. `/next-feature` to select one dependency-ready item.
3. `/develop-next` to implement that feature.
4. `/test-next` to validate it.
5. `/review-feature` to review the diff.
6. `/update-roadmap` to record verified completion before selecting another feature.

See `docs/FEATURE_BACKLOG.md` for the product feature catalog and dependencies.
