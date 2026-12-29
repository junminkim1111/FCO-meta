#!/bin/sh
# 구간 이름을 받아 4개씩 동시에 찍는다 (serve.sh가 떠 있어야 한다)
cd "$(dirname "$0")" && for n in "$@"; do case $n in menu|card|noiz|coach|coach2|coachline|home|posters*) echo "etc.mjs $n";; *) echo "squad.mjs $n";; esac; done | xargs -P4 -L1 node
