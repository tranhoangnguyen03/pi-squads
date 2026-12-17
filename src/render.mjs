export function renderRosterTable(seats) {
  const rows = seats.map((s) => {
    const title = s.expertTitle ? `${s.expertTitle} (\`${s.expert}\`)` : `\`${s.expert}\``;
    const state = s.state || 'pending';
    const notes = s.notesPath || s.briefPath;
    return `| \`${s.role}\` | ${title} | \`${s.runtime}\` | \`${state}\` | \`${s.peerName}\` | \`${notes}\` |`;
  });
  return [
    '| Role | Expert | Runtime | State | Peer Name | Personal Notebook |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}

export function renderCharter({
  squadName,
  missionId,
  workspace,
  projectKey,
  area = 'general',
  goal = '',
  doneWhen = '',
  outOfBounds = '',
  seats,
  createdAt,
  logPath,
  artifactsDir,
}) {
  return `# Squad Charter — ${squadName}

> **Ownership rule:** Only **Main** updates this file. All squad members read it as the shared source of truth. Frozen seat briefs record launch history; this charter carries current agreed decisions and scope updates.

- **Mission ID:** \`${missionId || squadName}\`
- **Checkout:** \`${workspace}\`
${projectKey ? `- **Project Memory Key:** \`${projectKey}\` (area: \`${area}\`)\n` : ''}- **Created:** ${createdAt}
- **Bulletin board (append-only):** \`${logPath}\`
- **Shared deliverables folder:** \`${artifactsDir}\`

## Goal
${goal || '_Describe the shared mission here._'}

## Done When
${doneWhen || '_State concrete completion / verification criteria here._'}

## Out of Bounds
${outOfBounds || '_List files, systems, or scope this squad must not touch._'}

## Roster
<!-- pi-squads:roster:start -->
${renderRosterTable(seats)}
<!-- pi-squads:roster:end -->

## Agreed Decisions
- _Main records verified decisions here._

## Open Items
- _Track active questions or blockers here._

## Key Artifacts
- _Link finished specs, audits, or deliverables saved under \`artifacts/\` or the workspace._
`;
}

export function syncCharterRoster(charterContent, seats) {
  const startMarker = '<!-- pi-squads:roster:start -->';
  const endMarker = '<!-- pi-squads:roster:end -->';
  const startIdx = charterContent.indexOf(startMarker);
  const endIdx = charterContent.indexOf(endMarker);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return charterContent;
  }
  const before = charterContent.slice(0, startIdx + startMarker.length);
  const after = charterContent.slice(endIdx);
  return `${before}\n${renderRosterTable(seats)}\n${after}`;
}

/**
 * Immutable Frozen Launch Brief (`members/<role>.brief.md`).
 * Resolved once at seat assignment in exact 4-block top-to-bottom order:
 *   1. House MUST Rules (cannot be overridden)
 *   2. Today's Mission Brief (goal, don't-touch, done-when)
 *   3. Resolved Effective Specialist (already merged with any Project Override) + copied on-demand guide pointers
 *   4. House Defaults
 * Kept strictly separate from the specialist's writable personal notebook (`members/<role>.md`).
 */
