---
name: squads
description: Open the Captain's 4-tab Admin View (Squads, Experts & Presets, Windows, and plain-English Guide & Glossary) in Antigravity.
---

# Captain's View (`/pi-squads:squads`)

Show the user their **Captain's View** (Squads, Experts & Presets, Windows, and Guide & Glossary) in clean, readable cards.

## Steps

1. Find the `pi-squads` CLI: use `pi-squads` if on `$PATH`, otherwise run `node "<dir-of-this-SKILL.md>/../../bin/pi-squads.mjs"` (or `../../../../bin/pi-squads.mjs` for a repo checkout symlink).
2. Decide which view the user asked for:
   - Default (or "dashboard" / "overview"): `all` (shows Squads, Experts, Windows, and Guide) or `squads` if they only asked for teams.
   - Specific tab: `squads`, `experts`, `windows`, or `guide`.
   - Pass `--all` if they asked across all projects.
3. Run via `run_command`:
   ```sh
   pi-squads admin <squads|experts|windows|guide|all> --cwd "<workspace>"
   ```
4. Present the returned box-drawn card(s) verbatim inside a fenced code block so alignment stays crisp, followed by 1 line inviting the user to pick an action (assemble, regroup, park, take over a leftover teammate/squad, clean up leftover windows, read an expert brief, or create a custom expert).
   - If the Windows card shows leftover windows/records or the user asks to **take over** or **clean up**, guide them directly via `comms_windows` (`list` with `scope: "all"` / `cleanup` with `mode: "scan"` → explain in plain English → `takeover` or mutating `cleanup`, which pops Antigravity's native final-approval prompt).
