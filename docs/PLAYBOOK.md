# `pi-squads` — Plain-English User Flows & Team Playbook

> **Goal:** Show exactly what using `pi-squads` looks like day to day—no jargon—so we can spot rough edges and trouble early, before writing code.

---

## The Shared Squad Folder (Based on Real-World Multi-Agent Research)

Research across modern multi-agent teams (blackboard systems, Claude Code Agent Teams, and shared-markdown swarms) shows one big lesson: **never let multiple agents overwrite the same shared file.** Split the squad folder by *who is allowed to write*:

```text
~/.pi-squads/                              # Private on your machine (never touches Git or SharePoint)
├── experts/                               # Reusable roles (Backend, Designer, DevOps, Marketer...)
├── formations/                            # Optional starter team lists
└── workspaces/
    └── my-app-9f3c/                       # Automatically linked to your working folder
        └── squads/
            └── checkout/                  # One folder per squad
                ├── CHARTER.md             # ONLY Main updates this (shared goal, decisions, links)
                ├── log.md                 # Bulletin board: anyone can add a dated line at the bottom
                ├── squad.json             # Roster: working folder + exact open window IDs
                ├── members/               # Each expert writes ONLY to their own file (all can read)
                │   ├── backend.md         # Job description + Backend's running notes
                │   └── designer.md        # Job description + Designer's running notes
                └── artifacts/             # Draft specs, reviews, diagrams, plans
```

**Why this simple split works so well:**
- **Zero Git or SharePoint clutter:** Your repo and synced cloud folders stay 100% clean—only code changes or finished documents you *ask* experts to save in your working folder ever land there.
- **No overwritten notes:** Backend only edits `members/backend.md`; Designer only edits `members/designer.md`.
- **No rumor spreading:** If one expert makes a wrong guess, it stays in *their* file until you and Main verify it and promote the real decision into `CHARTER.md`.
- **Short & readable:** `CHARTER.md` stays a 1-page summary with links—experts only open the deeper files they actually need.

---

## All 8 Expected Use-Case Scenarios

### Scenario 1: Assemble a brand-new squad
**You say to Main (in Pi or Antigravity):**
> *"Assemble a squad called `checkout` for redesigning checkout. Give me a Product Designer (Antigravity) and a Backend Engineer (Pi)."*

```mermaid
sequenceDiagram
  participant You
  participant Main as "Main Session"
  participant Files as "~/.pi-squads/workspaces/.../checkout/"
  participant Designer as "checkout.designer (AGY window)"
  participant Backend as "checkout.backend (Pi window)"

  You->>Main: "Assemble squad checkout: Designer + Backend"
  Main->>Files: Create CHARTER.md, members/designer.md, members/backend.md
  Main->>Designer: Open visible window (auto-approved)
  Main->>Backend: Open visible window (auto-approved)
  Main->>Files: Save exact window IDs in squad.json
  Main->>Designer: "Read your role file & CHARTER.md, then confirm ready"
  Main->>Backend: "Read your role file & CHARTER.md, then confirm ready"
  Designer-->>Main: "Ready (owning UI flow & edge cases)"
  Backend-->>Main: "Ready (owning API & payment safety)"
  Main-->>You: "Squad checkout is live and ready."
```

**What you see:** Two visible terminal windows pop open, named `checkout.designer` and `checkout.backend`, both already approved and briefed—zero manual approval typing.

---

### Scenario 2: Send parallel work while you keep chatting with Main
**You say to Main:**
> *"Have Designer sketch the new checkout flow and put it in `artifacts/flow.md`. At the same time, have Backend audit our current payment API and put findings in `artifacts/api-audit.md`."*

```mermaid
flowchart LR
  You["You"] --> Main["Main Session (stays free to chat with you!)"]
  Main -->|"Task 1 (async)"| D["checkout.designer"]
  Main -->|"Task 2 (async)"| B["checkout.backend"]
  D -->|"Writes"| F1["artifacts/flow.md"]
  B -->|"Writes"| F2["artifacts/api-audit.md"]
  D -->|"Reports done"| Main
  B -->|"Reports done"| Main
  Main -->|"Summarizes both for you"| You
```

**What you see:** Main dispatches both jobs and immediately stays free to answer your other questions. When each expert finishes, their update pops up in Main, and their deliverable is already saved in `artifacts/`.

---

### Scenario 3: Step directly into one expert's window to steer them
You glance at `checkout.designer`'s window and don't like one screen layout. You click right into that window and type:
> *"Skip the guest-checkout upsell screen. Update `artifacts/flow.md` and tell Main we simplified it."*

```mermaid
sequenceDiagram
  participant You
  participant Designer as "checkout.designer (visible window)"
  participant Files as "artifacts/flow.md"
  participant Main as "Main Session"

  You->>Designer: Direct steer in their terminal window
  Designer->>Files: Updates flow.md + notes in members/designer.md
  Designer->>Main: "Human steer: removed upsell screen, updated flow.md"
  Main->>Main: Updates CHARTER.md decisions if needed
```

**What you see:** Your direct message always takes priority inside that window. Main gets the heads-up automatically—no copy-pasting between windows.

---

### Scenario 4: Two experts collaborating on the same problem
Designer finished `artifacts/flow.md`. Now Backend needs to review it for technical limits.

