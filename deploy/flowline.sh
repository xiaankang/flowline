#!/bin/sh
# The release bundle needs Docker Compose only; it never deletes a data volume.
set -eu
umask 077
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
fail() { printf '%s\n' "$*" >&2; exit 1; }
command=${1:-help}
case "$command" in install|upgrade|status|logs) ;; *) printf '%s\n' 'Usage: sh flowline.sh install|upgrade|status|logs'; exit 0 ;; esac
project=${FLOWLINE_PROJECT:-flowline-local}
case "$project" in ''|*[!a-z0-9_-]*) fail 'Invalid FLOWLINE_PROJECT' ;; esac
compose() {
  if [ -f runtime.yaml ]; then docker compose -p "$project" -f compose.yaml -f runtime.yaml "$@";
  else docker compose -p "$project" -f compose.yaml "$@"; fi
}
export FLOWLINE_IMAGE="flowline:$(cat VERSION)-$(cat PLATFORM)"
docker compose version >/dev/null
case "$command" in status) compose ps; exit ;; logs) compose logs --tail 100 app; exit ;; esac
if command -v sha256sum >/dev/null; then sha256sum -c SHA256SUMS;
elif command -v shasum >/dev/null; then shasum -a 256 -c SHA256SUMS;
else fail 'Install sha256sum or shasum first'; fi
arch=$(docker info --format '{{.Architecture}}')
case "$arch" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; *) fail 'Unsupported Docker architecture' ;; esac
[ "$arch" = "$(cat PLATFORM)" ] || fail 'Download the release bundle for your Docker architecture'
current=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter 'label=com.docker.compose.service=app')
case "$current" in *'
'*) fail 'Expected exactly one app container' ;; esac
if [ "$command" = install ]; then [ -z "$current" ] || fail 'Existing installation found. Use upgrade.';
else [ -n "$current" ] || fail 'No installation found. Use install.'; fi
docker load -i image.tar.gz >/dev/null
image_fingerprint=$(docker image inspect "$FLOWLINE_IMAGE" --format '{{json .}}' | docker run --rm -i --network none --read-only "$FLOWLINE_IMAGE" node scripts/image-identity.mjs)
[ "$image_fingerprint" = "$(cat IMAGE_FINGERPRINT)" ] || fail 'Loaded image does not match IMAGE_FINGERPRINT'
[ "$(docker image inspect "$FLOWLINE_IMAGE" --format '{{index .Config.Labels "org.opencontainers.image.version"}}')" = "$(cat VERSION)" ] || fail 'Image version mismatch'
[ "$(docker image inspect "$FLOWLINE_IMAGE" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$(cat REVISION)" ] || fail 'Image revision mismatch'
if [ "$command" = upgrade ]; then
  # Preserve application configuration and the exact existing loopback listener.
  # It is kept private alongside this bundle and reused for subsequent commands.
  backup_root=${FLOWLINE_BACKUP_DIR:-../flowline-backups}
  mkdir -p "$backup_root"
  backup_root=$(CDPATH= cd -- "$backup_root" && pwd)
  backup_dir=$(mktemp -d "$backup_root/upgrade-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
  docker inspect "$current" --format '{{json .}}' | docker run --rm -i --network none --read-only "$FLOWLINE_IMAGE" node scripts/install-runtime.mjs > "$backup_dir/runtime.yaml"
  docker inspect "$current" --format '{{.Image}}' > "$backup_dir/PREVIOUS_IMAGE_ID"
  docker inspect "$current" --format '{{json .Mounts}}' > "$backup_dir/mounts.json"
  # Prevent an accidental new project/volume from being mistaken for an upgrade.
  volume=$(docker inspect "$current" --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}')
  [ "$volume" = "${project}_flowline-data" ] || fail 'Unexpected data volume; follow the manual upgrade instructions'
  # Use the persistent volume: /tmp is only 64 MiB and can be smaller than a database.
  snapshot_dir=$(docker exec "$current" node -e '
    const fs=require("node:fs"),base="/app/data/backups";
    fs.mkdirSync(base,{recursive:true,mode:0o700});
    if(!fs.lstatSync(base).isDirectory()||fs.lstatSync(base).isSymbolicLink()||fs.realpathSync(base)!==base)throw new Error("Invalid backup directory");
    process.stdout.write(fs.mkdtempSync(base+"/upgrade-"))')
  snapshot="$snapshot_dir/flowline.sqlite"
  docker exec "$current" node scripts/backup.mjs "$snapshot" > "$backup_dir/backup.log"
  docker cp "$current:$snapshot" "$backup_dir/flowline.sqlite"
  for suffix in .model-config-key .manifest.json; do
    if docker exec "$current" node -e 'process.exit(require("node:fs").existsSync(process.argv[1])?0:1)' "$snapshot$suffix"; then
      docker cp "$current:$snapshot$suffix" "$backup_dir/flowline.sqlite$suffix"
    fi
  done
  chmod 600 "$backup_dir"/*
  docker run --rm --user 0:0 --network none --read-only --tmpfs /tmp -v "$backup_dir:/backup:ro" "$FLOWLINE_IMAGE" node scripts/backup-set.mjs /backup/flowline.sqlite --legacy > "$backup_dir/verification.json"
  # Only this invocation's temporary files may be removed, and only after verification.
  docker exec "$current" node -e '
    const fs=require("node:fs"),dir=process.argv[1];
    if(!/^\/app\/data\/backups\/upgrade-[A-Za-z0-9]{6}$/.test(dir)||!fs.lstatSync(dir).isDirectory()||fs.lstatSync(dir).isSymbolicLink())throw new Error("Invalid temporary backup path");
    for(const name of ["flowline.sqlite","flowline.sqlite.model-config-key","flowline.sqlite.manifest.json","flowline.sqlite-wal","flowline.sqlite-shm"])fs.rmSync(dir+"/"+name,{force:true});
    fs.rmdirSync(dir)' "$snapshot_dir"
  cp "$backup_dir/runtime.yaml" runtime.yaml
  chmod 600 runtime.yaml
  printf 'Verified pre-upgrade backup: %s\n' "$backup_dir"
fi
if ! compose up -d --force-recreate --wait --wait-timeout 90; then
  printf '%s\n' 'Startup failed. Data and the backup were kept. Run: sh flowline.sh logs' >&2
  [ "$command" != upgrade ] || printf 'Backup: %s (no automatic database rollback)\n' "$backup_dir" >&2
  exit 1
fi
printf 'Flowline %s is ready. Run: sh flowline.sh status\n' "$(cat VERSION)"
