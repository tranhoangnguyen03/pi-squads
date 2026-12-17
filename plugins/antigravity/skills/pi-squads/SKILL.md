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
- Render snapshot cards (pass `--caller-id <your-session-id>` from `comms_status` so ownership matches chat status!): `pi-squads admin [squads|experts|windows|guide|all] --caller-id <your-session-id> --cwd "<workspace>"` (then add 2–4 plain-English next steps—never tell an Antigravity user to press Pi-only keys).
- Check setup & versions: `pi-squads doctor --cwd "<workspace>" --json`.
- **30-second first-teammate walkthrough** (when the user asks *"Walk me through opening one teammate, asking them to say hello and report their folder, then closing them cleanly"* or asks for a quick intro):
  1. Verify `pi-comms >= 0.6.1` (`pi-squads doctor`) and `comms_status` (`connected: true`; if `enabled: false`, ask them to run `/pi-comms:comms-connect` first).
  2. Spawn one named teammate (`comms_windows({ action: "spawn", name: "starter-helper", cwd: "<workspace>" })`) on an available runtime.
  3. Ask it via `comms_ask` (no edits) to reply with its name and current folder, and show the real reply to the user.
  4. Preview closing `starter-helper` only, call `comms_windows({ action: "stop", target: "<peerId>" })`, and confirm it closed cleanly.
- Or inspect structured data: `pi-squads experts --index --json` (compact `id`, `title`, `group`, `pickMe` for fast selection), `pi-squads formations --json`, `pi-squads playbook show --json`, `pi-squads guide --json`.
- Customize roster: `pi-squads create-expert ...`, `pi-squads override-expert <id> --section <key> --action <add|replace> --item "<text>"`, `pi-squads add-tip <id> "<tip>"` (asks Captain at 5-tip cap — never silently evicts), `pi-squads retire-expert <id>`, `pi-squads playbook set --must ... --default ...`, `pi-squads create-formation <name> <seats...>`.

### 2. Assemble a squad (no double "go")
1. Prepare the squad files, frozen briefs (`members/<role>.brief.md`), personal notebooks (`members/<role>.md`), and automatic **Per-Project Memory** lookup (`memoryBrief`):
   ```sh
   pi-squads prepare <squad> <expert...> [--formation <name>] [--goal "<goal>"] [--done-when "<criteria>"] [--out-of-bounds "<exclusions>"] [--area <slug>] [--runtime <pi|agy | role=pi|agy>] --cwd "<workspace>" --json
   ```
   - **Explicit launch rule:** If the user gave an explicit, unambiguous launch order, show the short starting summary (including relevant open loose ends/lessons from `memoryBrief`) and launch immediately—do **not** make them say "go" twice.
   - **Pause and ask ONLY when something changes the call:** unclear goal/crew, non-empty `playbookConflicts` (a House `MUST` rule clash), window conflict, missing/retired specialist, or a past loose end from `memoryBrief` that materially affects today's scope.
2. For each seat in `spawnSpecs`, call `comms_windows` (**include `"model": "<spec.model>"` only when `spec.model` is present**):
   ```json
   { "action": "spawn", "runtime": "<spec.runtime>", "name": "<spec.peerName>", "cwd": "<spec.cwd>" }
   ```
   Read the exact UUID from `structuredContent.data.peer.id`.
3. Record all exact returned peer UUIDs in one batch call (cross-checkout duplicate claims are blocked automatically across active and paused squads):
   ```sh
   pi-squads bind <squad> <role1>=<uuid1> <role2>=<uuid2> --cwd "<workspace>" --json
   ```
4. Brief each bound seat using its `kickoffText` (`subject` is required on new exchanges). On Antigravity, report **"brief sent"** (never pretending a teammate is ready before turn-end) and finish your turn so queued replies arrive:
   - Async `comms_message`: `{ "to": "<peerId>", "subject": "Squad <squad> kickoff", "text": "<kickoffText>" }`
   - Or wait for 1-line readiness acks via `comms_ask`.

### 3. Status (Work Status ≠ Window Status)
1. Run `pi-squads status <squad> --caller-id <your-session-id> --cwd "<workspace>" --json` (get `<your-session-id>` from `comms_status`) — reconciles saved seats against live `pi-comms` windows and returns both `workSummary` and `windowSummary`.
2. Lead with work progress and exceptions first (*"All 3 open, yours"* when healthy). If a seat is owned by another Main, offer confirmed **Take over**.

### 4. Checkpoint (long-running teams & bias-free replacement/reviewer briefs)
1. Save progress, exact checkout/commit evidence, deliberate loose ends, and any opt-in approved lessons **without closing any windows** (prefix existing loose ends with `LE-001: ...` so they update in place!):
   ```sh
   pi-squads checkpoint <squad> --summary "<summary>" [--done "<item>"]... [--in-progress "<item>"]... [--question "<item>"]... [--loose-end "<LE-ID: text | text>"]... [--lesson "<text>"]... --cwd "<workspace>" --json
   ```
2. Always end with **Continue** — never show a close-windows menu on a Checkpoint. Use the returned `replacementBriefText` to brief a replacement seat or independent fresh reviewer cleanly.