- **In v1 (through Main + shared folder):**
  Main tells Backend: *"Read `artifacts/flow.md` and check if the API supports instant promo validation."* Backend reads it, finds a snag, writes it in `members/backend.md`, and reports to Main. Main shares the constraint with Designer and updates `CHARTER.md`.
- **In v2 (on-demand temporary direct chat):**
  When two experts hit a back-and-forth problem, either **you** or **an expert** asks Main: *"Connect Designer and Backend directly to resolve the promo-code API."* Main opens a temporary direct link between just those two; once they settle it and report the outcome to Main (who records it in `CHARTER.md`), Main **closes (revokes) the direct link**.

```mermaid
flowchart TD
  subgraph V1["v1 Default: Through Main + Shared Files"]
    M1["Main (sees everything, updates CHARTER.md)"]
    D1["Designer"] <--> M1
    B1["Backend"] <--> M1
    D1 -. "reads/writes artifacts" .-> S1["Shared Folder"]
    B1 -. "reads/writes artifacts" .-> S1
  end

  subgraph V2["v2 On-Demand: Temporary Direct Pairing"]
    M2["Main (connects on request, revokes once solved)"]
    D2["Designer"] <--> M2
    B2["Backend"] <--> M2
    D2 <-. "Temporary direct link for 1 issue" .-> B2
  end
```

---

### Scenario 5: Park the squad at the end of the day
**You say to Main:**
> *"We're done for today—park the `checkout` squad."*

```mermaid
sequenceDiagram
  participant You
  participant Main as "Main Session"
  participant Files as "~/.pi-squads/workspaces/.../checkout/"
  participant Experts as "Designer & Backend windows"

  You->>Main: "Park checkout"
  Main->>Files: Update CHARTER.md (progress, decisions, next steps)
  Main->>Experts: Close each squad window cleanly
  Main->>Files: Mark squad.json as parked
  Main-->>You: "checkout parked. All notes saved in CHARTER.md."
```

**What you see:** All squad windows close cleanly. Your desktop is uncluttered, nothing keeps running in the background, and every conversation + note is saved.

---

### Scenario 6: Regroup days later
Three days later, you open Main and say:
> *"Regroup the `checkout` squad. Today we're building the promo-code endpoint."*

```mermaid
sequenceDiagram
  participant You
  participant Main as "Main Session"
  participant Files as "~/.pi-squads/workspaces/.../checkout/"
  participant Experts as "Same Designer & Backend windows"

  You->>Main: "Regroup checkout"
  Main->>Files: Read squad.json (exact saved window IDs)
  Main->>Experts: Reopen the exact same sessions (old memory & approvals intact)
  Main->>Experts: "Re-read CHARTER.md & your role file. Today's focus: promo-code endpoint."
  Experts-->>Main: "Back online and caught up."
  Main-->>You: "Squad checkout is back online."
```

**What you see:** The exact same two windows reopen with their full prior history and remembered approvals—no re-approving, no re-explaining the whole project.

---

### Scenario 7: Add, remove, or swap an expert mid-project
Halfway through, design is done and you need a DevOps Engineer to plan the rollout.
**You say to Main:**
> *"Retire Designer from `checkout` and add a DevOps Engineer."*

- Main closes `checkout.designer` (marking that seat retired in `squad.json`).
- Main writes `members/devops.md`, opens `checkout.devops` (auto-approved), and tells it to read `members/devops.md` + `CHARTER.md` + `artifacts/`.
- The brand-new DevOps expert catches up in seconds from the shared folder without you re-explaining two weeks of history.
- *(Same flow works if an agent ever gets stubbornly stuck in a bad assumption and you want a fresh head on that seat!)*

---

### Scenario 8: Two squads in the same repo without mix-ups
Suppose you have a `checkout` squad AND a `billing-bug` squad in the same repository, and **both** need a Backend Engineer.
- Their folders stay separate under `~/.pi-squads/workspaces/<folder>/`: `checkout/` and `billing-bug/` (and two different repos can even reuse the same squad name without clashing).
- Their windows get squad-prefixed names: `checkout.backend` vs `billing-bug.backend`.
- `squad.json` tracks each window by its unique ID—so waking or parking `checkout` never touches `billing-bug`.

---

## Early-Warning Trouble Checklist (Things to Watch Out For)

| Potential Trouble | What Would Go Wrong | How Our Flow Prevents It |
|---|---|---|
| **Two experts edit the same code file at once** | One silently overwrites the other's code | Assign non-overlapping files/folders (or give parallel coders separate git branches/worktrees) |
| **Two experts edit `CHARTER.md` at once** | Corrupted or conflicting team decisions | Only **Main** edits `CHARTER.md`; each expert writes only to their own `members/<role>.md` |
| **Long chats get summarized (compacted)** | Expert slowly forgets their role or constraints | Role + goal live in files on disk, not just chat; Main sends a 1-line "re-read your file" nudge on regroup |
| **Direct squadmate chat goes off the rails** | Two agents loop back-and-forth or make secret decisions Main doesn't see | Default to Main-in-the-middle in v1; in v2, Main grants a temporary direct link on request for a specific issue and revokes it once solved |
| **Parking without saving state** | You regroup next week and nobody remembers what's left to do | `park` updates `CHARTER.md` *before* closing the windows |
| **Same role name in two squads** | Wrong window gets reused or messaged | Always prefix names (`<squad>.<role>`) and save exact window IDs in `squad.json` |
