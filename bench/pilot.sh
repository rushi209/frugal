#!/bin/bash
# Tier-1 pilot: Sonnet + Opus, with vs without frugal, on MCPMark (local), Terminal-Bench 2.1, SWE-bench Verified.
# Caveman variants (Sonnet) on MCPMark only. Do not rebuild dist/ while this runs (MCPMark hooks use it).
set -u
D=/Users/hiru/frugal-bench-data
REPO=/Users/hiru/frugal
LOG=$D/pilot-logs; mkdir -p $LOG
CC_VERSION=2.1.168
export FRUGAL_CLI=$REPO/dist/cli.js
export CAVEMAN_PLUGIN_DIR=/Users/hiru/.claude/plugins/cache/caveman/caveman/c2ed24b3e5d4
MODEL_ID_sonnet=anthropic/claude-sonnet-5-5
MODEL_ID_opus=anthropic/claude-opus-5-5

mcpmark_stream() { # $1 = filesystem|postgres
  local svc=$1; local tasks; tasks=$(grep "^$svc " $D/mcpmark-pilot.txt | cut -d' ' -f2-)
  cd $D/mcpmark
  for t in $tasks; do
    for mv in sonnet:baseline sonnet:frugal sonnet:caveman sonnet:frugal-caveman opus:baseline opus:frugal; do
      m=${mv%%:*}; v=${mv##*:}
      MCPMARK_VARIANT=$v MCPMARK_CC_MODEL=$m .venv/bin/python pipeline.py --mcp $svc --models cc-$m --agent claude-code \
        --tasks "$t" --exp-name "pilot-$m-$v" --k 1 >> $LOG/mcpmark-$svc.log 2>&1
      echo "$(date +%H:%M:%S) mcpmark $svc $t $m $v done" >> $LOG/progress.log
    done
  done
}

harbor_job() { # $1 dataset path, $2 task list file, $3 model, $4 variant, $5 concurrency, $6 job name
  local inc=(); while read -r t; do [ -n "$t" ] && inc+=(-i "$t"); done < "$2"
  local cls=BaselineClaudeCode; [ "$4" = frugal ] && cls=FrugalClaudeCode
  local mid_var=MODEL_ID_$3
  cd $REPO && PYTHONPATH=. harbor run -p "$1" "${inc[@]}" -a bench.harbor.frugal_agent:$cls -m "${!mid_var}" \
    --ak version=$CC_VERSION --env-file ~/.frugal-bench.env -n "$5" --jobs-dir $D/jobs/$6 >> $LOG/harbor-$6.log 2>&1
  echo "$(date +%H:%M:%S) harbor $6 done" >> $LOG/progress.log
}

docker images -q | sort -u > $LOG/images-before.txt
echo "$(date +%H:%M:%S) pilot start" >> $LOG/progress.log

mcpmark_stream filesystem &
mcpmark_stream postgres &

TB=$D/tb21/terminal-bench-2-1
for mv in sonnet:baseline sonnet:frugal opus:baseline opus:frugal; do
  harbor_job $TB $D/tb21-pilot.txt ${mv%%:*} ${mv##*:} 4 "tb-${mv%%:*}-${mv##*:}"
done
# free disk: remove only images pulled by the Terminal-Bench phase
docker images -q | sort -u | comm -13 $LOG/images-before.txt - > $LOG/images-tb.txt
xargs -r docker rmi -f < $LOG/images-tb.txt >> $LOG/docker-rmi.log 2>&1
echo "$(date +%H:%M:%S) removed $(wc -l < $LOG/images-tb.txt) Terminal-Bench images" >> $LOG/progress.log

SWE=$D/swev/swe-bench-verified
for mv in sonnet:baseline sonnet:frugal opus:baseline opus:frugal; do
  harbor_job $SWE $D/swev-pilot.txt ${mv%%:*} ${mv##*:} 3 "swe-${mv%%:*}-${mv##*:}"
done
docker images -q | sort -u | comm -13 $LOG/images-before.txt - | xargs -r docker rmi -f >> $LOG/docker-rmi.log 2>&1

wait
echo "$(date +%H:%M:%S) pilot done" >> $LOG/progress.log
