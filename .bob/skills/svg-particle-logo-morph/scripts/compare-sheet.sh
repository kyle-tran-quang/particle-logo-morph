#!/usr/bin/env bash
# compare-sheet.sh — tile OUR frames over the REFERENCE frames at the same timestamps, for A/B review.
#
#   compare-sheet.sh <our.mp4 | our-frames-dir> <reference.mp4> [out.png] [t1 t2 ...]
#
# Default times are the 8 beats of the reference: hold, dissolving, 3D peak, 3D drift, folding,
# ring, reassembling, solid. Top row = reference, bottom row = ours.
set -euo pipefail
ours="${1:?our.mp4 or dir of t*.png}"; ref="${2:?reference.mp4}"; out="${3:-compare.png}"; shift 3 || true
times=("$@"); [ "${#times[@]}" -eq 0 ] && times=(0.20 0.85 1.50 1.90 2.15 2.50 3.30 4.40)
tmp="$(mktemp -d)"; i=0
for t in "${times[@]}"; do
  ffmpeg -v error -y -ss "$t" -i "$ref" -frames:v 1 -vf "scale=400:-1" "$tmp/a$i.png"
  if [ -d "$ours" ]; then f="$(printf '%s/t%.2f.png' "$ours" "$t")"; ffmpeg -v error -y -i "$f" -vf "scale=400:-1" "$tmp/b$i.png"
  else ffmpeg -v error -y -ss "$t" -i "$ours" -frames:v 1 -vf "scale=400:-1" "$tmp/b$i.png"; fi
  i=$((i+1))
done
ffmpeg -v error -y -framerate 1 -i "$tmp/a%d.png" -vf "tile=${#times[@]}x1" -frames:v 1 "$tmp/rowA.png"
ffmpeg -v error -y -framerate 1 -i "$tmp/b%d.png" -vf "tile=${#times[@]}x1" -frames:v 1 "$tmp/rowB.png"
ffmpeg -v error -y -i "$tmp/rowA.png" -i "$tmp/rowB.png" -filter_complex vstack "$out"
echo "  ✓ $out  (top = reference, bottom = ours)"
