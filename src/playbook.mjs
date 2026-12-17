import fs from 'node:fs';
import path from 'node:path';
import { getHousePlaybookPath } from './paths.mjs';

function parseBulletLines(sectionText) {
  return String(sectionText || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^[-*]\s+/, '').trim())
    .filter(Boolean);
}

/**
 * Parse an optional House Playbook (`~/.pi-squads/house-playbook.md`).
 * Supports two clear sections:
 *   - `## MUST Rules` (always sits at the top of every frozen brief; cannot be overridden)
 *   - `## House Defaults` (fallback working style; projects or missions can adjust)
 */
export function parseHousePlaybook(markdown) {
  const normalized = String(markdown || '').replace(/\r\n/g, '\n');
  const sections = { must: [], defaults: [], unknownHeadings: [] };
  let current = null;

  for (const rawLine of normalized.split('\n')) {
    const headingMatch = /^##\s+(.+)$/.exec(rawLine.trim());
    if (headingMatch) {
      const heading = headingMatch[1].trim().toLowerCase();
      if (heading === 'must rules' || heading === 'must' || heading === 'non-negotiables') {
        current = 'must';
      } else if (heading === 'house defaults' || heading === 'defaults' || heading === 'working defaults') {
        current = 'defaults';
      } else {
        current = 'unknown';
        sections.unknownHeadings.push(headingMatch[1].trim());
      }
      continue;
    }
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('<!--')) continue;
    const item = trimmed.replace(/^[-*]\s+/, '').trim();
    if (!item) continue;
    if (current === 'must') sections.must.push(item);
    else if (current === 'defaults') sections.defaults.push(item);
  }

  return sections;
}

export function loadHousePlaybook(env = process.env) {
  const filePath = getHousePlaybookPath(env);
  if (!fs.existsSync(filePath)) {
    return {
      exists: false,
      filePath,
      mustRules: [],
      houseDefaults: [],
      warnings: [],
    };
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = parseHousePlaybook(raw);
  const warnings = parsed.unknownHeadings.map(
    (h) => `House Playbook (${filePath}) has unrecognized section "## ${h}". Expected "## MUST Rules" or "## House Defaults".`
  );
  return {
    exists: true,
    filePath,
    mustRules: parsed.must,
    houseDefaults: parsed.defaults,
    warnings,
  };
}

export function saveHousePlaybook({ mustRules = [], houseDefaults = [], env = process.env } = {}) {
  const filePath = getHousePlaybookPath(env);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const cleanMust = mustRules.map((r) => String(r).trim()).filter(Boolean);
  const cleanDefaults = houseDefaults.map((r) => String(r).trim()).filter(Boolean);
  const lines = [
    '# House Playbook',
    '',
    '<!-- MUST Rules sit at the top of every frozen brief and cannot be overridden by specialists or mission prose. -->',
    '## MUST Rules',
    ...(cleanMust.length ? cleanMust.map((r) => `- ${r}`) : ['- _None configured._']),
    '',
    '<!-- House Defaults are fallback working style rules that a project or mission can adjust. -->',
    '## House Defaults',
    ...(cleanDefaults.length ? cleanDefaults.map((r) => `- ${r}`) : ['- _None configured._']),
    '',
  ];
  // Avoid saving placeholder text as actual rules
  const content = [
    '# House Playbook',
    '',
    '## MUST Rules',
    ...cleanMust.map((r) => `- ${r}`),
    '',
    '## House Defaults',
    ...cleanDefaults.map((r) => `- ${r}`),
    '',
  ].join('\n');
  void lines;
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
  return loadHousePlaybook(env);
}

/**
 * Lightweight pre-launch conflict check: flags when mission prose explicitly asks
 * to bypass/ignore a House MUST rule or directly asks to perform a "never <action>" rule.
 * (Honest limit: prompt rules guide behavior; real enforcement lives in host permissions.)
 */
export function detectMustRuleConflicts(mustRules = [], { goal = '', doneWhen = '', outOfBounds = '' } = {}) {
  if (!Array.isArray(mustRules) || mustRules.length === 0) return [];
  const missionText = `${goal}\n${doneWhen}\n${outOfBounds}`.trim();
  if (!missionText) return [];
  const lowerMission = missionText.toLowerCase();
  const conflicts = [];

  for (const rule of mustRules) {
    const cleanRule = String(rule || '').trim();
    if (!cleanRule) continue;
    const lowerRule = cleanRule.toLowerCase();

    // 1. Explicit bypass phrases referencing house rules / must rules
    if (/\b(ignore|bypass|override|skip)\b.{0,30}\b(house|must)\s+rule/i.test(missionText)) {
      conflicts.push({
        rule: cleanRule,
        reason: 'Mission instructions appear to ask to bypass or override a House MUST rule.',
      });
      continue;
    }

    // 2. "Never <verb phrase>" or "Do not <verb phrase>" contradicted in mission goal/doneWhen
    const forbidMatch = /^(?:never|do not|don't)\s+([a-z0-9][a-z0-9\s/-]{3,60})/i.exec(lowerRule);
    if (forbidMatch) {
      const forbiddenPhrase = forbidMatch[1]
        .replace(/[.,;].*$/, '')
        .trim();
      const keywords = forbiddenPhrase
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !['with', 'from', 'that', 'this', 'into', 'without', 'before', 'after', 'your'].includes(w));
      if (keywords.length >= 2) {
        const hitCount = keywords.filter((kw) => lowerMission.includes(kw)).length;
        const negatedInMission = new RegExp(`\\b(never|do not|don't|avoid|without)\\b.{0,25}\\b${keywords[0]}\\b`, 'i').test(lowerMission);
        if (hitCount >= Math.min(2, keywords.length) && !negatedInMission) {
          conflicts.push({
            rule: cleanRule,
            reason: `Mission text appears to conflict with House MUST rule ("${cleanRule}"). Confirm with Captain before launching.`,
          });
        }
      }
    }
  }

  return conflicts;
}

export { parseBulletLines };
