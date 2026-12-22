#!/usr/bin/env bash
#
# Rotate the free Render Postgres before its 30-day expiry.
#
# Render allows only ONE active free-tier Postgres per workspace, and deletes the instance
# 30 days after creation (ours was created 22 Dec 2026 and expires 21 Jan 2027). The app is
# stateless, so the fix is simply: when the current database is close to expiry, delete it,
# create a fresh free one, run migrations + the idempotent seed against it, point the Render
# web service at it (DATABASE_URL), and wait for the service to come back healthy.
#
# Run by .github/workflows/db-rotate.yml a week before expiry (and manually via
# workflow_dispatch). Required env: RENDER_API_KEY (GitHub Actions secret).
# Optional overrides: OWNER_ID, SERVICE_ID, DB_NAME, APP_URL, FORCE=true.
#
# Note: this resets users/orders/conversations (demo data + seeded restaurants/dishes/demo
# logins are recreated by `npm run seed`). That is acceptable for this demo and far better
# than the database vanishing mid-evaluation.
set -euo pipefail

: "${RENDER_API_KEY:?RENDER_API_KEY is required}"
OWNER_ID="${OWNER_ID:-tea-da0u41lg1s2s73cfmkng}"
SERVICE_ID="${SERVICE_ID:-srv-dcl2fseq1p3s73dt87cg}"
DB_NAME="${DB_NAME:-twiggy-genie-db}"
APP_URL="${APP_URL:-https://twiggy-genie-hdl3.onrender.com}"
FORCE="${FORCE:-false}"
API="https://api.render.com/v1"
AUTH=(-H "Authorization: Bearer $RENDER_API_KEY")

py() { python3 -c "$@"; }

echo "[rotate] inspecting Render Postgres instances in workspace $OWNER_ID"
LIST_JSON=$(curl -sS --max-time 60 "$API/postgres?ownerId=$OWNER_ID&limit=50" "${AUTH[@]}")

