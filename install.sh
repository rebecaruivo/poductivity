#!/usr/bin/env bash
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WITH_TIMER=0

for arg in "$@"; do
  case "$arg" in
    --with-timer) WITH_TIMER=1 ;;
    -h|--help)
      echo "Usage: ./install.sh [--with-timer]"
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

NODE="$(command -v node || true)"
if [[ -z "$NODE" ]]; then
  echo "node not found on PATH; install Node 24+ first" >&2
  exit 1
fi

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
BIN_DIR="$HOME/.local/bin"
mkdir -p "$CONFIG_DIR/agent" "$CONFIG_DIR/skill" "$CONFIG_DIR/command" "$BIN_DIR"

ln -sf "$REPO/agents/research-scout/AGENT.md" "$CONFIG_DIR/agent/research-scout.md"
ln -sf "$REPO/agents/research-scout-scorer/AGENT.md" "$CONFIG_DIR/agent/research-scout-scorer.md"
ln -sfn "$REPO/skills/research-scout" "$CONFIG_DIR/skill/research-scout"

cat > "$BIN_DIR/research-scout" <<EOF
#!/usr/bin/env bash
cd "$REPO"
exec "$NODE" "$REPO/src/cli.ts" "\$@"
EOF
chmod +x "$BIN_DIR/research-scout"

sed "s#__RESEARCH_SCOUT_BIN__#$BIN_DIR/research-scout#g" \
  "$REPO/commands/research-scout.md" > "$CONFIG_DIR/command/research-scout.md"

echo "Installed agent, scorer, skill, command, and $BIN_DIR/research-scout"

if [[ "$WITH_TIMER" == "1" ]]; then
  if [[ ! -f "$REPO/.env" ]]; then
    echo "Warning: $REPO/.env is missing; the timer will fail until it exists." >&2
  fi
  UNIT_DIR="$HOME/.config/systemd/user"
  mkdir -p "$UNIT_DIR"
  sed -e "s#__REPO__#$REPO#g" -e "s#__NODE__#$NODE#g" \
    "$REPO/systemd/research-scout.service" > "$UNIT_DIR/research-scout.service"
  cp "$REPO/systemd/research-scout.timer" "$UNIT_DIR/research-scout.timer"
  systemctl --user daemon-reload
  systemctl --user enable --now research-scout.timer
  echo "Installed and started research-scout.timer (hourly due-check)"
fi

cat <<EOF

Next steps:
  1. npm install
  2. cp .env.example .env && edit it
  3. cp config/topics.example.yaml config/topics.yaml && edit it
  4. research-scout doctor
  5. Restart opencode so it picks up the new agent, skill, and command.
     Then use /research-scout "your keywords" --since 14d

Ensure $BIN_DIR is on your PATH.
EOF