export function renderFrozenSeatBrief({
  squadName,
  missionId,
  workspace,
  seat,
  expert,
  charterPath,
  logPath,
  artifactsDir,
  goal = '',
  doneWhen = '',
  outOfBounds = '',
  housePlaybook = null,
  copiedGuides = [],
  unresolvedGuides = [],
  frozenAt = new Date().toISOString(),
}) {
  const mustRules = Array.isArray(housePlaybook?.mustRules) ? housePlaybook.mustRules : [];
  const houseDefaults = Array.isArray(housePlaybook?.houseDefaults) ? housePlaybook.houseDefaults : [];

  const mustBlock = mustRules.length
    ? `\n## 1. House MUST Rules (Always Active — Cannot Be Overridden)\n${mustRules.map((r) => `- ${r}`).join('\n')}\n`
    : '';

  const missionLines = [
    goal ? `- **Goal:** ${goal}` : null,
    outOfBounds ? `- **Don't touch / Out of bounds:** ${outOfBounds}` : null,
    doneWhen ? `- **Done when:** ${doneWhen}` : null,
  ].filter(Boolean);
  const missionBlock = missionLines.length
    ? `\n## Today's Mission Brief\n${missionLines.join('\n')}\n`
    : '';

  const copiedOriginals = new Set(copiedGuides.map((g) => g.originalRef));
  // Remove raw On-Demand Deeper Guides section when replaced by unified guide block (copied snapshots + unresolved refs)
  const renderedContractBody =
    copiedGuides.length || unresolvedGuides.length
      ? String(expert.body || '')
          .replace(/(?:^|\n)## On-Demand Deeper Guides\n[\s\S]*?(?=\n## |$)/, '')
          .trim()
      : expert.body;

  const extraUnresolved = [...new Set([...unresolvedGuides, ...(expert.refs || []).filter((r) => !copiedOriginals.has(r))])];
  const guideLines = [
    ...copiedGuides.map((g) => `- **${g.label}:** \`${g.copiedPath}\` *(frozen snapshot — open only on demand)*`),
    ...extraUnresolved.map((r) => `- ${r} *(open on demand)*`),
  ];
  const guidesBlock = guideLines.length
    ? `\n## On-Demand Deeper Guides (Open Only When Needed)\n${guideLines.join('\n')}\n`
    : '';

  const defaultsBlock = houseDefaults.length
    ? `\n## House Defaults (Fallback Working Style)\n${houseDefaults.map((r) => `- ${r}`).join('\n')}\n`
    : '';

  return `# Frozen Launch Brief — ${expert.title} (Seat \`${seat.role}\`, Squad \`${squadName}\`)

> **Read-only launch snapshot** frozen at ${frozenAt}. Never edit this file. For current scope updates, always check \`CHARTER.md\`; write your working notes only in your personal notebook (\`${seat.notesPath || seat.briefPath}\`).

- **Mission ID:** \`${missionId || squadName}\`
- **Squad:** \`${squadName}\`
- **Peer Name:** \`${seat.peerName}\`
- **Expert Profile:** \`${expert.id}\` (${expert.effectiveSource || expert.source})
- **Checkout:** \`${workspace}\`
- **Shared Charter (read-only):** \`${charterPath}\`
- **Personal Notebook (write here):** \`${seat.notesPath || seat.briefPath}\`
- **Bulletin Board (append-only):** \`${logPath}\`
- **Shared Deliverables Folder:** \`${artifactsDir}\`
${mustBlock}${missionBlock}
## Specialist Operating Contract
${renderedContractBody}
${guidesBlock}${defaultsBlock}
## Squad Working Rules
1. **Re-read this frozen brief and \`CHARTER.md\`** after any compaction or wake before taking action.
2. **Write only to your personal notebook** (\`${seat.notesPath || seat.briefPath}\`) and drop finished deliverables in \`${artifactsDir}\` (or the workspace path explicitly requested by the Captain/Main).
3. **Never edit \`CHARTER.md\`, this frozen brief, or another teammate's notebook.**
4. **Report material direct steering:** If the Captain steers you directly in your window and changes scope, deliverables, or dependencies, send Main a short delta (what changed, what is done, evidence, what remains) so Main updates \`CHARTER.md\` and notifies affected teammates.
5. **Log milestones:** Optionally append a dated one-liner to \`${logPath}\` when you finish a deliverable.
`;
}

/**
 * Writable Personal Notebook (`members/<role>.md`).
 * Owned strictly by this specialist for running notes, findings, and open questions.
 */
export function renderMemberNotebook({ squadName, workspace, seat, expert, frozenBriefPath, charterPath, logPath, artifactsDir }) {
  return `# Personal Notebook — ${expert.title} (Seat \`${seat.role}\`, Squad \`${squadName}\`)

- **Frozen Launch Brief (read-only):** \`${frozenBriefPath}\`
- **Shared Charter (read-only, Main updates):** \`${charterPath}\`
- **Checkout:** \`${workspace}\`
- **Bulletin Board (append-only):** \`${logPath}\`
- **Shared Deliverables Folder:** \`${artifactsDir}\`

## Current Deliverable & Latest Handback
_Record your latest verified output, evidence (tests/commands), and any unconfirmed work here._

## Running Notes & Open Questions
_Keep concise, up-to-date findings, file paths, and open blockers here so you recover cleanly after compaction or wake._
`;
}

// Backward-compatible alias if any caller still imports renderMemberBrief
export function renderMemberBrief(opts) {
  return renderFrozenSeatBrief(opts);
}

export function renderKickoffMessage({ squadName, seat, charterPath, logPath, artifactsDir }) {
  const frozenBrief = seat.frozenBriefPath || seat.briefPath;
  const notebook = seat.notesPath || seat.briefPath;
  return [
    `You are "${seat.role}" (${seat.expert}) in squad "${squadName}".`,
    `Read your frozen brief (${frozenBrief}) and the squad charter (${charterPath}) now, and re-read them after any compaction or wake.`,
    `Write your running notes only in your personal notebook (${notebook}). Shared log: ${logPath} | Deliverables: ${artifactsDir}`,
    `If the Captain steers you directly and changes scope or dependencies, report the material delta to Main.`,
    `Reply with a 1-line ack confirming your remit.`,
  ].join('\n');
}

export function renderRegroupMessage({ squadName, seat, charterPath, focus, latestCheckpointPath }) {
  const frozenBrief = seat.frozenBriefPath || seat.briefPath;
  const focusLine = focus ? ` Today's focus: ${focus}` : '';
  const cpLine = latestCheckpointPath ? ` Latest checkpoint: ${latestCheckpointPath}.` : '';
  return `Squad "${squadName}" is regrouping. Re-read your frozen brief (${frozenBrief}) and the latest charter (${charterPath}) before acting.${cpLine}${focusLine} Reply with a 1-line ack when caught up.`;
}

function formatGitEvidenceLine(ev) {
  if (!ev?.isGit) return '_non-Git directory_';
  const commitLabel = ev.commit || 'unborn';
  const dirtyLabel =
    ev.dirty === true
      ? '*(uncommitted changes present)*'
      : ev.dirty === false
        ? '*(clean working tree)*'
        : '*(working tree status unknown)*';
  return `\`${ev.branch || 'HEAD'}@${commitLabel}\` ${dirtyLabel}`;
}

function formatGitEvidenceCompact(ev) {
  if (!ev?.isGit) return 'non-Git';
  const commitLabel = ev.commit || 'unborn';
  const dirtySuffix = ev.dirty === true ? ' (dirty)' : ev.dirty === false ? '' : ' (dirty: unknown)';
  return `${ev.branch || 'HEAD'}@${commitLabel}${dirtySuffix}`;
}

export function renderCheckpointMarkdown(cp) {
  const ev = cp.checkoutEvidence || {};
  const revLine = formatGitEvidenceLine(ev);

  const listOrNone = (items, fmt = (x) => `- ${x}`) =>
    Array.isArray(items) && items.length > 0 ? items.map(fmt).join('\n') : '- _None recorded._';

  return `# Checkpoint ${cp.checkpointId} — Squad \`${cp.squadName}\`

- **Mission ID:** \`${cp.missionId}\`
- **Recorded:** ${cp.createdAt}
- **Author:** ${cp.author || 'Main'}
- **Checkout:** \`${ev.checkout || cp.workspace}\` (${revLine})
- **Next Action:** Continue (windows left running — Checkpoint never closes seats)

## Summary
${cp.summary || '_No summary provided._'}

## Completed & Verified
${listOrNone(cp.completed)}

## In Progress / Unverified
${listOrNone(cp.inProgress)}

## Open Questions & Blockers
${listOrNone(cp.openQuestions)}

## Loose Ends Tracked
${listOrNone(cp.looseEnds, (l) => `- **${l.id}** (${l.area || 'general'} · owner: ${l.owner || 'unassigned'}): ${l.text}${l.clearingCondition ? ` — _Done when:_ ${l.clearingCondition}` : ''}`)}
`;
}

/**
 * Bias-free handoff brief built directly from a Checkpoint for briefing a
 * replacement specialist or an independent fresh reviewer (no predecessor chat dump).
 */
export function renderReplacementBrief({ squadName, role, expertId, seat, checkpoint, charterPath, logPath, artifactsDir }) {
  const ev = checkpoint.checkoutEvidence || {};
  const rev = formatGitEvidenceCompact(ev);
  const frozenBrief = seat?.frozenBriefPath || null;
  const notesPath = seat?.notesPath || seat?.briefPath || null;
  return [
    `Handoff brief for ${role ? `seat "${role}"` : 'independent reviewer'}${expertId ? ` (${expertId})` : ''} on squad "${squadName}".`,
    `Checkout: ${ev.checkout || checkpoint.workspace} (${rev}).`,
    frozenBrief ? `Frozen Role Brief (read-only): ${frozenBrief}` : null,
    notesPath ? `Personal Notebook (write here): ${notesPath}` : null,
    `Checkpoint (${checkpoint.checkpointId}): ${checkpoint.filePath}`,
    `Shared Charter: ${charterPath} | Log: ${logPath} | Deliverables: ${artifactsDir}`,
    checkpoint.summary ? `Current state: ${checkpoint.summary}` : null,
    checkpoint.openQuestions?.length ? `Open questions: ${checkpoint.openQuestions.join('; ')}` : null,
    `Start from verified evidence in the checkpoint and charter—verify claims independently rather than assuming prior conclusions.`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function renderCloseoutMarkdown(closeout) {
  const ev = closeout.checkoutEvidence || {};
  const revLine = formatGitEvidenceLine(ev);

  const listOrNone = (items, fmt = (x) => `- ${x}`) =>
    Array.isArray(items) && items.length > 0 ? items.map(fmt).join('\n') : '- _None._';

  const seatLines = (closeout.seatDispositions || []).map((s) => {
    const err = s.error ? ` — error: ${s.error}` : '';
    return `- \`${s.role}\` (${s.peerName}, id=\`${s.peerId || 'unbound'}\`): **${s.disposition}**${err}`;
  });

  return `# Closeout ${closeout.closeoutId} — Squad \`${closeout.squadName}\`

- **Mission ID:** \`${closeout.missionId}\`
- **Sealed:** ${closeout.sealedAt}
- **Work Outcome:** \`${closeout.workOutcome}\` *(separate from window closure state)*
- **Window Closure State:** \`${closeout.closureState}\`
- **Checkout:** \`${ev.checkout || closeout.workspace}\` (${revLine})
${closeout.acceptedUncertainty ? `- **Accepted Uncertainty:** ${closeout.acceptedUncertainty}\n` : ''}
## Outcome Summary
${closeout.summary || '_No outcome summary provided._'}

## Key Changes & Decisions
${listOrNone(closeout.changes)}

## Deliberate Loose Ends Carried Forward
${listOrNone(closeout.looseEnds, (l) => `- **${l.id}** (${l.area || 'general'} · owner: ${l.owner || 'unassigned'}): ${l.text}${l.clearingCondition ? ` — _Done when:_ ${l.clearingCondition}` : ''}`)}

## Approved Project Lessons Saved
${listOrNone(closeout.approvedLessons, (l) => `- **${l.id}** (${l.area || 'general'}): ${l.text}${l.when ? ` — _When:_ ${l.when}` : ''}`)}

## Verified Seat Dispositions
${seatLines.length ? seatLines.join('\n') : '- _No bound seats._'}
`;
}

export function formatLogEntry({ timestamp = new Date().toISOString(), who, text }) {
  const cleanText = String(text).replace(/\r?\n/g, ' ').trim();
  return `- **[${timestamp}] [${who}]** ${cleanText}\n`;
}
