# `pi-squads` — Plain-English User Flows & Team Playbook

> **Goal:** Show exactly what using `pi-squads` looks like day to day—no jargon—so we can spot rough edges and trouble early, before writing code.

---

## The Shared Squad Folder (Based on Real-World Multi-Agent Research)

Research across modern multi-agent teams (blackboard systems, Claude Code Agent Teams, and shared-markdown swarms) shows one big lesson: **never let multiple agents overwrite the same shared file.** Split the squad folder by *who is allowed to write*:

```text
~/.pi-squads/                              # Private on your machine (never touches Git or SharePoint)
├── experts/                               # Reusable roles (Backend, Designer, DevOps, Marketer...)
├── formations/                            # Optional starter team lists
├── projects/
│   └── my-app-a1b2c3d4/                   # Shared across linked Git worktrees of the same repo
│       └── memory/
│           └── memory.json                # Open loose ends (LE-001) + opt-in approved lessons (LS-001)
└── workspaces/
    └── my-app-9f3c/                       # Tied strictly to one exact checkout folder
        └── squads/
            └── checkout/                  # One folder per squad
                ├── CHARTER.md             # ONLY Main updates this (shared goal, decisions, links)
                ├── log.md                 # Bulletin board: anyone can add a dated line at the bottom
                ├── squad.json             # Roster: working folder + exact open window IDs
                ├── members/               # Frozen contract + each expert's own writable notebook
                │   ├── backend.brief.md   # Immutable resolved role contract (frozen at prepare/add)
                │   ├── backend.md         # Backend's running notes (only Backend edits)
                │   ├── designer.brief.md  # Immutable resolved role contract
                │   └── designer.md        # Designer's running notes (only Designer edits)
                ├── checkpoints/           # Dated mid-mission snapshots (CP-001.md, ...)
                └── artifacts/             # Draft specs, CLOSEOUT.md, plans
```

**Why this simple split works so well:**
- **Zero Git or SharePoint clutter:** Your repo and synced cloud folders stay 100% clean—only code changes or finished documents you *ask* experts to save in your working folder ever land there.
- **No overwritten notes:** Backend only edits `members/backend.md`; Designer only edits `members/designer.md`.
- **No rumor spreading:** If one expert makes a wrong guess, it stays in *their* file until you and Main verify it and promote the real decision into `CHARTER.md`.
- **Short & readable:** `CHARTER.md` stays a 1-page summary with links—experts only open the deeper files they actually need.

---

## First 3 Minutes (Onboarding on Pi & Antigravity)

1. **Check setup & versions:** Run `pi-squads doctor` in a terminal to confirm `pi-comms >= 0.6.1` and your plugins are ready (if anything is outdated, it prints the exact upgrade command).
2. **Connect Main:**
   - **On Pi:** Connects automatically when you open Pi.
   - **On Antigravity:** In a manually opened Main chat, run `/pi-comms:comms-connect` once (spawned teammates connect automatically).
3. **Run the 30-second starter test** — copy-paste this to Main:
   > *"Walk me through opening one teammate, asking them to say hello and report their folder, then closing them cleanly."*
   - You'll see a real teammate window open, reply with zero nagging prompts, and close cleanly.
4. **Know the one UI difference:**
   - **On Pi:** `/squads` opens an interactive floating dashboard (tabs `1–4`, arrow keys, `c` to clean up), and you can also just talk to Main.
   - **On Antigravity:** `/pi-squads:squads` prints a read-only snapshot card in chat—then just tell Main what to do next in plain English. Confirmations use Antigravity's native tool-approval prompt, and incoming teammate replies arrive when Main finishes its turn.

---

## All 10 Expected Use-Case Scenarios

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
- Their windows get squad-prefixed names (`checkout.backend` vs `billing-bug.backend`) **and** each window remembers which Main chat opened it (`pi-comms` lineage).
- Even if Main A says "close all my windows" or both squads use the same short name like `reviewer`, Main A can only wake, reuse, or close its own descendants — never Squad B's windows.

---

### Scenario 9: Take over yesterday's squad (or switch a helper from Chat A to Chat B)
You closed yesterday's Main chat and opened a brand-new Main today — or you started a helper in Chat A and now want it working under Chat B.
- **Just ask the new Main in plain English (zero IDs needed):**
  > *"Take over yesterday's `checkout` squad"* — or *"Take over `old-helper` from Chat A."*
- Main looks up the windows read-only, explains who currently owns them, and pops **one final approval prompt** on your screen.
- Once you approve, ownership (including any helpers under them) switches to this chat and chat approval is granted automatically (unless you had explicitly revoked chat earlier).
- **Direct shortcut:** Open `/squads` → **Windows** → select the teammate → **`[Take over here]`** (or **`[Take over whole squad]`**).

---

