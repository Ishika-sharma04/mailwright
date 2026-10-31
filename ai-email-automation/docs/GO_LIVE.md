# Going live — simple steps

This guide takes Mailwright from your laptop to a public web address that other people can use.
Pick **one** of the three paths below. Each one ends with the same checklist.

> **Read this first — two things that trip everyone up**
> 1. **The database is a file** (`data/app.db`). Wherever you host, it must live on a
>    *persistent* disk or volume. Without one, every redeploy wipes all accounts and campaigns.
> 2. **Run exactly one copy of the app.** SQLite and the in-memory rate limits assume one
>    server process. Don't turn on "scale to 2+ instances".

---

## Step 0 — Prepare your settings (all paths)

Create these values once and keep them somewhere safe (a password manager). You will paste
them into your host's "Environment variables" screen.

| Variable | What to put | Why |
| --- | --- | --- |
| `NODE_ENV` | `production` | Turns on production safety checks. |
| `APP_URL` | `https://your-domain.com` (no trailing slash) | Used in unsubscribe links and OAuth callbacks. Must be the real public address. |
| `APP_SECRET` | 64 random characters — run `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` | Encrypts stored mailbox tokens and signs unsubscribe links. **Never change it** after going live. |
| `ADMIN_EMAIL` | `you@your-domain.com` | The one address that gets the **Admin dashboard**. Nobody else can become admin. |
| `DATABASE_PATH` | `/app/data/app.db` (Docker paths) | Must point inside the persistent disk/volume. |
| `TRUST_PROXY` | `true` | All three paths put a proxy in front of the app; this lets rate limits see real visitor addresses. |
| *(optional)* `AI_PROVIDER` + key | e.g. `gemini` + `GEMINI_API_KEY` | Real AI writing. Simpler: paste the key later in Admin → System health. |
| *(nothing needed for Gmail)* | — | Each user connects their own Gmail in Sender accounts with a 16-letter app password. Google/Microsoft OAuth and Resend are optional extras. |

Everything else has a sensible default; `.env.example` explains each option.

---

