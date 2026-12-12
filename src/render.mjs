export function renderRosterTable(seats) {
  const rows = seats.map((s) => {
    const title = s.expertTitle ? `${s.expertTitle} (\`${s.expert}\`)` : `\`${s.expert}\``;
    const state = s.state || 'pending';
    return `| \`${s.role}\` | ${title} | \`${s.runtime}\` | \`${state}\` | \`${s.peerName}\` | \`${s.briefPath}\` |`;
  });
  return [
    '| Role | Expert | Runtime | State | Peer Name | Member Notes |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}

export function renderCharter({ squadName, workspace, goal, seats, createdAt, logPath, artifactsDir }) {
  return `# Squad Charter — ${squadName}

> **Ownership rule:** Only **Main** updates this file. All squad members read it as the shared source of truth.

- **Workspace:** \`${workspace}\`
- **Created:** ${createdAt}
- **Bulletin board (append-only):** \`${logPath}\`
- **Shared deliverables folder:** \`${artifactsDir}\`

## Goal
${goal || '_Describe the shared mission and what "done" looks like here._'}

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

export function renderMemberBrief({ squadName, workspace, seat, expert, charterPath, logPath, artifactsDir }) {
  const refsSection = expert.refs.length
    ? `\n## Suggested References\n${expert.refs.map((r) => `- \`${r}\``).join('\n')}\n`
    : '';

  return `# ${expert.title} — Seat \`${seat.role}\` (Squad \`${squadName}\`)

- **Squad:** \`${squadName}\`
- **Peer Name:** \`${seat.peerName}\`
- **Expert Profile:** \`${expert.id}\` (${expert.source})
- **Workspace:** \`${workspace}\`
- **Shared Charter (read-only):** \`${charterPath}\`
- **Bulletin Board (append-only):** \`${logPath}\`
- **Shared Deliverables Folder:** \`${artifactsDir}\`

## Your Operating Contract
${expert.body}
${refsSection}
## Squad Working Rules
1. **Re-read this file and \`CHARTER.md\`** after any compaction or wake before taking action.
2. **Write only to your own file** (below under *Running Notes*) and drop finished deliverables in \`${artifactsDir}\` (or the workspace path explicitly requested by the user/Main).
3. **Never edit \`CHARTER.md\` or another member's file directly.** Report verified findings and proposed decisions back to **Main** so Main updates \`CHARTER.md\`.
4. **Log milestones:** Optionally append a single dated line at the bottom of \`${logPath}\` when you complete a deliverable.

## Running Notes
_Keep concise, up-to-date findings, open questions, and file paths here so you can recover cleanly after compaction or wake._
`;
}

export function renderKickoffMessage({ squadName, seat, charterPath, logPath, artifactsDir }) {
  return [
    `You are "${seat.role}" (${seat.expert}) in squad "${squadName}".`,
    `Read your brief (${seat.briefPath}) and the squad charter (${charterPath}) now, and re-read them after any compaction or wake.`,
    `Shared log: ${logPath} | Deliverables: ${artifactsDir}`,
    `Reply with a 1-line ack confirming your remit.`,
  ].join('\n');
}

export function renderRegroupMessage({ squadName, seat, charterPath, focus }) {
  const focusLine = focus ? ` Today's focus: ${focus}` : '';
  return `Squad "${squadName}" is regrouping. Re-read your brief (${seat.briefPath}) and the latest charter (${charterPath}) before acting.${focusLine} Reply with a 1-line ack when caught up.`;
}

export function formatLogEntry({ timestamp = new Date().toISOString(), who, text }) {
  const cleanText = String(text).replace(/\r?\n/g, ' ').trim();
  return `- **[${timestamp}] [${who}]** ${cleanText}\n`;
}
