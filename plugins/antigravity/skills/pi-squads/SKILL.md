---
name: pi-squads
description: Assemble, check status, park, regroup, add, or retire named teams of AI experts from Antigravity using pi-squads state files and pi-comms MCP tools.
---

# Manage Squads from Antigravity (`pi-squads` + `pi-comms`)

`pi-squads` keeps squad rosters, shared charters, and expert briefs privately under `~/.pi-squads/` (never dirtying the user's Git repo or SharePoint/cloud-synced working folder). **This live Antigravity boss session always calls `pi-comms` MCP tools directly** so fresh-spawn auto-approval and broker consent stay intact.

## Finding the `pi-squads` CLI
Use `pi-squads` if it is on `$PATH`. Otherwise, run the CLI bundled inside the installed plugin (or repo) relative to this loaded `SKILL.md`:
- Installed plugin (`pi-squads install-agy`): `node "<dir-of-this-SKILL.md>/../../bin/pi-squads.mjs"`
- Direct repo checkout symlink: `node "<dir-of-this-SKILL.md>/../../../../bin/pi-squads.mjs"`

Always pass `--cwd "<target-workspace>"` when running commands if the shell working directory differs from the user's project folder.

## Prerequisites & Core Rules
1. **MCP Server:** `pi-comms` MCP tools live under `ServerName: "pi-comms_pi-comms"` (`call_mcp_tool`) and require `pi-comms >= 0.5.0` for `comms_pi`.
2. **Ensure broker connection:** Check `comms_status`. If `enabled: true` and `hasLiveCreds: false`, run its `bootstrapCommand` via `run_command`; if `enabled: false`, ask the user to run `/pi-comms:comms-connect`.
3. **Never spawn peers out-of-band.** Use `pi-squads ... --json` only for files and manifests; use `pi-comms` MCP tools (`comms_pi`, or `comms_peer` once available) to spawn/wake/stop and `comms_message` / `comms_ask` to brief experts.
4. **Runtime check (`pi-comms` v0.5.0 boundary):** In `pi-comms` v0.5.0, Antigravity's `comms_pi` spawns Pi (`pi`) peers only. If a requested seat defaults to `runtime: "agy"` and no `comms_peer` / `comms_agy` MCP tool is available yet, inform the user upfront before spawning (offer `--runtime pi` to run all seats on Pi today, or coordinate via a Pi boss).
5. **Never silently adopt an unexpected `already_online` peer.** Pause and confirm with the user before binding or re-spawning with `fresh: true`.
6. **Main owns `CHARTER.md`.** Update `CHARTER.md` with verified decisions and before parking a squad.

## Workflows

### 1. Assemble a squad
1. Prepare the squad files and launch plan:
   ```sh
   pi-squads prepare <squad> <expert...> [--formation <name>] [--goal "<goal>"] [--runtime pi] --cwd "<workspace>" --json
   ```
2. For each seat in `spawnSpecs`, call `comms_pi` (or `comms_peer`):
   ```json
   { "action": "spawn", "name": "<spec.peerName>", "cwd": "<spec.cwd>", "model": "<spec.model>" }
   ```
3. Extract the exact returned peer UUID and record it:
   ```sh
   pi-squads bind <squad> --role <role> --peer-id <uuid> --cwd "<workspace>" --json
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
1. Run `pi-squads status <squad> --cwd "<workspace>" --json`.
2. Reconcile saved `peerId`s against `comms_peers` and `comms_pi({ "action": "list" })`.

### 3. Park (end of session)
1. Update `CHARTER.md` with verified decisions, progress, and next steps.
2. Run `pi-squads park <squad> --note "<summary>" --cwd "<workspace>" --json`.
3. Stop each seat in `seatsToStop` via `comms_pi({ "action": "stop", "target": "<peerId>" })`.

### 4. Regroup (days later)
1. Run `pi-squads regroup <squad> [--focus "<today's focus>"] --cwd "<workspace>" --json`.
2. Wake each seat in `seatsToWake` via `comms_pi({ "action": "wake", "target": "<peerId>" })`.
   *(If `wake` fails with `TRANSCRIPT_NOT_FOUND` and the user approves replacing the seat with `fresh: true`, run `pi-squads bind` with the new exact UUID.)*
3. Confirm live peer IDs match saved seats, then send each seat its `reminderText` via `comms_message`:
   ```json
   { "to": "<peerId>", "subject": "Squad <squad> regroup", "text": "<reminderText>" }
   ```
4. If `pendingSeats` is non-empty, ask the user whether to spawn and bind them too.

### 5. Add or retire a seat
- **Add:** `pi-squads add <squad> <expert> [--role <alias>] [--runtime pi] --cwd "<workspace>" --json` → `comms_pi` spawn → `bind` → `comms_message` with `subject` and `kickoffText`.
- **Retire:** `pi-squads retire <squad> --role <role> [--reason "<why>"] --cwd "<workspace>" --json` → if `stopTarget` is non-null, call `comms_pi({ "action": "stop", "target": "<stopTarget.peerId>" })`.