> **Gmail app-password sending needs outgoing mail ports (465/587).** Some hosts block them:
> Render blocks them on **free** web services only (paid instances are fine)
> ([Render changelog](https://render.com/changelog/free-web-services-will-no-longer-allow-outbound-traffic-to-smtp-ports));
> Railway staff say outbound SMTP is only available on the **Pro** plan and above
> ([Railway help thread](https://station.railway.com/questions/outbound-smtp-ports-465-587-fully-bloc-263c5391)).
> On a blocked plan, "Connect" in Sender accounts fails with *Could not reach the mail server*.
> Your own VPS (Path C) usually allows it; some VPS providers block mail ports on new accounts until you ask.

## Path A — Render (easiest, uses the included Dockerfile)

Render can build the `Dockerfile` in this project directly from a Git repository.
Persistent disks need a **paid** instance type on Render, and a service with a disk can't be
scaled to several instances (which is fine here — we want one) ([Render docs: Persistent Disks](https://render.com/docs/disks)).

1. Put the project in a GitHub/GitLab repository (the `.gitignore`/`.dockerignore` already keep `.env` and `data/` out).
2. In Render: **New → Web Service** → connect the repository. Render detects the `Dockerfile`.
3. Choose a **paid** instance type.
4. **Advanced → Add Disk**: mount path **`/app/data`**, 1 GB is plenty to start.
5. **Environment**: add every variable from Step 0. Set `DATABASE_PATH=/app/data/app.db`.
6. **Health check path**: `/api/health`.
7. Click **Create Web Service** and wait for "Live".
8. **Settings → Custom Domains** → add your domain and follow the DNS instructions. Render issues the HTTPS certificate.
9. Update `APP_URL` to the final `https://` address and redeploy.

Note: with a disk attached, each deploy has a short pause (Render stops the old instance before starting the new one).

## Path B — Railway (also uses the Dockerfile)

1. Push the project to GitHub. In Railway: **New Project → Deploy from GitHub repo**. It builds the `Dockerfile`.
2. Add a **Volume** to the service (⌘K → *Volume*, or right-click the canvas) and set its mount path to **`/app/data`** ([Railway docs: Volumes](https://docs.railway.com/volumes)).
3. **Variables**: add everything from Step 0.
4. **Settings → Networking → Generate Domain** (or add your own domain).
5. Set `APP_URL` to that `https://` address and redeploy.
6. Keep the service at **one replica**.

## Path C — Your own server (VPS) with Docker and Caddy

For any Linux server (Hetzner, DigitalOcean, Lightsail, …) with Docker installed and a
domain whose DNS **A record** points at the server's IP.

```bash
# 1. Get the code onto the server
git clone <your-repo-url> mailwright && cd mailwright

# 2. Create the settings file (fill in the Step 0 values)
cp .env.example .env
nano .env

# 3. Build and start the app. The named volume "mailwright-data" keeps the database
#    across restarts and upgrades. --restart makes it come back after a reboot.
docker build -t mailwright .
docker run -d --name mailwright --restart unless-stopped \
  --env-file .env -e DATABASE_PATH=/app/data/app.db \
  -v mailwright-data:/app/data -p 127.0.0.1:3000:3000 mailwright
```

`-p 127.0.0.1:3000:3000` means the app is only reachable from the server itself; Caddy
(next step) is the public front door and adds HTTPS.

4. Install [Caddy](https://caddyserver.com/docs/install) and put this in `/etc/caddy/Caddyfile`:

```
your-domain.com {
    # Caddy fetches and renews the HTTPS certificate automatically.
    reverse_proxy 127.0.0.1:3000
}
```

5. `sudo systemctl reload caddy`, then open `https://your-domain.com`.

**Upgrading later:** `git pull && docker build -t mailwright . && docker rm -f mailwright` and run the `docker run` command again. The data volume is untouched.

**Without Docker:** install Node.js 22.13+, then `npm ci && npm run build` and run
`npm run start:prod` under systemd or pm2. See README → *Making it live* → step 3.

---

## Step 1 — First sign-in

1. Open your public address and **Create account** with the email you put in `ADMIN_EMAIL`.
2. The sidebar shows **Admin → Admin dashboard**. Open **System health**:
   - *Sending worker* should say **Running**.
   - *ADMIN_EMAIL is not set* must **not** appear.
   - *AI writing*: pick Google Gemini (or another provider), paste the key, **Test and save**.
   - *AI writing* and *Email providers* show what is really configured.
3. Go to **Settings** and fill in your company name and postal address (shown in every email footer).
4. In **Sender accounts**, connect your Gmail with an app password, send a one-person campaign **to yourself**, and check it arrives in your inbox (not spam).

## Step 2 — Backups

The whole app state is one file. Back it up daily.

- **Docker volume (Path C):**
  ```bash
  docker exec mailwright node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/app/data/app.db').exec(\"VACUUM INTO '/app/data/backup.db'\")"
  docker cp mailwright:/app/data/backup.db ./backup-$(date +%F).db
  ```
  `VACUUM INTO` makes a consistent copy while the app keeps running. Put those two lines in a daily cron job and copy the file off the server.
- **Render / Railway:** use the platform's disk/volume snapshot feature, or run the same `VACUUM INTO` command from the service shell and download the file.
- Try restoring a backup once (copy it to a test machine, point `DATABASE_PATH` at it, `npm start`).

## Step 3 — Launch checklist

- [ ] `APP_URL` is the real `https://` address.
- [ ] `APP_SECRET` is set, long and random, and saved in a password manager.
- [ ] `ADMIN_EMAIL` is set; System health shows no warning.
- [ ] The database is on a persistent disk/volume (redeploy once and check your account still exists).
- [ ] Only one instance is running.
- [ ] Real sender connected; test email to yourself reached the inbox.
- [ ] SPF, DKIM and DMARC records published for your sending domain (README → *Making it live* → step 4).
- [ ] Unsubscribe link in the test email works from a phone on mobile data.
- [ ] Backups run and one restore has been tried.

## If the Docker build fails

The `Dockerfile` was written for this project but could not be built where the project was made
(no Docker daemon there), so treat the first build as a test:

- `npm install` fails → check the server has internet access to `registry.npmjs.org`.
- App starts, then exits with "APP_SECRET is required in production" → add `APP_SECRET`.
- Everything is gone after a redeploy → the disk/volume is not mounted at `/app/data`, or `DATABASE_PATH` points elsewhere.
- "Permission denied" writing the database → the volume must be writable by the container's `node` user (`chown -R 1000:1000` on the host folder if you bind-mount a folder).
