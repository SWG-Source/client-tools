#!/usr/bin/env bash
# Retry drive.mjs only while the guarded software browser slot is busy (exit 75), every 60 s, max 60 min.
cd "$(dirname "$0")"
for i in $(seq 60); do
  out=$(timeout 600 node drive.mjs 2>&1); rc=$?
  if [ $rc -eq 0 ] || ! grep -q "software browser busy\|exitCode=75" <<<"$out"; then echo "$out" | cut -c1-2000; echo rc=$rc; exit $rc; fi
  sleep 60
done
echo "slot never free"; exit 75
