#!/usr/bin/env bash
# Run from the repository root (the folder containing package.json) after copying the zip over it.
set -euo pipefail
for p in github pothub-main wybuild wybuild-twa.yml tests/__pycache__ .github/wybuild/__pycache__ workflow/wybuild/__pycache__; do
  if [ -e "$p" ]; then git rm -r -q --cached --ignore-unmatch "$p" || true; rm -rf "$p"; echo "removed $p"; fi
done
git status --short | head -30
echo "Now: git add -A && git commit -m 'Remove stale duplicate trees' && git push"
