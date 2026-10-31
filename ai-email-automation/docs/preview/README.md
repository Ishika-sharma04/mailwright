# Preview

Captured from the running app with the demo data from `npm run db:seed:admin`
(all sends in it are **simulated** — that is why the "Real" series is empty).

| File | What it shows |
| --- | --- |
| `admin-dashboard-tour.mp4` | 1-minute screen recording: landing page → sign in → admin overview (chart tooltips, table view, date ranges) → users (search, filter, disable dialog) → system health and the AI-key form → Sender accounts (Gmail app password) → Basic AI fixing "hi anurag its a trial email…" and applying a friendly tone. |
| `admin-overview-light.png` / `admin-overview-dark.png` | Admin overview in light and dark mode. |
| `admin-chart-hover-dark.png` | Hover tooltip on the sends chart. |
| `admin-users-dark.png` | Users tab with role/status badges and actions. |
| `admin-system-light.png` | System health (worker heartbeat, queue, storage, integrations). |
| `admin-mobile-light.png` | The overview on a phone-sized screen. |
| `admin-ai-key.png` | Admin → System health → AI writing: paste a Gemini (or other) key. |
| `sender-gmail-app-password.png` | Sender accounts: connect Gmail with a 16-letter app password (shows the friendly error for a wrong code). |
| `composer-basic-ai.png` | Composer with the plain-language Personalise buttons after Basic AI applied a friendly tone. |
| `landing.png` | Public landing page with the animated merge-field demo. |

To see it live: put `ADMIN_EMAIL=admin@example.com` in `.env`, then `npm install && npm run db:seed:admin && npm start`,
and sign in at http://localhost:3000 as `admin@example.com` / `admin-password`.
