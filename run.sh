#!/usr/bin/env bash
# GreenHouse Mobile Agent - chạy trên máy cá nhân (macOS/Linux).
#   ./run.sh            = all: setup -> check -> start   (cứ chạy cái này)
#   ./run.sh setup      cài thư viện, tạo .env + config, dò Claude, cài Chromium, hỏi token Telegram
#   ./run.sh check      kiểm tra mọi thứ (Node, SSH 3 repo, Claude Pro, Telegram, cấu hình)
#   ./run.sh start      chạy agent ở foreground (Ctrl+C để dừng)
#   ./run.sh bg|stop    chạy nền / dừng        ./run.sh logs   xem log dễ đọc    ./run.sh status
#   ./run.sh telegram   tìm TELEGRAM_CHAT_ID và lưu vào .env
#   ./run.sh try        chạy THỬ 1 job thật trên commit mới nhất của BE+FE (dry_run, không đẩy gì; tốn một ít hạn mức Claude)
set -uo pipefail
cd "$(dirname "$0")"

if [ -t 1 ]; then G=$'\033[32m'; R=$'\033[31m'; Y=$'\033[33m'; B=$'\033[1m'; N=$'\033[0m'; else G=; R=; Y=; B=; N=; fi
ok()   { echo "  ${G}✔${N} $*"; }
bad()  { echo "  ${R}✘${N} $*"; FAILED=1; }
warn() { echo "  ${Y}!${N} $*"; }
say()  { echo; echo "${B}$*${N}"; }
FAILED=0

AGENT_CONFIG="${AGENT_CONFIG:-config/agent.config.yaml}"; export AGENT_CONFIG
# Nạp .env nhưng biến ĐÃ có trong môi trường thì thắng (vd: AGENT_TELEGRAM=0 ./run.sh start).
load_env() {
  [ -f .env ] || return 0
  local line key
  while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || continue
    key="${line%%=*}"
    [ -n "${!key+x}" ] && continue
    eval "export $line"
  done < .env
}
agent() { npm run -s agent -- "$@"; }

# Ghi KEY=VALUE vào .env (thay dòng cũ; thêm nếu chưa có). Không đưa giá trị lên dòng lệnh của người khác.
set_env() {
  KEY="$1" VAL="$2" node -e '
    const fs=require("fs"); const {KEY,VAL}=process.env;
    const q=/^[A-Za-z0-9_.\/:@+,=-]*$/.test(VAL)?VAL:`"${VAL.replace(/(["\\$`])/g,"\\$1")}"`;
    const lines=fs.existsSync(".env")?fs.readFileSync(".env","utf8").split("\n"):[];
    let hit=false; const out=lines.map(l=>{ if(new RegExp("^"+KEY+"=").test(l)){hit=true;return KEY+"="+q;} return l; });
    if(!hit) out.push(KEY+"="+q);
    fs.writeFileSync(".env", out.join("\n").replace(/\n*$/,"\n"), {mode:0o600});'
}
get_env() { ( set +u; load_env; eval "printf '%s' \"\${$1:-}\"" ); }
ask_secret() { # $1 KEY  $2 gợi ý
  [ -t 0 ] || return 0
  [ -n "$(get_env "$1")" ] && return 0
  local v; read -r -s -p "  $2 (Enter để bỏ qua): " v; echo
  [ -n "$v" ] && set_env "$1" "$v" && ok "đã lưu $1 vào .env (quyền 600)"
}

