---
name: pi-squads
description: Assemble, check status, park, regroup, add, or retire named teams of AI experts from Antigravity using pi-squads state files and pi-comms MCP tools.
---

# Manage Squads from Antigravity (`pi-squads` + `pi-comms`)

`pi-squads` keeps squad rosters, shared charters, and expert briefs privately under `~/.pi-squads/` (never dirtying the user's Git repo or SharePoint/cloud-synced working folder). **This live Antigravity boss session always calls `pi-comms` MCP tools directly** so fresh-spawn auto-approval and broker consent stay intact.

## Prerequisites & Core Rules
1. Ensure this Antigravity session is connected to `pi-comms` (`/pi-comms:comms-connect` if `comms_status` is not connected).
2. **Never spawn peers out-of-band.** Use `pi-squads ... --json` (via `run_command`) only for files and manifests; use `pi-comms` MCP tools (`comms_pi`, or `comms_peer` once available) to spawn/wake/stop and `comms_message` / `comms_ask` to brief experts.
3. **Runtime check (v0.5.0 boundary):** In `pi-comms` v0.5.0, Antigravity's `comms_pi` spawns Pi (`pi`) peers only. If a requested seat defaults to `runtime: "agy"` and no `comms_peer` / `comms_agy` MCP tool is available yet, inform the user upfront (offer `--runtime <role>=pi` so all seats run on Pi today, or coordinate via a Pi boss).
4. **Never silently adopt an unexpected `already_online` peer.** Pause and confirm with the user before binding or re-spawning with `fresh: true`.
5. **Main owns `CHARTER.md`.** Update `CHARTER.md` with verified decisions and before parking a squad.

## Workflows

### 1. Assemble a squad
1. Run `pi-squads prepare <squad> <expert...> [--formation <name>] [--goal "<goal>"] [--runtime <role>=pi] --json`.
2. For each seat in `spawnSpecs`, call `comms_pi` (or `comms_peer`) with `{ action: "spawn", name: peerName, cwd, model? }`.
3. Extract the exact returned peer UUID and record it:
   ```sh
   pi-squads bind <squad> --role <role> --peer-id <uuid> --json
   ```
4. Send each seat its `kickoffText` via `comms_message` (to exact `peerId`) or `comms_ask` to collect 1-line readiness acks.

### 2. Status
1. Run `pi-squads status <squad> --json`.
2. Reconcile saved `peerId`s against `comms_peers` and `comms_pi({ action: "list" })`.

### 3. Park (end of session)
1. Update `CHARTER.md` with verified decisions, progress, and next steps.
2. Run `pi-squads park <squad> --note "<summary>" --json`.
3. Stop each seat in `seatsToStop` via `comms_pi({ action: "stop", target: "<peerId>" })`.

### 4. Regroup (days later)
1. Run `pi-squads regroup <squad> [--focus "<today's focus>"] --json`.
2. Wake each seat in `seatsToWake` via `comms_pi({ action: "wake", target: "<peerId>" })`.
3. Confirm live peer IDs match saved seats, then send each seat its `reminderText` via `comms_message`.

### 5. Add or retire a seat
- **Add:** `pi-squads add <squad> <expert> [--role <alias>] [--runtime pi] --json` → `comms_pi` spawn → `bind` → send `kickoffText`.
- **Retire:** `pi-squads retire <squad> --role <role> [--reason "<why>"] --json` → `comms_pi` stop `stopTarget.peerId` → update `CHARTER.md`.
