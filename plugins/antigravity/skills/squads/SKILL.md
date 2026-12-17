---
name: squads
description: Show the Captain's View snapshot cards (Squads, Experts & Presets, Windows, and plain-English Guide) in Antigravity and guide next actions in plain English.
---

# Captain's View (`/pi-squads:squads`)

Antigravity has no floating interactive modal, so `/pi-squads:squads` renders clean **read-only snapshot cards** and **you act as the interactive UI** by offering plain-English next steps right underneath. Never tell an Antigravity user to press Pi-only arrow keys or `c`.

## Steps

1. Find the `pi-squads` CLI: use `pi-squads` if on `$PATH`, otherwise run `node "<dir-of-this-SKILL.md>/../../bin/pi-squads.mjs"` (or `../../../../bin/pi-squads.mjs` for a repo checkout symlink).
2. Decide which snapshot the user asked for:
   - Default (or "dashboard" / "overview"): `all` (Squads, Experts, Windows, and Guide) or `squads` if they only asked for teams.
   - Specific section: `squads`, `experts`, `windows`, or `guide`.
   - Pass `--all` if they asked across all projects.
3. Run via `run_command` (when connected to `pi-comms`, pass `--caller-id <your-session-id>` from `comms_status` so ownership matches chat status!):
   ```sh
   pi-squads admin <squads|experts|windows|guide|all> [--caller-id "<session-id>"] --cwd "<workspace>"
   ```
   - If the Windows card reports an outdated or missing `pi-comms` CLI, also run `pi-squads doctor --cwd "<workspace>"` and show the plain-English upgrade fix cleanly.
4. Present the returned box-drawn card(s) verbatim inside a fenced code block so alignment stays crisp, then immediately act as their cockpit with 2–4 short plain-English next options tailored to what the snapshot shows:
   - **If empty (0 squads and 0 windows):** Offer the 30-second starter test (*"Want me to walk you through opening one teammate, getting a quick hello back, and closing it cleanly?"*) or assembling a squad.
   - **If any squad shows `Closeout incomplete`:** Offer directly to retry closing the remaining open window(s) and finish archiving cleanly without duplicating wrap-up notes.
   - **If leftover windows/records appear:** Offer directly to **take them over here** or **clean them up** (explain in 1 plain-English sentence, then invoke `comms_windows` `takeover` or mutating `cleanup` — Antigravity's native tool-approval prompt handles final confirmation; do not ask twice).
   - **If open project loose ends appear:** Offer to review, resolve, or carry them into a new squad's kickoff.
   - **If squads exist:** Offer to check status, save a checkpoint, park/regroup/finish a squad, take over another chat's teammate, or create a custom expert.
