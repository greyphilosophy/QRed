#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  MobileTrust) provider=universal-verify; label='Universal Verify'; data=(trust-list.json) ;;
  DotGov) provider=dotgov; label='CISA .gov'; data=(domains.json) ;;
  Fdic) provider=fdic; label='FDIC BankFind'; data=(domains.json) ;;
  Ror) provider=ror; label='Research Organization Registry'; data=(domains.json) ;;
  Crl) provider=crl; label='Mobile license signer revocations'; data=(lists.json) ;;
  Vci) provider=vci; label='VCI Directory'; data=(vci_snapshot.json vci_snapshot.sig) ;;
  *) echo "Unknown registry"; exit 1 ;;
esac

directory="frontend/src/registry/$provider"
git diff --cached --quiet || { echo "Unexpected staged changes"; exit 1; }
git add -- "${data[@]/#/$directory/}" "$directory/release.json"
if git diff --cached --quiet; then exit 0; fi
revision=$(node -e '
  const release = require("./" + process.argv[1] + "/release.json");
  const source = {Fdic: release.index, Ror: release.record, Crl: release.sha256, Vci: release.sha256, DotGov: release.commit, MobileTrust: release.version}[process.argv[2]];
  if (typeof source !== "string" || !source) throw new Error("Missing upstream revision");
  console.log(require("node:crypto").createHash("sha256").update(source).digest("hex").slice(0, 20));
' "$directory" "$1")
prefix="automation/registry-$provider-"
branch="$prefix$revision"
title="Review $label update ($revision)"

# Keep one review per source. Only signed CRL snapshots support per-issuer refreshes.
open=$(gh pr list --state open --base main --limit 100 --json headRefName,isCrossRepository,number \
  --jq '.[] | select(.isCrossRepository == false) | [.headRefName, .number] | @tsv')
if grep -q "^$prefix" <<< "$open"; then
  if [[ $provider == crl ]]; then
    pending=$(grep "^$prefix" <<< "$open")
    if [[ ! $pending =~ ^automation/registry-crl-[0-9a-f]{20}[[:blank:]]([0-9]+)$ ]]; then
      echo "::error::Ambiguous CRL review. Inspect the open proposals manually."
      exit 1
    fi
    number=${BASH_REMATCH[1]}
    gh auth setup-git
    node tools/ci/refreshPendingCrl.mjs "$number" >> "$GITHUB_STEP_SUMMARY"
    exit 0
  fi
  echo "A $label update is already under review." >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi
count=$(gh pr list --state all --base main --head "$branch" --json isCrossRepository \
  --jq '[.[] | select(.isCrossRepository == false)] | length')
if (( count > 0 )); then exit 0; fi

gh auth setup-git
echo "Review [$label changes](${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/compare/main...$branch)" >> "$GITHUB_STEP_SUMMARY"
ref="refs/heads/$branch"
remote=$(git ls-remote --refs origin "$ref")
if [[ -n "$remote" ]]; then
  git fetch --no-tags --depth=2 origin "$ref"
  parents=$(git show -s --format=%P FETCH_HEAD)
  tree=$(git rev-parse 'FETCH_HEAD^{tree}')
  base=$(git rev-parse HEAD)
  proposed=$(git write-tree)
  if [[ "$parents" != "$base" || "$tree" != "$proposed" ]]; then
    echo "::error::Existing $branch differs from the validated proposal or its base. Inspect it manually."
    exit 1
  fi
else
  git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' commit -m "$title"
  git push --force-with-lease="$ref:" origin "HEAD:$ref"
fi
if ! url=$(gh pr create --base main --head "$branch" --title "$title" \
  --body "Compare the proposed data and provenance with the public source. Review additions, removals, key rotations and dates. Approve CI if prompted and check the offline tests before merging. See docs/TRUSTED_ISSUERS.md."); then
  echo "::error::Could not open the review. Use the comparison in the job summary to open it manually."
  exit 1
fi
echo "Review [$label pull request]($url)" >> "$GITHUB_STEP_SUMMARY"