CUR=$(printf '%s' "$LIST_JSON" | py '
import json, sys
name = sys.argv[1]
for item in json.load(sys.stdin):
    p = item.get("postgres", item)
    if isinstance(p, dict) and p.get("name") == name:
        print(json.dumps(p))
        break
' "$DB_NAME")

if [ -n "$CUR" ]; then
  INFO=$(printf '%s' "$CUR" | py '
import json, sys, datetime
p = json.load(sys.stdin)
exp = p.get("expiresAt") or ""
days = 999.0
if exp:
    e = datetime.datetime.fromisoformat(exp.replace("Z", "+00:00"))
    days = (e - datetime.datetime.now(datetime.timezone.utc)).total_seconds() / 86400
print(p.get("id", ""), f"{days:.1f}", p.get("region") or "oregon", p.get("version") or "16", p.get("databaseName") or "twiggy", p.get("databaseUser") or "twiggy")
')
  read -r PG_ID DAYS_LEFT REGION VERSION DB_NAME_ACTUAL DB_USER <<<"$INFO"
  echo "[rotate] current database: $PG_ID, expires in $DAYS_LEFT day(s), region=$REGION version=$VERSION database=$DB_NAME_ACTUAL user=$DB_USER"
  if [ "$FORCE" != "true" ] && py 'import sys; sys.exit(0 if float(sys.argv[1]) > 7 else 1)' "$DAYS_LEFT"; then
    echo "[rotate] more than 7 days left and FORCE is not set — nothing to do."
    exit 0
  fi
else
  echo "[rotate] no database named $DB_NAME found — will create one"
  PG_ID=""
  REGION="${REGION:-oregon}"
  VERSION="${VERSION:-16}"
  DB_NAME_ACTUAL="twiggy"
  DB_USER="twiggy"
fi

# 1. Delete the old (almost expired) database, because the free tier allows only one.
if [ -n "$PG_ID" ]; then
  echo "[rotate] deleting old database $PG_ID"
  DEL_CODE=$(curl -sS --max-time 60 -o /tmp/rotate-del.out -w '%{http_code}' -X DELETE "$API/postgres/$PG_ID" "${AUTH[@]}")
  echo "[rotate] delete -> HTTP $DEL_CODE $(head -c 200 /tmp/rotate-del.out || true)"
  case "$DEL_CODE" in
    200 | 202 | 204) ;;
    *) echo "[rotate] ERROR: could not delete old database"; exit 1 ;;
  esac
  GONE=0
  for _ in $(seq 1 36); do
    LEFT=$(curl -sS --max-time 60 "$API/postgres?ownerId=$OWNER_ID&limit=50" "${AUTH[@]}" | py '
import json, sys
name = sys.argv[1]
count = sum(1 for item in json.load(sys.stdin) if (item.get("postgres", item) or {}).get("name") == name)
print(count)
' "$DB_NAME")
    if [ "$LEFT" = "0" ]; then GONE=1; break; fi
    sleep 5
  done
  if [ "$GONE" != "1" ]; then echo "[rotate] ERROR: old database is still listed after delete"; exit 1; fi
  echo "[rotate] old database is gone"
fi

# 2. Create a fresh free database (retry while the workspace slot frees up).
CREATE_BODY=$(py '
import json, sys
name, owner, region, version, dbase, duser = sys.argv[1:7]
print(json.dumps({"name": name, "ownerId": owner, "plan": "free", "region": region, "version": version, "databaseName": dbase, "databaseUser": duser}))
' "$DB_NAME" "$OWNER_ID" "$REGION" "$VERSION" "$DB_NAME_ACTUAL" "$DB_USER")

NEW_ID=""
for attempt in $(seq 1 18); do
  RESP=$(curl -sS --max-time 60 -w '\n%{http_code}' -X POST "$API/postgres" "${AUTH[@]}" -H 'Content-Type: application/json' -d "$CREATE_BODY")
  CODE=$(printf '%s' "$RESP" | tail -n 1)
  BODY=$(printf '%s' "$RESP" | sed '$d')
  if [ "$CODE" = "200" ] || [ "$CODE" = "201" ] || [ "$CODE" = "202" ]; then
    NEW_ID=$(printf '%s' "$BODY" | py '
import json, sys
d = json.load(sys.stdin)
p = d.get("postgres", d)
print(p.get("id", ""))
')
    if [ -n "$NEW_ID" ]; then break; fi
  fi
  echo "[rotate] create attempt $attempt -> HTTP $CODE: $(printf '%s' "$BODY" | head -c 240)"
  sleep 10
done
if [ -z "$NEW_ID" ]; then echo "[rotate] ERROR: could not create a new database"; exit 1; fi
echo "[rotate] created new database $NEW_ID"

# 3. Wait for it to become available and read its external connection string.
AVAILABLE=0
for _ in $(seq 1 72); do
  STATUS=$(curl -sS --max-time 60 "$API/postgres/$NEW_ID" "${AUTH[@]}" | py '
import json, sys
d = json.load(sys.stdin)
print(d.get("postgres", d).get("status", ""))
')
  echo "[rotate] database status: ${STATUS:-unknown}"
  if [ "$STATUS" = "available" ]; then AVAILABLE=1; break; fi
  sleep 5
done
if [ "$AVAILABLE" != "1" ]; then echo "[rotate] ERROR: new database never became available"; exit 1; fi

CONN=$(curl -sS --max-time 60 "$API/postgres/$NEW_ID/connection-info" "${AUTH[@]}" | py '
import json, sys
d = json.load(sys.stdin)
print(d.get("postgres", d).get("externalConnectionString", ""))
')
if [ -z "$CONN" ]; then echo "[rotate] ERROR: no external connection string returned"; exit 1; fi
case "$CONN" in
  *sslmode=*) export DATABASE_URL="$CONN" ;;
  *\?*) export DATABASE_URL="$CONN&sslmode=require" ;;
  *) export DATABASE_URL="$CONN?sslmode=require" ;;
esac
echo "[rotate] connection string received (ssl required)"

# 4. Install dependencies, apply migrations and seed the new database.
echo "[rotate] installing dependencies"
npm ci --no-audit --no-fund
echo "[rotate] running migrations"
npm run db:migrate
echo "[rotate] seeding data (with retries)"
SEEDED=0
for attempt in 1 2 3; do
  if npm run seed; then SEEDED=1; break; fi
  echo "[rotate] seed attempt $attempt failed; retrying in 10s"
  sleep 10
done
if [ "$SEEDED" != "1" ]; then echo "[rotate] ERROR: seed failed"; exit 1; fi

# 5. Point the Render web service at the new database. Changing an env var redeploys it.
ROTATE_STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
echo "[rotate] updating DATABASE_URL on service $SERVICE_ID (started $ROTATE_STARTED_AT)"
PUT_BODY=$(DATABASE_URL="$DATABASE_URL" py 'import json, os; print(json.dumps({"value": os.environ["DATABASE_URL"]}))')
PUT_CODE=$(curl -sS --max-time 60 -o /tmp/rotate-put.out -w '%{http_code}' -X PUT "$API/services/$SERVICE_ID/env-vars/DATABASE_URL" "${AUTH[@]}" -H 'Content-Type: application/json' -d "$PUT_BODY")
echo "[rotate] env update -> HTTP $PUT_CODE"
case "$PUT_CODE" in
  200 | 201 | 202) ;;
  *) echo "[rotate] ERROR: env var update failed: $(head -c 300 /tmp/rotate-put.out)"; exit 1 ;;
