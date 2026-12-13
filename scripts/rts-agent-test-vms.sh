#!/usr/bin/env bash
#
# rts-agent-test-vms.sh -- start/stop the VirtualBox test VMs used for RTS
# agent software testing on this host (fedora.local).
#
# Manages: FedoraVM, Windows  (backend: systemd vbox-autostart@<vm>.service)
#
# Usage:
#   rts-agent-test-vms.sh [status]   show service + process state (default)
#   rts-agent-test-vms.sh enable     start now AND enable at boot
#   rts-agent-test-vms.sh disable    stop now AND disable at boot
#   rts-agent-test-vms.sh start      start now only (boot setting unchanged)
#   rts-agent-test-vms.sh stop       stop now only (boot setting unchanged)
#
# Needs sudo for systemctl (louis has NOPASSWD on this host).

set -u

VMS="FedoraVM Windows"
STOP_WAIT_SECS=180
START_WAIT_SECS=90

usage() {
    grep '^#' "$0" | sed 's/^# \{0,1\}//'
}

vm_pids() {
    # PIDs of the headless VirtualBox process for one VM (empty when stopped)
    pgrep -f "VBoxHeadless --comment $1 " 2>/dev/null || true
}

svc_state() {
    systemctl "$1" "vbox-autostart@$2.service" 2>/dev/null || true
}

do_status() {
    local vm pids active boot
    for vm in $VMS; do
        pids=$(vm_pids "$vm")
        active=$(svc_state is-active "$vm")
        boot=$(svc_state is-enabled "$vm")
        if [ -n "$pids" ]; then
            echo "$vm: RUNNING (pid $pids) | service: $active | boot: $boot"
        else
            echo "$vm: stopped | service: $active | boot: $boot"
        fi
    done
}

wait_for_stop() {
    local waited=0 vm alive
    while [ "$waited" -lt "$STOP_WAIT_SECS" ]; do
        alive=""
        for vm in $VMS; do
            if [ -n "$(vm_pids "$vm")" ]; then
                alive="$alive $vm"
            fi
        done
        if [ -z "$alive" ]; then
            return 0
        fi
        sleep 5
        waited=$((waited + 5))
    done
    return 1
}

force_stop_vm() {
    local vm=$1 pids pid
    pids=$(vm_pids "$vm")
    [ -z "$pids" ] && return 0
    echo "$vm still running after ${STOP_WAIT_SECS}s, forcing power off..."
    timeout 30 VBoxManage controlvm "$vm" poweroff >/dev/null 2>&1 || true
    sleep 5
    pids=$(vm_pids "$vm")
    for pid in $pids; do
        if kill -0 "$pid" 2>/dev/null; then
            echo "$vm (pid $pid) did not power off, killing..."
            kill "$pid" 2>/dev/null || true
            sleep 5
            if kill -0 "$pid" 2>/dev/null; then
                kill -9 "$pid" 2>/dev/null || true
            fi
        fi
    done
}

do_stop() {
    # Best-effort graceful ACPI shutdown first (VBoxManage may not be able
    # to reach the autostart-owned session; failure here is fine).
    local vm
    for vm in $VMS; do
        timeout 30 VBoxManage controlvm "$vm" acpipowerbutton >/dev/null 2>&1 || true
    done
    # NOTE: the Windows VM runs inside vbox-autostart@FedoraVM's cgroup
    # (both are children of one VBoxSVC), so stopping the FedoraVM service
    # stops both; the Windows unit is stopped too for completeness.
    sudo systemctl stop vbox-autostart@FedoraVM.service vbox-autostart@Windows.service
    if wait_for_stop; then
        echo "Both test VMs are stopped."
    else
        for vm in $VMS; do
            force_stop_vm "$vm"
        done
    fi
    do_status
}

do_start() {
    local vm waited alive
    sudo systemctl start vbox-autostart@FedoraVM.service vbox-autostart@Windows.service
    waited=0
    while [ "$waited" -lt "$START_WAIT_SECS" ]; do
        alive=""
        for vm in $VMS; do
            if [ -z "$(vm_pids "$vm")" ]; then
                alive="$alive $vm"
            fi
        done
        if [ -z "$alive" ]; then
            echo "Both test VMs are running."
            do_status
            return 0
        fi
        sleep 5
        waited=$((waited + 5))
    done
    echo "WARNING: still not running after ${START_WAIT_SECS}s:$alive"
    do_status
    return 1
}

case "${1-status}" in
    status) do_status ;;
    enable)
        sudo systemctl enable vbox-autostart@FedoraVM.service vbox-autostart@Windows.service
        do_start
        ;;
    disable)
        do_stop
        sudo systemctl disable vbox-autostart@FedoraVM.service vbox-autostart@Windows.service
        ;;
    start) do_start ;;
    stop) do_stop ;;
    -h|--help|help) usage; ;;
    *)
        echo "Unknown command: $1" >&2
        usage >&2
        exit 2
        ;;
esac
