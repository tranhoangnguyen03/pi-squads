---
name: pi-squads
description: Assemble, check status, park, regroup, add, or retire named teams of AI experts across Pi and Antigravity using pi-squads state files and pi-comms live peer tools.
---

# Manage Squads (`pi-squads` + `pi-comms`)

`pi-squads` keeps squad rosters, shared charters, and expert briefs privately under `~/.pi-squads/` (never dirtying the user's Git repo or SharePoint/cloud-synced working folder). **This live boss session always calls `pi-comms` tools directly** to open, wake, stop, and message windows—so fresh-spawn auto-approval and broker consent stay intact.

## Core Rules
1. **Never spawn peers out-of-band.** Use `pi-squads ... --json` only for files and manifests; use your own `pi-comms` tools (`comms_agy`, or `comms_peer` once available) for spawning/waking/stopping and `comms_message` / `comms_ask` for briefing.
2. **Runtime check (v0.5.0 boundary):** In `pi-comms` v0.5.0, Pi's `comms_agy` spawns Antigravity (`agy`) peers only. If a requested seat requires `runtime: "pi"` and no `comms_peer` / `comms_pi` tool is present in this Pi session, tell the user upfront before spawning (offer to switch the seat's runtime to `agy` via `--runtime <role>=agy` or run from an Antigravity boss).
3. **Never silently adopt an unexpected `already_online` peer.** If spawn returns `already_online`, confirm with the user before binding or re-spawning with `fresh: true`.
4. **Main owns `CHARTER.md`.** Update `CHARTER.md` with verified decisions and before parking a squad. Never duplicate full expert briefs into chat—always pass the file paths returned by `pi-squads`.

## Workflows

### 1. Assemble a squad
1. Inspect available experts/formations if needed: `pi-squads experts --json` / `pi-squads formations --json`.
2. Prepare the squad files and launch plan:
   ```sh
   pi-squads prepare <squad> <expert...> [--formation <name>] [--goal "<goal>"] [--runtime <role>=agy] --json
   ```
3. For each entry in `spawnSpecs`, spawn the window via your `pi-comms` tool using `name: peerName`, `cwd`, and optional `model`.
4. Immediately record each returned exact `peer.id`:
   ```sh
   pi-squads bind <squad> --role <role> --peer-id <uuid> --json
   ```
5. Send each bound seat its `kickoffText` via `comms_message({ to: "<peerId>", subject: "Squad <squad> kickoff", text: "<kickoffText>" })` (or `comms_ask` if waiting for 1-line acks). Report the ready squad to the user.

### 2. Status
1. Run `pi-squads status <squad> --json`.
2. Reconcile each saved `peerId` against live `comms_peers` (never treat `squad.json` alone as proof a window is online).

### 3. Park (end of session)
1. Update `CHARTER.md` with agreed decisions, current state, and open items.
2. Run `pi-squads park <squad> --note "<summary>" --json`.
3. Stop each entry in `seatsToStop` by exact `peerId` via your `pi-comms` stop tool.

### 4. Regroup (days later)
1. Run `pi-squads regroup <squad> [--focus "<today's focus>"] --json`.
2. Wake each entry in `seatsToWake` by exact `peerId` via your `pi-comms` wake tool.
3. Verify live peer IDs match saved seat bindings, then send each woken seat its `reminderText` via `comms_message`.

### 5. Add or retire a seat
- **Add:** `pi-squads add <squad> <expert> [--role <alias>] [--runtime agy] --json` → spawn → `bind` → send `kickoffText`.
- **Retire:** `pi-squads retire <squad> --role <role> [--reason "<why>"] --json` → stop `stopTarget.peerId` via `pi-comms` → update `CHARTER.md`.
