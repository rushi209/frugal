#!/bin/bash
# Re-run Terminal-Bench 2.1 and SWE-bench Verified on current models with pinned Claude Code 2.1.334.
set -u
D=/Users/hiru/frugal-bench-data; REPO=/Users/hiru/frugal; LOG=$D/rerun-logs; mkdir -p $LOG
CC_VERSION=2.1.334
log() { echo "$(date +%H:%M:%S) $*" >> $LOG/progress.log; }

job() { # dataset_dir tasks_file model variant name [platform]
  local inc=(); while read -r t; do [ -n "$t" ] && inc+=(-i "$t"); done < "$2"
  local cls=BaselineClaudeCode; [ "$4" = frugal ] && cls=FrugalClaudeCode
  cd $REPO && DOCKER_DEFAULT_PLATFORM="${6:-}" PYTHONPATH=. harbor run -p "$1" "${inc[@]}" \
    -a bench.harbor.frugal_agent:$cls -m "anthropic/claude-$3-5-5" --ak version=$CC_VERSION \
    --env-file ~/.frugal-bench.env -n 2 --jobs-dir $D/jobs/$5 >> $LOG/harbor-$5.log 2>&1
  log "harbor $5 done"
}

docker images -q | sort -u > $LOG/images-before.txt
log "rerun-harbor start"
for mv in sonnet:baseline sonnet:frugal opus:baseline opus:frugal; do
  job $D/tb21/terminal-bench-2-1 $D/tb21-pilot.txt ${mv%%:*} ${mv##*:} "rerun-tb-${mv%%:*}-${mv##*:}"
done
docker images -q | sort -u | comm -13 $LOG/images-before.txt - > $LOG/images-tb.txt
xargs -r docker rmi -f < $LOG/images-tb.txt >> $LOG/docker-rmi.log 2>&1
log "removed $(wc -l < $LOG/images-tb.txt) Terminal-Bench images"
for mv in sonnet:baseline sonnet:frugal opus:baseline opus:frugal; do
  job $D/swev/swe-bench-verified $D/swev-pilot.txt ${mv%%:*} ${mv##*:} "rerun-swe-${mv%%:*}-${mv##*:}" linux/amd64
done
docker images -q | sort -u | comm -13 $LOG/images-before.txt - | xargs -r docker rmi -f >> $LOG/docker-rmi.log 2>&1
log "rerun-harbor done"
