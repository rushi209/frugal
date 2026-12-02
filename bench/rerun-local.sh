#!/bin/bash
# Re-run of the local benchmarks on current models (exact IDs) with a pinned Claude Code.
set -u
D=/Users/hiru/frugal-bench-data; REPO=/Users/hiru/frugal; LOG=$D/rerun-logs; mkdir -p $LOG
export CLAUDE_BIN=$D/cc/node_modules/.bin/claude
export FRUGAL_CLI=$REPO/dist/cli.js
export CAVEMAN_PLUGIN_DIR=/Users/hiru/.claude/plugins/cache/caveman/caveman/c2ed24b3e5d4
log() { echo "$(date +%H:%M:%S) $*" >> $LOG/progress.log; }

mcpmark_stream() {
  local svc=$1; local tasks; tasks=$(grep "^$svc " $D/mcpmark-pilot.txt | cut -d' ' -f2-)
  cd $D/mcpmark
  for t in $tasks; do
    for mv in sonnet:baseline sonnet:frugal sonnet:caveman sonnet:frugal-caveman opus:baseline opus:frugal; do
      m=${mv%%:*}; v=${mv##*:}
      MCPMARK_VARIANT=$v MCPMARK_CC_MODEL=claude-$m-5-5 .venv/bin/python pipeline.py --mcp $svc --models cc-$m --agent claude-code \
        --tasks "$t" --exp-name "rerun-$m-$v" --k 1 >> $LOG/mcpmark-$svc.log 2>&1
      log "mcpmark $svc $t $m $v done"
    done
  done
}

ab() {
  cd $REPO
  for m in sonnet opus; do
    GITHUB_PERSONAL_ACCESS_TOKEN=$(gh auth token) node bench/ab.mjs --reps 3 --model claude-$m-5-5 --claude "$CLAUDE_BIN" --budget 4 >> $LOG/ab-$m.log 2>&1
    log "mcp-ab $m done"
  done
}

log "rerun-local start ($($CLAUDE_BIN --version))"
ab &
mcpmark_stream filesystem &
mcpmark_stream postgres &
wait
log "rerun-local done"
