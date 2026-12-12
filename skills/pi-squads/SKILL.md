---
name: pi-squads
description: Assemble, check status, park, regroup, add, or retire named teams of AI experts from Pi using pi-squads state files and pi-comms live peer tools.
---

# Manage Squads (`pi-squads` + `pi-comms`)

`pi-squads` keeps squad rosters, shared charters, and expert briefs privately under `~/.pi-squads/` (never dirtying the user's Git repo or SharePoint/cloud-synced working folder). **This live Pi boss session always calls `pi-comms` tools directly** to open, wake, stop, and message windows—so fresh-spawn auto-approval and broker consent stay intact.

## Finding the `pi-squads` CLI
Use `pi-squads` if it is on `$PATH`. Otherwise, run the bundled CLI relative to this loaded `SKILL.md` path:
```sh
node "<dir-of-this-SKILL.md>/../../bin/pi-squads.mjs" <command> ...
```
Always pass `--cwd "<target-workspace>"` if your shell's working directory differs from the user's project folder. Run `pi-squads` mutations one at a time (or use batch `bind`).

## Prerequisites & Core Rules
1. **Verify `pi-comms` tools exist before `prepare`:** Ensure `comms_agy`, `comms_peers`, `comms_message`, and `comms_ask` are loaded in this Pi session (install `pi-comms >= 0.5.0` and `/reload` if missing).
2. **Never spawn peers out-of-band.** Use `pi-squads ... --json` only for files and manifests; use `comms_agy` to spawn/wake/stop and `comms_message` / `comms_ask` to brief experts.
3. **v0.5.0 runtime scope:** Pi's `comms_agy` spawns Antigravity (`agy`) peers only. Pass `--runtime agy` on `prepare` and `add` when leading from Pi (if the user wants `pi` peers, lead from Antigravity or wait for `pi-comms` v0.6.0).
4. **Permissions note:** `comms_agy` spawns Antigravity windows in autonomous mode by default; pass `askPermissions: true` if the user wants interactive tool approval inside child windows.
5. **Never silently adopt an unexpected `already_online` peer.** Pause and confirm with the user before binding or re-spawning with `fresh: true`.
6. **Main owns `CHARTER.md`.** Update `CHARTER.md` with verified decisions and before parking a squad.

## Workflows

### 1. Assemble a squad
1. Inspect available experts/formations if needed: `pi-squads experts --json` / `pi-squads formations --json`.
2. Prepare the squad files and launch plan (pass `--runtime agy` under v0.5.0; `--dry-run` previews without writing):
   ```sh
   pi-squads prepare <squad> <expert...> [--formation <name>] [--goal "<goal>"] --runtime agy --cwd "<workspace>" --json
   ```
3. For each entry in `spawnSpecs`, spawn the window via `comms_agy` (**include `model` only when `spec.model` is present**):
   ```js
   comms_agy({ action: "spawn", name: spec.peerName, cwd: spec.cwd /*, model: spec.model */ })
   ```
4. Record all exact returned `peer.id` UUIDs in one batch call:
   ```sh
   pi-squads bind <squad> <role1>=<uuid1> <role2>=<uuid2> --cwd "<workspace>" --json
   ```
5. Brief each bound seat using its `kickoffText` (`subject` is required on new exchanges):
   - Async: `comms_message({ to: "<peerId>", subject: "Squad <squad> kickoff", text: "<kickoffText>" })`
   - Or collect 1-line readiness acks in parallel:
     ```js
     comms_ask({
       requests: [{ to: "<peerId>", subject: "Squad <squad> kickoff", text: "<kickoffText>" }],
       timeoutSeconds: 60
     })
     ```

### 2. Status
1. Run `pi-squads status <squad> --cwd "<workspace>" --json` (also returns `kickoffText` per seat).
2. Reconcile each saved `peerId` against both `comms_peers` and `comms_agy({ action: "list" })`.

### 3. Park (end of session)
1. Update `CHARTER.md` with agreed decisions, progress, and open items.
2. Run `pi-squads park <squad> --note "<summary>" --cwd "<workspace>" --json`.
3. Stop each seat in `seatsToStop` with `runtime === "agy"` by exact `peerId` (`PEER_NOT_FOUND` means already closed; if any seat has `runtime === "pi"`, tell the user to stop it from an Antigravity boss):
   ```js
   comms_agy({ action: "stop", target: "<peerId>" })
   ```

### 4. Regroup (days later)
1. Run `pi-squads regroup <squad> [--focus "<today's focus>"] --cwd "<workspace>" --json`.
2. Check each seat's `runtime` before waking. Wake each `agy` seat in `seatsToWake` by exact `peerId`:
   ```js
   comms_agy({ action: "wake", target: "<peerId>" })
   ```
   - If wake fails and the user approves replacing the seat, spawn with `comms_agy({ action: "spawn", name: seat.peerName, cwd: seat.cwd, fresh: true /*, model: seat.model when present */ })` and run `pi-squads bind <squad> <role>=<newUuid>`.
   - If you are in a **new** Main session (not the original one that spawned the squad), verify approval via `comms_peers` before messaging.
3. Send each woken seat its `reminderText` with a `subject`:
   ```js
   comms_message({ to: "<peerId>", subject: "Squad <squad> regroup", text: "<reminderText>" })
   ```
4. If `pendingSeats` is non-empty, ask the user whether to spawn, `bind`, and brief them via `comms_message` using each seat's `kickoffText`.

### 5. Add or retire a seat
- **Add:** `pi-squads add <squad> <expert> [--role <alias>] --runtime agy --cwd "<workspace>" --json` → `comms_agy({ action: "spawn", ... })` → `bind` → `comms_message` with `subject` and `kickoffText`.
- **Retire:** `pi-squads retire <squad> --role <role> [--reason "<why>"] --cwd "<workspace>" --json` → if `stopTarget` is non-null and `stopTarget.runtime === "agy"`, call `comms_agy({ action: "stop", target: stopTarget.peerId })` (if `stopTarget.runtime === "pi"`, tell the user to stop it from an Antigravity boss).
