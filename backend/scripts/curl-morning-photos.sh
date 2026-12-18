#!/usr/bin/env bash
# 官网拉取晨检照片 — curl 说明（把变量换成真实值）。
# 先在生产库执行 database/add_morning_photos_api.sql，再重启 construction-api。
#
# 「早上」= 现场照片页的 Morning Check-in（photo_category=morning），
# 日期 = 曼谷日历日（缺省当天）。无照片时 HTTP 200、photos=[]，不会 500。

set -euo pipefail

API="${API:-https://winaii.com/api}"
JWT="${JWT:-}"                 # 管理员登录拿到的 JWT，只用于签发，不要给官网
PROJECT_ID="${PROJECT_ID:-10}" # 施工系统项目 id（Mira Villa 历史上是 10，以库为准）
READ_TOKEN="${READ_TOKEN:-}"   # 项目级只读 token，配给 mira
DATE="${DATE:-}"               # 可选 YYYY-MM-DD；空则当天（Asia/Bangkok）

echo "# 1) 管理员签发项目级只读 token（不要把业主 JWT 给官网）"
if [[ -n "$JWT" ]]; then
  curl -sS -X POST "$API/projects/$PROJECT_ID/read-tokens" \
    -H "Authorization: Bearer $JWT" \
    -H "Content-Type: application/json" \
    -d '{"scope":"morning_photos","label":"mira-website"}'
  echo
else
  echo "curl -sS -X POST \"$API/projects/$PROJECT_ID/read-tokens\" \\"
  echo "  -H \"Authorization: Bearer \$JWT\" -H \"Content-Type: application/json\" \\"
  echo "  -d '{\"scope\":\"morning_photos\",\"label\":\"mira-website\"}'"
fi

echo
echo "# 2) 官网每天拉当天早上照片（token 绑死一个 project_id，可不传项目 id）"
DATE_Q=""
if [[ -n "$DATE" ]]; then DATE_Q="?date=$DATE"; fi
if [[ -n "$READ_TOKEN" ]]; then
  curl -sS "$API/public/morning-photos$DATE_Q" \
    -H "Authorization: Bearer $READ_TOKEN"
  echo
  echo "# 或按项目 id 拉（token 必须属于该项目）"
  SEP="&"; [[ -z "$DATE_Q" ]] && SEP="?"
  curl -sS "$API/public/projects/$PROJECT_ID/morning-photos${DATE_Q}${SEP}token=$READ_TOKEN"
  echo
else
  echo "curl -sS \"$API/public/morning-photos\" -H \"Authorization: Bearer \$READ_TOKEN\""
  echo "curl -sS \"$API/public/projects/$PROJECT_ID/morning-photos?date=2026-12-18\" \\"
  echo "  -H \"Authorization: Bearer \$READ_TOKEN\""
fi

echo
echo "# 3) 无照片时的期望：{\"success\":true,\"photos\":[],\"count\":0,...}"
echo "# 4) 照片 URL 形如 https://winaii.com/uploads/<file>.jpg ，浏览器可直接打开，无鉴权、无过期。"