esac

# 6. Wait for the triggered deploy to finish (or start one if env update did not trigger it).
sleep 15
ensure_deploy() {
  curl -sS --max-time 60 -X POST "$API/services/$SERVICE_ID/deploys" "${AUTH[@]}" -H 'Content-Type: application/json' -d '{"clearCache":"do_not_clear"}' -o /tmp/rotate-deploy.out -w '%{http_code}' || true
}
DEPLOY_LIVE=0
TRIGGERED=0
for _ in $(seq 1 90); do
  LATEST=$(curl -sS --max-time 60 "$API/services/$SERVICE_ID/deploys?limit=1" "${AUTH[@]}" | py '
import json, sys
items = json.load(sys.stdin)
if not items:
    print("none")
else:
    d = items[0].get("deploy", items[0])
    print(d.get("createdAt", ""), d.get("status", ""), d.get("id", ""))
')
  read -r D_CREATED D_STATUS D_ID <<<"$LATEST"
  if [ "$TRIGGERED" = "0" ] && [ "$D_CREATED" \< "$ROTATE_STARTED_AT" ]; then
    # The env change did not create a deploy; trigger one explicitly.
    echo "[rotate] latest deploy predates the env change — triggering a deploy"
    TRIGGER_CODE=$(ensure_deploy)
    echo "[rotate] trigger -> HTTP $TRIGGER_CODE"
    TRIGGERED=1
    sleep 10
    continue
  fi
  echo "[rotate] deploy $D_ID status: $D_STATUS (created $D_CREATED)"
  case "$D_STATUS" in
    live) DEPLOY_LIVE=1; break ;;
    build_failed | update_failed | canceled | deactivated | pre_deploy_failed)
      echo "[rotate] ERROR: deploy ended with status $D_STATUS"
      exit 1
      ;;
  esac
  sleep 10
done
if [ "$DEPLOY_LIVE" != "1" ]; then echo "[rotate] ERROR: deploy did not go live in time"; exit 1; fi

# 7. Verify the live service is healthy and talking to the new (seeded) database.
HEALTHY=0
for _ in $(seq 1 36); do
  HEALTH=$(curl -sS --max-time 30 "$APP_URL/api/health" || true)
  echo "[rotate] health: ${HEALTH:-<no response>}"
  if printf '%s' "$HEALTH" | grep -q '"ok":true' && printf '%s' "$HEALTH" | grep -q '"restaurants":120'; then
    HEALTHY=1
    break
  fi
  sleep 10
done
if [ "$HEALTHY" != "1" ]; then echo "[rotate] ERROR: service is not healthy with the new database"; exit 1; fi
echo "[rotate] done: $APP_URL is live on the new free Postgres ($NEW_ID)"