node_ok() { node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' 2>/dev/null; }

find_claude() {
  local p; p="$(get_env CLAUDE_CLI_PATH)"
  if [ -n "$p" ] && [ -x "$p" ]; then echo "$p"; return; fi
  if command -v claude >/dev/null 2>&1; then command -v claude; return; fi
  ls -d "$HOME"/.vscode/extensions/anthropic.claude-code-*/resources/native-binary/claude 2>/dev/null | sort -V | tail -1
}

cmd_setup() {
  say "1/5 Kiểm tra công cụ"
  node_ok && ok "Node $(node -v) (cần ≥ 22.13)" || { bad "Cần Node ≥ 22.13 (hiện: $(node -v 2>/dev/null || echo không có)). Cài bằng nvm: nvm install 22"; return; }
  for c in git ssh npm; do command -v "$c" >/dev/null && ok "$c" || bad "thiếu $c"; done
  [ "$FAILED" = 1 ] && return

  say "2/5 Thư viện"
  if [ ! -d node_modules ]; then npm ci --no-audit --no-fund >/dev/null 2>&1 && ok "npm ci xong" || { bad "npm ci lỗi: chạy 'npm ci' để xem chi tiết"; return; }; else ok "node_modules đã có"; fi
  if [ "${SKIP_CHROMIUM:-0}" = 1 ]; then warn "bỏ qua cài Chromium (SKIP_CHROMIUM=1): sẽ không chụp được ảnh giao diện"
  elif compgen -G "$HOME/Library/Caches/ms-playwright/chromium-*" >/dev/null || compgen -G "$HOME/.cache/ms-playwright/chromium-*" >/dev/null; then ok "Chromium (Playwright) đã có"
  else echo "  đang tải Chromium (~150 MB, dùng để chụp ảnh giao diện)..."; npx playwright-core install chromium >/dev/null 2>&1 && ok "đã cài Chromium" || warn "không cài được Chromium: vẫn chạy được, chỉ thiếu ảnh giao diện"; fi

  say "3/5 Tệp cấu hình"
  if [ ! -f .env ]; then cp .env.example .env; chmod 600 .env; set_env AGENT_POLL 1; set_env AGENT_WORKER 1; set_env AGENT_DRY_RUN 1; ok "đã tạo .env (chế độ máy cá nhân: poll=1, worker=1, dry_run=1)"; else ok ".env đã có (giữ nguyên)"; fi
  if [ ! -f "$AGENT_CONFIG" ]; then cp config/agent.config.example.yaml "$AGENT_CONFIG"; ok "đã tạo $AGENT_CONFIG"; else ok "$AGENT_CONFIG đã có (giữ nguyên)"; fi

  say "4/5 Claude Code (gói Pro)"
  local cl; cl="$(find_claude)"
  if [ -z "$cl" ]; then bad "Không tìm thấy 'claude'. Cài: npm install -g @anthropic-ai/claude-code   (hoặc mở VS Code có extension Claude Code)"
  else set_env CLAUDE_CLI_PATH "$cl"; ok "claude: $cl"; fi

  say "5/5 Telegram"
  if [ -n "$(get_env TELEGRAM_BOT_TOKEN)" ]; then ok "đã có TELEGRAM_BOT_TOKEN"
  else
    echo "  Tạo bot: mở Telegram -> @BotFather -> /newbot -> làm theo -> copy token."
    ask_secret TELEGRAM_BOT_TOKEN "Dán Telegram bot token"
  fi
  if [ -n "$(get_env TELEGRAM_BOT_TOKEN)" ] && [ -z "$(get_env TELEGRAM_CHAT_ID)" ]; then warn "Chưa có TELEGRAM_CHAT_ID: thêm bot vào group, gửi 1 tin vào group, rồi chạy: ./run.sh telegram"; fi
}

cmd_check() {
  FAILED=0; load_env
  say "Kiểm tra"
  node_ok && ok "Node $(node -v)" || bad "Node phải ≥ 22.13"
  [ -f .env ] && ok ".env" || bad "chưa có .env: chạy ./run.sh setup"
  [ -f "$AGENT_CONFIG" ] && ok "$AGENT_CONFIG" || bad "chưa có $AGENT_CONFIG: chạy ./run.sh setup"
  [ "$FAILED" = 1 ] && return

  for url in $(grep -o 'git@github.com:[A-Za-z0-9_./-]*\.git' "$AGENT_CONFIG" | sort -u); do
    if git ls-remote --exit-code "$url" HEAD >/dev/null 2>&1; then ok "SSH đọc được $url"; else bad "SSH KHÔNG đọc được $url (kiểm tra khóa SSH đã thêm vào GitHub: ssh -T git@github.com)"; fi
  done

  local out; out="$(agent claude-status 2>&1)"; local rc=$?
  if [ $rc -eq 0 ]; then ok "Claude đã đăng nhập: $(echo "$out" | tr -d '\n ' | grep -o '"subscriptionType":"[a-z]*"' | cut -d'"' -f4) (hết hạn đăng nhập: $(echo "$out" | grep -o '"loginExpiresAt": *"[^"]*"' | cut -d'"' -f4))"
  else bad "Claude CHƯA đăng nhập hoặc không tìm thấy CLI. Chạy:  \"$(find_claude)\" auth login   rồi ./run.sh check"; fi
  [ -n "$(get_env ANTHROPIC_API_KEY)" ] && [ "$(get_env CLAUDE_AUTH_MODE)" != api_key ] && warn "ANTHROPIC_API_KEY đang đặt: sẽ bị bỏ qua (dùng gói thuê bao). Nên xóa khỏi .env"

  if [ "$(get_env AGENT_TELEGRAM)" = 0 ]; then warn "Telegram đang TẮT (AGENT_TELEGRAM=0)"
  elif [ -z "$(get_env TELEGRAM_BOT_TOKEN)" ] || [ -z "$(get_env TELEGRAM_CHAT_ID)" ]; then bad "Thiếu TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID (chạy ./run.sh setup rồi ./run.sh telegram, hoặc đặt AGENT_TELEGRAM=0 để tắt)"
  elif agent test-telegram >/dev/null 2>&1; then ok "Telegram: đã gửi tin thử vào group (kiểm tra điện thoại)"; else bad "Gửi Telegram lỗi: chạy './run.sh telegram' để xem bot thấy group nào"; fi

  agent config check >/dev/null 2>&1 && ok "Cấu hình hợp lệ" || { bad "Cấu hình chưa hợp lệ:"; agent config check 2>&1 | sed 's/^/      /'; }
  echo
  echo "  chế độ: poll=$(get_env AGENT_POLL) worker=$(get_env AGENT_WORKER) dry_run=$(get_env AGENT_DRY_RUN) (dry_run=1: không đẩy nhánh/không tạo PR)"
  [ "$FAILED" = 0 ] && echo "  ${G}${B}Sẵn sàng.${N}" || echo "  ${R}${B}Còn lỗi ở trên.${N}"
}

