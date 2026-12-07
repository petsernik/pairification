#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Run on Toolforge as the tool account AFTER a successful public Git build.
# This helper never prints, sets or exports application secrets.
set -euo pipefail

usage() {
    cat <<'USAGE'
Usage:
  bash deploy.sh install --image EXACT_IMAGE
  bash deploy.sh update  --image EXACT_IMAGE
  bash deploy.sh status

EXACT_IMAGE is the short name copied from `toolforge jobs images` after a
successful build. No image name is guessed. Configure PAIRIFIER_API_SECRET
(at least 32 characters) through Toolforge Envvars before installing.

install: verify DB/config through a job, synchronize the engine once, install
         this project's two schedules, then load the webservice job.
update:  the same non-destructive DB initialization and schedules, then
         reload and restart the webservice job after a successful build.
status:  display current quotas and jobs (including the webservice); no writes.

Only pairification-maintain, pairification-scan and webservice job definitions
are changed. No database is dropped and no global jobs flush is run.
If migrating from the legacy webservice CLI, stop that service once before
installing the webservice job (see docs/TOOLFORGE.md).
USAGE
}

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

mode=''
image=''
while (($#)); do
    case "$1" in
        install|update|status)
            [[ -z "$mode" ]] || fail 'Specify only one operation.'
            mode=$1
            shift
            ;;
        --image)
            (($# >= 2)) || fail '--image requires a value.'
            image=$2
            shift 2
            ;;
        --help|-h)
            usage
            exit 0
            ;;
        *)
            fail "Unknown argument: $1"
            ;;
    esac
done

[[ -n "$mode" ]] || { usage; exit 2; }
command -v toolforge >/dev/null 2>&1 || fail 'toolforge CLI not found; run this helper on Toolforge.'
tool_user=$(id -un)
[[ "$tool_user" == tools.* ]] || fail 'Run `become YOUR_TOOL_NAME` first; deployment requires the tool account.'

if [[ "$mode" == status ]]; then
    toolforge jobs quota
    toolforge jobs list
    exit 0
fi

[[ -n "$image" ]] || fail 'Copy the exact built image name from `toolforge jobs images` and pass --image.'
[[ "$image" =~ ^[a-zA-Z0-9][a-zA-Z0-9./:_@+-]*$ ]] || fail 'Unsupported image name; pass the unmodified image identifier without spaces.'

toolforge jobs quota

# --wait can time out while the job remains running. Never translate an
# uncertain result into successful initialization or continue to publication.
# The program's final marker is checked in platform logs as well.
run_verified_job() {
    local process_type=$1
    local marker=$2
    local job_name=$3
    local run_output
    local log_output
    if ! run_output=$(toolforge jobs run "$job_name" \
        --image "$image" --command "$process_type" \
        --mount none --cpu 0.1 --mem 512Mi --retry 0 \
        --no-filelog --wait 600 2>&1); then
        printf '%s\n' "$run_output" >&2
        printf 'Initialization is not confirmed. It may still be running. Check:\n  toolforge jobs show %s\n  toolforge jobs logs %s\n' "$job_name" "$job_name" >&2
        return 1
    fi
    printf '%s\n' "$run_output"
    local attempt
    for ((attempt=1; attempt<=12; attempt++)); do
        if log_output=$(toolforge jobs logs "$job_name" 2>&1) &&
            [[ "$log_output" == *"$marker"* ]]; then
            printf 'Confirmed: %s\n' "$process_type"
            return 0
        fi
        if ((attempt < 12)); then
            printf 'Waiting for logs of %s (%d/12)...\n' "$job_name" "$attempt"
            sleep 5
        fi
    done
    printf 'Could not verify completion from logs. Check `toolforge jobs show %s` and `toolforge jobs logs %s`. No schedules or webservice were changed.\n' "$job_name" "$job_name" >&2
    return 1
}

stamp=$(date -u +%Y%m%d%H%M%S)
run_verified_job pf-init PAIRIFIER_INIT_OK "pairification-init-$stamp"
run_verified_job pf-bootstrap PAIRIFIER_MAINTAIN_OK "pairification-bootstrap-$stamp"

jobs_file=$(mktemp /tmp/pairification-jobs.XXXXXXXX.yaml)
trap 'rm -f "$jobs_file"' EXIT
cat >"$jobs_file" <<YAML
- name: pairification-maintain
  image: "$image"
  command: pf-maintain
  schedule: "@hourly"
  mount: none
  cpu: 0.1
  mem: 512Mi
  timeout: 600
  retry: 0
  no-filelog: true
  emails: none
- name: pairification-scan
  image: "$image"
  command: pf-scan
  schedule: "@daily"
  mount: all
  cpu: 0.5
  mem: 1Gi
  timeout: 45000
  retry: 0
  no-filelog: true
  emails: none
- name: webservice
  image: "$image"
  webservice: true
  command: web
  mount: none
  cpu: 250m
  mem: 512Mi
YAML

# Restrict each load explicitly to one known job; preserve unrelated jobs.
toolforge jobs load "$jobs_file" --job pairification-maintain
toolforge jobs load "$jobs_file" --job pairification-scan

# A legacy webservice and a webservice job cannot publish the same domain.
# Leave any legacy service untouched; the operator migrates it explicitly.
if ! toolforge jobs load "$jobs_file" --job webservice; then
    fail 'Could not load the webservice job. Inspect the error above. If a legacy webservice still owns the domain, follow the one-time migration in docs/TOOLFORGE.md.'
fi

# A load may leave an unchanged definition (e.g. an image tagged latest)
# running on the old image. Explicitly restart when updating.
if [[ "$mode" == update ]]; then
    toolforge jobs restart webservice
fi

toolforge jobs list
toolforge jobs show webservice
printf '%s\n' 'Deployment commands completed. Inspect the service URL and job logs; the first dump scan will run at its scheduled time.'
