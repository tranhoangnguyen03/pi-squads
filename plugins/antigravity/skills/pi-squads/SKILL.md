---
name: pi-squads
description: Assemble, inspect, park, regroup, add, or retire mixed-runtime teams of Pi and Antigravity experts from Antigravity using pi-squads state files and pi-comms comms_windows MCP tools.
---

# Manage Squads from Antigravity (`pi-squads` + `pi-comms`)

`pi-squads` keeps squad rosters, shared charters, and expert briefs privately under `~/.pi-squads/` (never dirtying the user's Git repo or SharePoint/cloud-synced working folder). **This live Antigravity boss session always calls `pi-comms` MCP tools directly** so fresh-spawn auto-approval and broker consent stay intact.

Users can also inspect their **Captain's View snapshot cards** anytime with **`/pi-squads:squads`** (or ask to see their squads, experts, windows, or plain-English guide).

## Antigravity UI Overlay — You Are the Interactive UI

Antigravity has no floating interactive modal API, so **this Main agent is the Captain's interactive cockpit**:
- **Never suggest Pi-only shortcuts** (do not tell an Antigravity user to press arrow keys, `c`, or use a Pi floating menu).
- **After showing any `/pi-squads:squads` snapshot card,** always follow up with 2–4 concrete next actions in plain English (for example: start a team, take over a leftover window, clean up leftovers, or run the 30-second starter test when empty).
- **Never ask twice before Take over or Clean up:** Preview what will move or close in one plain-English sentence, then invoke `comms_windows` (`takeover` or mutating `cleanup`) directly—Antigravity's native tool-approval prompt (`PreToolUse` `force_ask`) handles final confirmation.
- **Set turn-end timing expectations:** On Antigravity, incoming teammate replies arrive once Main finishes its current turn. Dispatch async work and finish your turn (letting the user know replies will arrive at turn-end) rather than polling or resending because a teammate looks quiet.
- **Compatibility & connection pre-check:** If `pi-squads admin windows` reports an outdated or missing `pi-comms` CLI, run `pi-squads doctor --cwd "<workspace>"` and relay the plain-English upgrade/fix steps directly. If `comms_status` reports `enabled: false`, invite the user to run `/pi-comms:comms-connect` once.

## Finding the `pi-squads` CLI
Use `pi-squads` if it is on `$PATH`. Otherwise, try these bundled paths relative to this loaded `SKILL.md` in order:
1. Installed plugin (`pi-squads install-agy`): `node "<dir-of-this-SKILL.md>/../../bin/pi-squads.mjs"`
2. If that file does not exist (direct repo checkout symlink): `node "<dir-of-this-SKILL.md>/../../../../bin/pi-squads.mjs"`

Always pass `--cwd "<target-workspace>"` if the shell working directory differs from the user's project folder. Run `pi-squads` mutations one at a time (or use batch `bind`).

## Prerequisites & Core Rules
1. **MCP Server & tool preflight:** Before calling `prepare`, verify `comms_windows`, `comms_peers`, `comms_message`, `comms_ask`, and `comms_status` are available under `ServerName: "pi-comms_pi-comms"` (`pi-comms >= 0.6.1`).
2. **Ensure live broker connection:** Call `comms_status`. If `enabled: false`, ask the user to run `/pi-comms:comms-connect`. If `enabled: true` and `hasLiveCreds: false`, run its `bootstrapCommand` via `run_command`. Always re-check `comms_status` and confirm `connected: true` before spawning (do not proceed if `connected: false`).
3. **Never spawn peers out-of-band.** Use `pi-squads ... --json` only for files and manifests; use `comms_windows` to spawn/list/wake/stop/takeover/cleanup both **Pi** and **Antigravity** windows, and `comms_message` / `comms_ask` to brief experts.
4. **Lineage safety & ownership:** Routine `comms_windows` actions (`list` default `scope:"mine"`, `wake`, `stop`, `stop all`) stay strictly inside this Main's own lineage so parallel squads never clash. Ownership implies chat approval (on spawn, takeover, and `/clear` carry-over) unless explicitly revoked.
5. **Full mixed-runtime support + structured outputs:** Pass each seat's `spec.runtime` (`"pi"` or `"agy"`) to `comms_windows`, and read exact returned UUIDs from `structuredContent.data.peer.id` (no fragile prose parsing).
6. **Never silently adopt an unexpected `already_online` peer.** Pause and confirm with the user before binding or re-spawning with `fresh: true`.
7. **Main owns `CHARTER.md`.** Update `CHARTER.md` with verified decisions and before parking a squad.

## Workflows

### 1. Show Captain's View, Experts, Formations, Guide, or 30-Second Starter Test
- Render snapshot cards: `pi-squads admin [squads|experts|windows|guide|all] --cwd "<workspace>"` (then add 2–4 plain-English next steps—never tell an Antigravity user to press Pi-only keys).
- Check setup & versions: `pi-squads doctor --cwd "<workspace>" --json`.
- **30-second first-teammate walkthrough** (when the user asks *"Walk me through opening one teammate, asking them to say hello and report their folder, then closing them cleanly"* or asks for a quick intro):
  1. Verify `pi-comms >= 0.6.1` (`pi-squads doctor`) and `comms_status` (`connected: true`; if `enabled: false`, ask them to run `/pi-comms:comms-connect` first).
  2. Spawn one named teammate (`comms_windows({ action: "spawn", name: "starter-helper", cwd: "<workspace>" })`) on an available runtime.
  3. Ask it via `comms_ask` (no edits) to reply with its name and current folder, and show the real reply to the user.
  4. Preview closing `starter-helper` only, call `comms_windows({ action: "stop", target: "<peerId>" })`, and confirm it closed cleanly.
- Or inspect structured data: `pi-squads experts --json`, `pi-squads formations --json`, `pi-squads guide --json`.
- Create a custom expert: `pi-squads create-expert <id> --title "<Title>" --runtime <pi|agy> --summary "<Summary>" --json`.

### 2. Assemble a squad
1. Prepare the squad files and launch plan (`--dry-run` previews without writing):
   ```sh
   pi-squads prepare <squad> <expert...> [--formation <name>] [--goal "<goal>"] [--runtime <pi|agy | role=pi|agy>] --cwd "<workspace>" --json
   ```
2. For each seat in `spawnSpecs`, call `comms_windows` (**include `"model": "<spec.model>"` only when `spec.model` is present**):
   ```json
   { "action": "spawn", "runtime": "<spec.runtime>", "name": "<spec.peerName>", "cwd": "<spec.cwd>" }
   ```
   Read the exact UUID from `structuredContent.data.peer.id`.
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

### 3. Status
1. Run `pi-squads status <squad> --cwd "<workspace>" --json` (also returns `kickoffText` per seat).
2. Reconcile saved `peerId`s against `comms_peers` and `comms_windows({ "action": "list" })`.

### 4. Park (end of session)
1. Update `CHARTER.md` with verified decisions, progress, and next steps.
2. Run `pi-squads park <squad> --note "<summary>" --cwd "<workspace>" --json`.
3. Stop each seat in `seatsToStop` via `comms_windows({ "action": "stop", "target": "<peerId>" })` (auto-detects Pi vs Antigravity; `PEER_NOT_FOUND` means already closed).

### 5. Regroup (days later)
1. Run `pi-squads regroup <squad> [--focus "<today's focus>"] --cwd "<workspace>" --json`.
2. Wake each seat in `seatsToWake` via `comms_windows({ "action": "wake", "target": "<peerId>" })` (works for both Pi and Antigravity seats).
   - If `wake` fails (e.g. `TRANSCRIPT_NOT_FOUND`) and the user approves replacing the seat, call `comms_windows({ "action": "spawn", "runtime": "<seat.runtime>", "name": "<seat.peerName>", "cwd": "<seat.cwd>", "fresh": true })` (include `"model": "<seat.model>"` only when `seat.model` is present) and run `pi-squads bind <squad> <role>=<newUuid>`.
   - If you are in a **new** Antigravity session (not the original one that spawned the squad) and `wake` returns `NOT_IN_LINEAGE`, call `comms_windows({ "action": "takeover", "targets": ["<peerId1>", ...] })` first — Antigravity will pop a single native human approval prompt, transfer ownership + chat approvals to this chat, and then `wake` will succeed cleanly.
3. Confirm live peer IDs match saved seats, then send each seat its `reminderText` via `comms_message`:
   ```json
   { "to": "<peerId>", "subject": "Squad <squad> regroup", "text": "<reminderText>" }
   ```
4. If `pendingSeats` is non-empty, ask the user whether to spawn, `bind`, and brief them via `comms_message` using each seat's `kickoffText`.

### 6. Take over a teammate/squad or Clean up leftovers
- **Take over** (*"Take over yesterday's checkout squad"* or *"Take over old-helper from Chat A"*): inspect read-only via `comms_windows({ "action": "list", "scope": "all" })` (and `pi-squads status <squad> --json` if a squad was named), explain what will move in plain English (no UUIDs needed from the user), then call `comms_windows({ "action": "takeover", ... })`. Antigravity prompts the user for final approval and grants chat approval automatically unless previously revoked.
- **Clean up** (*"Clean up leftover windows"*): call `comms_windows({ "action": "cleanup", "mode": "scan" })` first, explain what was found in plain English (confirming active teams and saved chat history won't be touched), ask which action they prefer (`close_orphans`, `takeover_orphans`, or `prune_only`), then invoke `comms_windows({ "action": "cleanup", "mode": "<chosen>" })` (which pops the final approval prompt).

### 7. Add or retire a seat
- **Add:** `pi-squads add <squad> <expert> [--role <alias>] [--runtime <pi|agy>] --cwd "<workspace>" --json` → `comms_windows` spawn → `bind` → `comms_message` with `subject` and `kickoffText`.
- **Retire:** `pi-squads retire <squad> --role <role> [--reason "<why>"] --cwd "<workspace>" --json` → if `stopTarget` is non-null, call `comms_windows({ "action": "stop", "target": "<stopTarget.peerId>" })`.