### 5. Finish (work-aware closeout & harvest)
1. Check any currently **open** seats for a quick final delta or *"no change"* (never wake closed seats), then preview (read-only): `pi-squads finish <squad> --preview --caller-id <your-session-id> [--confirmed <role1,role2>] --cwd "<workspace>" --json`.
2. Show **one short wrap-up summary, one call** (**Finish / Wait / Pause instead / Cancel**), flagging any busy, unconfirmed, foreign, or missing seats plainly so live work is never silently lost.
3. On **Finish**, seal the closeout and sync deliberate loose ends (prefix existing Checkpoint loose ends with `LE-001: ...` to update without duplicating!) and opt-in approved lessons into Per-Project Memory **first**:
   ```sh
   pi-squads finish <squad> --outcome <met|partial|unverified> --summary "<summary>" [--change "<item>"]... [--loose-end "<LE-ID: text | text>"]... [--lesson "<text>"]... [--uncertainty "<text>"] --caller-id <your-session-id> --cwd "<workspace>" --json
   ```
4. Stop each seat in `seatsToStop` **individually by exact UUID** via `comms_windows({ "action": "stop", "target": "<peerId>" })` (never use lineage-wide `stop all` for squad Finish!).
5. Confirm verified stop receipts (or `accepted_open` if the Captain explicitly accepts leaving a foreign/unverified window open):
   ```sh
   pi-squads finish-confirm <squad> <role1>=closed <role2>=closed --cwd "<workspace>" --json
   ```
   - If any stop fails or a foreign window needs takeover, squad stays truthfully `closeout_incomplete` (roster frozen). Retrying `finish` + `finish-confirm` reconciles live windows and closes ONLY the remaining window(s) without duplicating the wrap-up or loose ends.

### 6. Optional Park, Regroup & Retire (receipt-verified)
- **Park (optional):** `pi-squads park <squad> --note "<summary>" --cwd "<workspace>" --json` → stop each seat in `seatsToStop` by exact `peerId` → `pi-squads receipts <squad> --op park <role>=closed ... --cwd "<workspace>" --json`.
- **Regroup (optional):** `pi-squads regroup <squad> [--focus "<today's focus>"] --cwd "<workspace>" --json` → wake each seat in `seatsToWake` by exact `peerId` → `pi-squads receipts <squad> --op regroup <role>=woken ... --cwd "<workspace>" --json` → send each woken seat its `reminderText`.
- **Retire one seat:** `pi-squads retire <squad> --role <role> --cwd "<workspace>" --json` → stop `stopTarget.peerId` if returned → `pi-squads receipts <squad> --op retire <role>@<peerId>#<retireOpId>=closed --cwd "<workspace>" --json` (UUID + op-token pinned).
  - If `wake` fails (e.g. `TRANSCRIPT_NOT_FOUND`) and the user approves replacing the seat, spawn fresh (`fresh: true`), `bind`, and brief via `latestCheckpoint` or `kickoffText`.
  - If you are in a **new** Antigravity session and `wake` returns `NOT_IN_LINEAGE`, call `comms_windows({ "action": "takeover", "targets": ["<peerId1>", ...] })` first.

### 7. Per-Project Long-Term Memory (Open Loose Ends & Approved Lessons)
- View memory: `pi-squads memory show [--area <slug>] [--all] --cwd "<workspace>" --json`
- Log or resolve loose ends: `pi-squads memory loose-end "<text>" [--area <slug>] [--owner <name>]` · `pi-squads memory resolve <LE-ID> [--status done|dropped] [--note "<note>"]`
- Add, replace, or retire lessons: `pi-squads memory lesson "<text>" [--when "<when>"] [--area <slug>]` · `pi-squads memory replace-lesson <LS-ID> "<new>"` · `pi-squads memory retire-lesson <LS-ID>`
- Reconnect after moving a repo folder: `pi-squads memory projects --json` → `pi-squads memory reconnect <projectKey> --cwd "<workspace>"`

### 8. Take over a teammate/squad or Clean up leftovers
- **Take over:** inspect read-only via `comms_windows({ "action": "list", "scope": "all" })`, explain what will move in one plain-English sentence, then call `comms_windows({ "action": "takeover", ... })` (Antigravity's native confirmation handles approval—never ask twice).
- **Clean up:** call `comms_windows({ "action": "cleanup", "mode": "scan" })`, explain what was found in one sentence, then invoke `comms_windows({ "action": "cleanup", "mode": "<chosen>" })`.

### 9. Add or retire a seat
- **Add:** `pi-squads add <squad> <expert> [--role <alias>] [--runtime <pi|agy>] --cwd "<workspace>" --json` → `comms_windows` spawn → `bind` → `comms_message` with `subject` and `kickoffText` (automatically uses the latest Checkpoint handoff brief if one exists).
- **Retire:** `pi-squads retire <squad> --role <role> [--reason "<why>"] --cwd "<workspace>" --json` → if `stopTarget` is non-null, call `comms_windows({ "action": "stop", "target": "<stopTarget.peerId>" })`.