pretty() { node -e '
  const rl=require("readline").createInterface({input:process.stdin});
  const c={info:"\x1b[36m",warn:"\x1b[33m",error:"\x1b[31m",debug:"\x1b[90m"};
  rl.on("line",l=>{ try{const j=JSON.parse(l);const {ts,level,msg,...r}=j;
    const t=new Date(ts).toLocaleTimeString("vi-VN",{hour12:false});
    const extra=Object.keys(r).length?" "+JSON.stringify(r).slice(0,300):"";
    console.log(`${t} ${c[level]||""}${String(level).padEnd(5)}\x1b[0m ${msg}${extra}`);}catch{console.log(l)} });'; }

start_cmd() { npm run -s build >/dev/null 2>&1 || { echo "build lỗi: chạy 'npm run build'"; return 1; }; load_env; mkdir -p data/logs; }

cmd_start() {
  load_env
  agent config check >/dev/null 2>&1 || { echo "${R}Cấu hình chưa hợp lệ${N}. Chạy ./run.sh check"; return 1; }
  start_cmd || return 1
  echo "${B}Agent đang chạy${N} (Ctrl+C để dừng). poll=$AGENT_POLL worker=$AGENT_WORKER dry_run=$AGENT_DRY_RUN. Hãy push 1 commit lên main của BE/FE rồi xem log/Telegram."
  exec node dist/main.js 2>&1 | pretty
}

cmd_bg() {
  load_env; start_cmd || return 1
  if [ -f data/agent.pid ] && kill -0 "$(cat data/agent.pid)" 2>/dev/null; then echo "Đã chạy nền (pid $(cat data/agent.pid))."; return; fi
  nohup node dist/main.js >> data/logs/agent.out 2>&1 &
  echo $! > data/agent.pid; sleep 2
  kill -0 "$(cat data/agent.pid)" 2>/dev/null && echo "${G}Đã chạy nền${N} (pid $(cat data/agent.pid)). Xem log: ./run.sh logs   Dừng: ./run.sh stop" || echo "${R}Không khởi động được${N}: xem data/logs/agent.out"
}
cmd_stop() { if [ -f data/agent.pid ] && kill -0 "$(cat data/agent.pid)" 2>/dev/null; then kill "$(cat data/agent.pid)" && rm -f data/agent.pid && echo "Đã dừng."; else echo "Agent không chạy nền."; rm -f data/agent.pid; fi; }
cmd_logs() { mkdir -p data/logs; touch data/logs/agent.out; tail -n 40 -f data/logs/agent.out | pretty; }
cmd_status() {
  load_env
  curl -fsS "http://127.0.0.1:${PORT:-8787}/healthz" 2>/dev/null | P="${PORT:-8787}" node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.stringify(JSON.parse(s),null,2))}catch{console.log("Agent không phản hồi trên cổng "+process.env.P+" (chưa chạy?)")}})'
  echo; agent jobs 2>/dev/null | head -8
}