### Scenario 10: Clean up leftover windows (2-click Captain's broom)
After a busy week, a couple of windows from closed Main chats are still sitting open, or a crashed window left a stale record behind.
- **Just ask any Main:** *"Clean up leftover windows"* — Main runs a read-only scan, explains what it found in plain English, and asks for your final approval before touching anything.
- **Or 2 keypresses in `/squads`:** Open `/squads` → **Windows** → press **`c`** (or click the automatic leftover banner at the top) → review the summary card → choose **`[Close leftovers & tidy up]`**, **`[Take them over here]`**, or **`[Tidy dead records only]`** (`[Cancel]` is selected first so accidental Enter never closes anything).
- **Safe by design:** Active teams are never touched, manually opened windows are never closed, and saved chat history is never deleted.

---

### Scenario 11: Save a mid-mission Checkpoint (without stopping anyone)
You hit a major milestone on a multi-day mission — or you want to swap in a fresh seat or spin up an independent reviewer without losing context.
- **You say to Main:** *"Save a checkpoint for `checkout` — API is done, UI polish is left, and note that we still need 429 retry backoff."*
- Main runs `pi-squads checkpoint`, which writes a dated `checkpoints/CP-*.md` capturing the exact checkout folder, Git branch, commit, and dirty flag, records any deliberate loose ends into Project Memory, and generates a compact replacement brief.
- **Windows stay open** — and if you add a replacement seat later (`pi-squads add`), it automatically receives the latest checkpoint brief instead of wading through old logs.

---

### Scenario 12: Finish a mission cleanly and bank Project Memory
The mission is complete and you want to close out the team permanently instead of parking it.
- **You say to Main:** *"Finish the `checkout` squad and save our webhook retry lesson to project memory."*
- Main first previews live windows (`pi-squads finish checkout --preview`), flagging any busy, foreign-owned, or cross-squad shared windows before closing anything.
- Once ready, Main seals `artifacts/CLOSEOUT.md` and saves any loose ends (plus any lessons you explicitly approved) into `~/.pi-squads/projects/<projectKey>/memory/` **before** stopping windows.
- If one window fails to close halfway through, the squad stays in `Closeout incomplete` so retrying closes only the remaining window(s) without duplicating the closeout note or loose ends. Once all planned stops are verified closed, the squad archives read-only (`finished`) — and the next squad you assemble in that project (even in a linked Git worktree) automatically sees those open loose ends and matching lessons.

---

## Early-Warning Trouble Checklist (Things to Watch Out For)

| Potential Trouble | What Would Go Wrong | How Our Flow Prevents It |
|---|---|---|
| **Two experts edit the same code file at once** | One silently overwrites the other's code | Assign non-overlapping files/folders (or give parallel coders separate git branches/worktrees) |
| **Two experts edit `CHARTER.md` at once** | Corrupted or conflicting team decisions | Only **Main** edits `CHARTER.md`; each expert writes only to their own `members/<role>.md` while `members/<role>.brief.md` stays frozen |
| **Long chats get summarized (compacted)** | Expert slowly forgets their role or constraints | Role contract + goal live in files on disk, not just chat; Main sends a 1-line "re-read your file" nudge on regroup |
| **Working across two projects or linked Git worktrees** | Memories leak across unrelated projects, or worktrees forget each other | Project Memory keys off `--git-common-dir` (shared across linked worktrees, never mixed across separate repos); live squads stay tied to their exact checkout folder and tag cross-checkout items clearly |
| **Finish fails halfway through closing windows** | Duplicate closeout notes, duplicate loose ends, or half-closed teams marked done | `finish` seals `CLOSEOUT.md` & memory once with idempotent keys, enters `closeout_incomplete` until every planned stop is verified closed, and retries only remaining open seats |
| **Resolved loose ends coming back to life** | Re-running finish or old notes resurrects completed follow-ups | Loose ends have permanent IDs (`LE-001`) and source keys; once marked `done` or `dropped`, replays skip them permanently |
| **Direct squadmate chat goes off the rails** | Two agents loop back-and-forth or make secret decisions Main doesn't see | Default to Main-in-the-middle in v1; in v2, Main grants a temporary direct link on request for a specific issue and revokes it once solved |
| **Parking without saving state** | You regroup next week and nobody remembers what's left to do | `park` updates `CHARTER.md` *before* closing the windows, and never closes a window shared with another live squad |
| **Two squads running at the same time** | One Main closes or reuses another squad's window | `pi-comms` lineage scopes `spawn` reuse, `list`, `wake`, `stop`, and `stop all` strictly to each Main's own descendants, and `pi-squads` locks peer-ID reservations across all checkouts |
| **Clearing a Main window (`/clear` or `/new`)** | Fresh chat loses control of open teammates | Clearing wipes old chat memory and silently carries window ownership + approvals forward to the fresh chat (zero permission nags) |
| **Leftover windows from a closed Main** | Orphaned terminals pile up | Automatic leftover banner in `/squads` → Windows (`c` to clean up) or ask any Main *"Clean up leftover windows"* |
