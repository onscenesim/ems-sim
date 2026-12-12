'use strict';

const { actionClause, procedureTargets } = require('./procedure-targets');
const { patientOf } = require('./vascular-access');

const armSide = target => /^(left|right) (?:arm|side)$/.exec(target || '')?.[1];

// The newly recognized bare acronym must not turn route/state prose into care.
function bareIVOrder(clause) {
  const order = clause.replace(/\b(?:bilateral(?:ly)?|bilat|both|please)\b/gi, '').replace(/\s+/g, ' ').trim();
  const site = '(?:(?:in|on|the)\\s+)*(?:left|right|other|opposite|contralateral)\\s+(?:arm|side)';
  return /\b(?:start|place|insert|attempt|try|retry|reattempt|obtain|establish|get|perform|do)\b/i.test(order)
    || new RegExp(`^(?:${site}\\s+)?ivs?(?:\\s+${site})?(?:\\s+(?:for|in|on|to)\\s+patient\\s+\\d+)?$`, 'i').test(order);
}

// Older sessions can contain an unanswered, model-generated site question.
// Resolve only the immediately pending question; an unrelated "left" is not care.
function resolveIVClarification(text, turns = [], focus = 'patient_1') {
  const answer = /^\s*(left|right|other)(?:\s+arm)?[.!]?\s*$/i.exec(text);
  const last = turns.at(-1);
  if (!answer || !last || last.report || last.skip
      || (last.patientFocus?.id || 'patient_1') !== focus
      || last.rolls?.some(r => r.procedure_id === 'peripheral_iv')
      || !/\b(?:iv|intravenous)\b/i.test(last.assistant || '')
      || !/\bleft\b[^?\n]*\bright\b[^?\n]*\?|\bright\b[^?\n]*\bleft\b[^?\n]*\?/i.test(last.assistant || '')) return text;
  return `${answer[1]} arm IV`;
}

function lastIVArm(turns, patient) {
  for (const turn of [...turns].reverse()) {
    for (const roll of [...(turn.rolls || [])].reverse()) {
      if (roll.procedure_id !== 'peripheral_iv' || roll.no_roll
          || patientOf(roll) !== patient) continue;
      const side = armSide(roll.target);
      if (side) return side;
      // Backward compatibility for real rolls recorded before targets existed.
      const sites = procedureTargets(turn.user || '', 0, 0, 'peripheral_iv');
      if (sites.length === 1 && armSide(sites[0])) return armSide(sites[0]);
      return null;
    }
  }
  return null;
}

// Select before rolling so dice, narration, access and future relative orders
// share the same target. Failed attempts live in turn history, not access.
function resolveIVTargets(entry, text, access = [], turns = []) {
  if (entry.proc.id !== 'peripheral_iv') return { entry };
  const clause = actionClause(text, entry.orderIndex, entry.matchedKey.length);
  const patient = entry.patient || 'patient_1';
  let targets = entry.targets || [];
  const relative = /\b(?:other|opposite|contralateral)\s+(?:arm|side)\b/i.test(clause);
  if (relative) {
    const previous = lastIVArm(turns, patient);
    if (!previous) return { reason: 'No previous IV arm is recorded for this patient. Ask which arm; no attempt occurred.' };
    targets = [previous === 'left' ? 'right arm' : 'left arm'];
  }
  // Non-arm orders retain their own site semantics (scalp, foot, EJ, etc.).
  if (!targets.length && /\b(?:scalp|foot|feet|neck|jugular|ej|antecubital)\b/i.test(clause)) return { entry };
  const unavailable = side => access.some(line => patientOf(line) === patient
    && line.kind === 'IV' && armSide(line.target) === side
    && ['patent', 'marginal', 'blown'].includes(line.status));
  if (!targets.length) {
    const excluded = side => new RegExp(`\\b(?:avoid|skip|not|no)\\s+(?:the\\s+)?${side}\\s+arm\\b`, 'i').test(clause);
    const side = ['left', 'right'].find(side => !unavailable(side) && !excluded(side));
    if (!side) return { reason: 'No eligible arm is available for a routine IV placement. Explain the recorded sites and ask for an alternative site; no attempt occurred.' };
    targets = [`${side} arm`];
  }
  const eligible = targets.filter(target => !armSide(target) || !unavailable(armSide(target)));
  return eligible.length ? { entry: { ...entry, targets: eligible },
    ...(eligible.length < targets.length ? { reason: 'An ordered IV arm already has recorded usable or blown access; that arm was not reattempted.' } : {}) }
    : { reason: 'The ordered IV arm already has recorded usable or blown access. Choose an eligible alternative site; no attempt occurred.' };
}

function ivNarrationIssues(reply, rolls) {
  if (!rolls.some(r => r.procedure_id === 'peripheral_iv')) return [];
  return /\bleft\b[^?\n]*\bright\b[^?\n]*\?|\bright\b[^?\n]*\bleft\b[^?\n]*\?/i.test(reply)
    && /\b(?:iv|intravenous)\b/i.test(reply)
    ? ['IV site selection is already resolved in the server roll. Execute and narrate that attempt and its outcome; do not ask the provider to choose an arm.'] : [];
}

module.exports = { bareIVOrder, resolveIVClarification, resolveIVTargets, ivNarrationIssues };
