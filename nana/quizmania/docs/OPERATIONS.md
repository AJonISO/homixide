# Operations: deployment, monitoring, backup and recovery

## Production configuration

Set these values in `.env`, or as real environment variables:

```
NODE_ENV=production
APP_URL=https://quiz.example.edu        # must be https in production
TRUST_PROXY=1                           # when behind nginx, Caddy or a load balancer
PORT=3000
DATABASE_FILE=/var/lib/quizmania/quizmania.db
STORAGE_DIR=/var/lib/quizmania/storage
SMTP_HOST=… SMTP_USER=… SMTP_PASS=… MAIL_FROM="QuizMania <no-reply@example.edu>"
AI_PROVIDER=… AI_API_KEY=…              # optional
```

The configuration is validated when the server starts. An invalid value stops it with a clear message.

In production:

- The session cookie becomes `__Host-qm_session` and is marked `Secure`.
- HSTS is sent.

## Running as a service (systemd example)

```
[Service]
WorkingDirectory=/opt/quizmania
ExecStart=/usr/bin/npm start
EnvironmentFile=/opt/quizmania/.env
Restart=always
User=quizmania
```

On `SIGTERM` the server shuts down gracefully:

1. It stops accepting new connections.
2. It waits up to 10 seconds for running jobs.
3. It closes the database.

Jobs that are still unfinished resume at the next start.

## Reverse proxy (nginx example)

```
server {
  listen 443 ssl http2;
  server_name quiz.example.edu;
  client_max_body_size 30m;            # above MAX_UPLOAD_MB
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_read_timeout 300s;           # AI replies and large uploads
  }
}
```

## Monitoring

| What to watch | Where to find it |
|---|---|
| Liveness | `GET /health` |
| Readiness | `GET /health/ready` (database check and queue depth) |
| Request logs | JSON lines on stdout, one per API request, with `ms`, `status` and `user`. Errors go to stderr with a `requestId` that matches the error shown to the user |
| Jobs, AI usage, failures and latency | The Administration page (`#/admin`) or `GET /api/v1/admin/overview` |
| Alerts | Set up alerts for: HTTP 5xx rate, `job_failed` log lines, `queueDepth` staying high, AI failures |

## Backup

The database runs in WAL mode. Use SQLite's online backup so the copy is consistent:

```bash
sqlite3 /var/lib/quizmania/quizmania.db ".backup '/backups/quizmania-$(date +%F).db'"
rsync -a /var/lib/quizmania/storage/ /backups/storage/
```

- Back up both the database and the `storage` folder, at least daily.
- Keep at least 14 days of copies.
- Test a restore regularly.

## Recovery

1. Stop the service.
2. Copy the backup database to `DATABASE_FILE` and restore the `storage` folder.
3. Start the service. Migrations run automatically, and queued jobs resume.

## Database migrations

- Migrations are applied automatically at start-up, in file-name order. Each migration runs inside a transaction.
- Add new migrations as `server/migrations/NNN_description.sql`. Never edit one that has already been applied.
- Destructive changes, such as dropping a column, must copy the data first.
- Take a backup before deploying a migration.

## Data retention

| Data | Retention |
|---|---|
| Deleted materials | Hidden at once; the stored file is purged after 7 days |
| Expired sessions and old email tokens | Removed hourly |
| Account deletion | Removes all of the user's rows and files immediately |
| Audit logs | Kept; prune them according to your institution's policy |