cmd_telegram() {
  load_env
  [ -n "${TELEGRAM_BOT_TOKEN:-}" ] || { ask_secret TELEGRAM_BOT_TOKEN "Dán Telegram bot token"; load_env; }
  [ -n "${TELEGRAM_BOT_TOKEN:-}" ] || { echo "Chưa có token."; return 1; }
  agent telegram-chats || return 1
  if [ -t 0 ]; then local id; read -r -p "  Nhập chat id của group để lưu vào .env (Enter để bỏ qua): " id
    if [[ "$id" =~ ^-?[0-9]+$ ]]; then set_env TELEGRAM_CHAT_ID "$id"; ok "đã lưu TELEGRAM_CHAT_ID"; load_env; agent test-telegram >/dev/null 2>&1 && ok "đã gửi tin thử, kiểm tra Telegram" || bad "gửi thử lỗi"; fi; fi
}

cmd_try() {
  load_env
  agent config check >/dev/null 2>&1 || { echo "${R}Cấu hình chưa hợp lệ${N}. Chạy ./run.sh check"; return 1; }
  echo "${B}Chạy thử 1 job thật${N} trên commit MỚI NHẤT của BE và FE. dry_run=1 (KHÔNG đẩy nhánh, KHÔNG tạo PR). Tốn một ít hạn mức Claude Pro, mất vài phút."
  if [ -t 0 ]; then read -r -p "  Tiếp tục? [y/N] " a; [ "$a" = y ] || [ "$a" = Y ] || return 0; fi
  export DATA_DIR="$PWD/data/try"; mkdir -p "$DATA_DIR"; [ -d data/memory ] && [ ! -d "$DATA_DIR/memory" ] && cp -R data/memory "$DATA_DIR/memory"
  AGENT_DRY_RUN=1 AGENT_WORKER=1 agent run --be last --fe last
}

case "${1:-all}" in
  all)      cmd_setup; [ "$FAILED" = 0 ] || exit 1; cmd_check; [ "$FAILED" = 0 ] || { echo; echo "Sửa các lỗi trên rồi chạy lại ./run.sh"; exit 1; }; cmd_start ;;
  setup)    cmd_setup ;;
  check)    cmd_check; exit "$FAILED" ;;
  start)    cmd_start ;;
  bg)       cmd_bg ;;
  stop)     cmd_stop ;;
  logs)     cmd_logs ;;
  status)   cmd_status ;;
  telegram) cmd_telegram ;;
  try)      cmd_try ;;
  *)        sed -n '2,11p' "$0"; exit 2 ;;
esac
