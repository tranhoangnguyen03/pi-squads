---
name: pi-squads
description: Assemble, check status, park, regroup, add, or retire named teams of AI experts from Antigravity using pi-squads state files and pi-comms MCP tools.
---

# Manage Squads from Antigravity (`pi-squads` + `pi-comms`)

`pi-squads` keeps squad rosters, shared charters, and expert briefs privately under `~/.pi-squads/` (never dirtying the user's Git repo or SharePoint/cloud-synced working folder). **This live Antigravity boss session always calls `pi-comms` MCP tools directly** so fresh-spawn auto-approval and broker consent stay intact.

## Finding the `pi-squads` CLI
Use `pi-squads` if it is on `$PATH`. Otherwise, try these bundled paths relative to this loaded `SKILL.md` in order:
1. Installed plugin (`pi-squads install-agy`): `node "<dir-of-this-SKILL.md>/../../bin/pi-squads.mjs"`
2. If that file does not exist (direct repo checkout symlink): `node "<dir-of-this-SKILL.md>/../../../../bin/pi-squads.mjs"`

Always pass `--cwd "<target-workspace>"` if the shell working directory differs from the user's project folder. Run `pi-squads` mutations one at a time (or use batch `bind`).

## Prerequisites & Core Rules
1. **MCP Server & tool preflight:** Before calling `prepare`, verify `comms_pi`, `comms_peers`, `comms_message`, `comms_ask`, and `comms_status` are available under `ServerName: "pi-comms_pi-comms"` (`pi-comms >= 0.5.0`).
2. **Ensure live broker connection:** Call `comms_status`. If `enabled: false`, ask the user to run `/pi-comms:comms-connect`. If `enabled: true` and `hasLiveCreds: false`, run its `bootstrapCommand` via `run_command`. Always re-check `comms_status` and confirm `connected: true` before spawning (do not proceed if `connected: false`).
3. **Never spawn peers out-of-band.** Use `pi-squads ... --json` only for files and manifests; use `comms_pi` to spawn/wake/stop and `comms_message` / `comms_ask` to brief experts.
4. **v0.5.0 runtime scope:** Antigravity's `comms_pi` spawns Pi (`pi`) peers only. Pass `--runtime pi` on `prepare` and `add` when leading from Antigravity (if the user wants `agy` peers, lead from Pi or wait for `pi-comms` v0.6.0).
5. **Never silently adopt an unexpected `already_online` peer.** Pause and confirm with the user before binding or re-spawning with `fresh: true`.
6. **Main owns `CHARTER.md`.** Update `CHARTER.md` with verified decisions and before parking a squad.

## Workflows

### 1. Assemble a squad
1. Prepare the squad files and launch plan (pass `--runtime pi` under v0.5.0; `--dry-run` previews without writing):
   ```sh
   pi-squads prepare <squad> <expert...> [--formation <name>] [--goal "<goal>"] --runtime pi --cwd "<workspace>" --json
   ```
2. For each seat in `spawnSpecs`, call `comms_pi` (**omit `model` if `spec.model` is not set**):
   ```json
   { "action": "spawn", "name": "<spec.peerName>", "cwd": "<spec.cwd>" }
   ```
3. Record all exact returned peer UUIDs in one batch call:
   ```sh
   pi-squads bind <squad> <role1>=<uuid1> <role2>=<uuid2> --cwd "<workspace>" --json
   ```
4. Brief each bound seat using its `kickoffText` (`subject` is required on new exchanges):
   - Async `comms_message`: `{ "to": "<peerId>", "subject": "Squad <squad> kickoff", "text": "<kickoffText>" }`
   - Or wait for 1-line readiness acks via `comms_ask`:
     ```json
     {
       "requests": [{ "to": "<peerId>", "subject": "Squad <squad> kickoff", "text": "<kickoffText>" }],
       "timeoutSeconds": 60
     }
     ```

### 2. Status
1. Run `pi-squads status <squad> --cwd "<workspace>" --json` (also returns `kickoffText` per seat).
2. Reconcile saved `peerId`s against `comms_peers` and `comms_pi({ "action": "list" })`.

### 3. Park (end of session)
1. Update `CHARTER.md` with verified decisions, progress, and next steps.
2. Run `pi-squads park <squad> --note "<summary>" --cwd "<workspace>" --json`.
3. Stop each `pi` seat in `seatsToStop` via `comms_pi({ "action": "stop", "target": "<peerId>" })` (`PEER_NOT_FOUND` means already closed; if any seat has `runtime === "agy"`, tell the user to stop it from a Pi boss).

### 4. Regroup (days later)
1. Run `pi-squads regroup <squad> [--focus "<today's focus>"] --cwd "<workspace>" --json`.
2. Check each seat's `runtime` before waking. Wake each `pi` seat in `seatsToWake` via `comms_pi({ "action": "wake", "target": "<peerId>" })`.
   - If `wake` fails with `TRANSCRIPT_NOT_FOUND` and the user approves replacing the seat, call `comms_pi({ "action": "spawn", "name": "<seat.peerName>", "cwd": "<seat.cwd>", "fresh": true })` (include `"model": "<seat.model>"` only when `seat.model` is present) and run `pi-squads bind <squad> <role>=<newUuid>`.
   - If you are in a **new** Antigravity session (not the original one that spawned the squad), check approval via `comms_peers` before messaging.
3. Confirm live peer IDs match saved seats, then send each seat its `reminderText` via `comms_message`:
   ```json
   { "to": "<peerId>", "subject": "Squad <squad> regroup", "text": "<reminderText>" }
   ```
4. If `pendingSeats` is non-empty, ask the user whether to spawn, `bind`, and brief them via `comms_message` using each seat's `kickoffText`.

### 5. Add or retire a seat
- **Add:** `pi-squads add <squad> <expert> [--role <alias>] --runtime pi --cwd "<workspace>" --json` → `comms_pi` spawn → `bind` → `comms_message` with `subject` and `kickoffText`.
- **Retire:** `pi-squads retire <squad> --role <role> [--reason "<why>"] --cwd "<workspace>" --json` → if `stopTarget` is non-null and `stopTarget.runtime === "pi"`, call `comms_pi({ "action": "stop", "target": "<stopTarget.peerId>" })` (if `stopTarget.runtime === "agy"`, tell the user to stop it from a Pi boss).
