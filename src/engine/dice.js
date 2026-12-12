'use strict';

const { INTERVENTIONS, SPLINT_SITES } = require('../data/interventions');
const { parseActions: hemorrhageActions, nonWoundCare } = require('./hemorrhage');
const { actionClause, SITE_PROCEDURES, procedureTargets, rollEntry } = require('./procedure-targets');
const { medicationPresentationAt } = require('./medication-route');
const { bareIVOrder, resolveIVTargets } = require('./iv-orders');
const { unavailableProcedure } = require('./equipment');
const { SHOCK_PROC_IDS } = require('./shock');
const { patientResolver } = require('./patient-records');
const { MEDICATION_ALIASES } = require('../../public/medication-aliases');
const { bestAccess, accessRemovals, removeAccess, addPlacement, needsAccess, heldMedication } = require('./vascular-access');
const SPLINT_SITE_PATTERN = new RegExp(
  `\\b(?:(left|right)\\s+)?(?:(?:distal|proximal|mid[- ]shaft)\\s+)*(${Object.keys(SPLINT_SITES).join('|')})\\b`, 'i');
const COLLAR_PATTERN = /\b(?:c[ -]collar|cervical collar|extrication collar)\b/i;
const MEDICATION_NAMES = new Map(Object.entries(MEDICATION_ALIASES).flatMap(
  ([name, aliases]) => aliases.map(alias => [alias.toLowerCase(), name])));
const { HARD_MODE_DC_PENALTY, BLACK_CLOUD_DC_PENALTY } = require('../data/config');

// ---------------------------------------------------------------------------
// Build detection index at startup.
// Each entry: { key, pattern, proc }
// Sorted longest-first so the first match is always the most specific.
//
// Pattern uses lookbehind/lookahead instead of includes() to prevent "io"
// matching inside "sedation", "medication", "region", etc.
// ---------------------------------------------------------------------------
const SYNONYM_MAP = new Map();   // key → proc  (kept for rollProcedure lookups)
const SYNONYM_WORDS = new Set(INTERVENTIONS.flatMap(proc =>
  [proc.id, ...proc.synonyms].flatMap(s => s.toLowerCase().match(/[a-z]+/g) || [])));
const DETECT_PATTERNS = [];      // [{ key, pattern, proc }]

// Must be declared before the registration loop so isSpecificSynonym()
// can safely reference SPECIFIC_EQUIPMENT during module initialization.
const SPECIFIC_EQUIPMENT = new Set([         // known brand/equipment names exempt from verb check
  // Procedure verbs — the word itself IS the order, no auxiliary verb needed.
  // Word-boundary regex means these only fire on the exact infinitive
  // ("intubate" yes, "intubated"/"intubating" no — protects against
  // descriptive past-tense narration accidentally rolling).
  'intubate', 'defibrillate', 'cardiovert', 'decompress', 'ventilate', 'suction',
  // Equipment & devices
  'yankauer', 'lucas', 'autopulse', 'ezio', 'fast1', 'king', 'igel',
  'lma', 'bvm', 'aed', 'narcan', 'epipen', 'zofran',
  'mainstem',
  'canthotomy', 'cantholysis',
  // Hemorrhage-control equipment and the common spellings users type for it.
  'tourniquet', 'tourniqet', 'tournquet', 'torniket', 'tourniquite',
  'tourniket', 'torniquet', 'turniquet',
  'pace', 'pacing', 'pacer',
  // Drug abbreviations — specific enough to fire without an admin verb
  'io',       // bare IO order — firefighter shorthand
  'epi',      // bare epi order — firefighter shorthand
  'txa',      // tranexamic acid
  'sux',      // succinylcholine
  'succs',    // succinylcholine (alternate)
  'roc',      // rocuronium
  'vec',      // vecuronium
  'amio',     // amiodarone
  'lido',     // lidocaine
  'bicarb',   // sodium bicarbonate
  'duoneb',   // albuterol + ipratropium
  'versed',   // midazolam
  'ativan',   // lorazepam
  'adenocard',// adenosine
  'lasix',    // furosemide
  'pitocin',  // oxytocin
  'cyanokit',  // hydroxocobalamin
  'albuterol',  // nebulizer -- specific enough to fire without verb
  'calcium',    // calcium chloride/gluconate -- bare order should fire
]);

for (const proc of INTERVENTIONS) {
  const register = (raw) => {
    const key = raw.toLowerCase().trim();
    if (SYNONYM_MAP.has(key)) return;
    SYNONYM_MAP.set(key, proc);
    // Strip articles BEFORE pattern construction so they become optional in
    // every position, even when the original synonym contains one. This makes
    // "place an IV" match "place IV" / "place an IV" / "place the IV" equally.
    const stripped = key.replace(/\s+(an?|the|another|second|additional)\s+/g, ' ').replace(/\s+/g, ' ').trim();
    // Lead counts are routinely typed with a hyphen (including phone-keyboard
    // Unicode hyphens) or no separator. Keep aliases and confirmation keys stable.
    const escaped = stripped.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\b(12|twelve)[ -]lead\b/g, '$1[\\s\\u002d\\u2010-\\u2014]*lead');
    // Use the normal alias registry for bilateral orders too. A modifier may
    // sit inside a phrase ("establish Bilat access"), alongside its articles.
    const plural = SITE_PROCEDURES.has(proc.id)
      ? escaped.replace(/\b(iv|io|tourniquet|tq|cat)$/i, '$1s?') : escaped;
    const gap = SITE_PROCEDURES.has(proc.id)
      ? '\\s+(?:(?:an?|the|another|second|additional|bilateral(?:ly)?|bilat)\\s+)*'
      : '\\s+(?:an?\\s+|the\\s+|another\\s+|second\\s+|additional\\s+)?';
    let flexible = plural.replace(/\\? /g, gap);
    if (proc.id === 'splinting' && key.startsWith('splint the ')) {
      flexible = flexible.replace(`splint${gap}`, `splint${gap}(?:(?:left|right|distal|proximal|mid[- ]shaft)\\s+)*`);
    }
    // Word-boundary via lookbehind/lookahead — handles hyphens and acronyms
    const pattern = new RegExp(`(?<![a-z0-9])${flexible}(?![a-z0-9])`, 'i');
    // Precompute specificity using the ORIGINAL raw string so uppercase acronyms
    // (BGL, SpO2, IV, EtCO2, AED, etc.) are treated as specific and don't
    // require an admin verb. After toLowerCase() they look like plain words.
    const specific = isSpecificSynonym(raw.trim());
    DETECT_PATTERNS.push({ key, pattern, proc, specific });
  };
  register(proc.id);
  for (const syn of proc.synonyms) register(syn);
}
// Bilateral is a target modifier, not extra procedure specificity. Otherwise
// the generic "bilateral access" alias can consume "IO Bilateral access"
// before the more specific IO-access alias gets a chance to match it.
const specificity = entry => SITE_PROCEDURES.has(entry.proc.id)
  ? entry.key.replace(/\b(?:bilateral(?:ly)?|bilat)\s*/gi, '').length : entry.key.length;
DETECT_PATTERNS.sort((a, b) => specificity(b) - specificity(a));

// A shared ECG noun applies to both placements: "right sided and posterior
// 12-lead". Match the whole pair before individual aliases can consume it so
// both views inherit the same negation, review and confirmation context.
const ECG_NOUN = '(?:(?:12|twelve)[\\s\\u002d\\u2010-\\u2014]*leads?(?:\\s+(?:ecgs?|ekgs?))?|ecgs?|ekgs?|leads?|tracings?)';
const ECG_RIGHT = '(?:right|rt|r)\\.?[\\s\\u002d\\u2010-\\u2014]*(?:sided|side)';
const ECG_POSTERIOR = '(?:posterior|post)(?:[ -]sided)?';
const ECG_JOIN = '\\s*(?:,?\\s*(?:and|&|\\+|/|as\\s+well\\s+as)|,)\\s*(?:a\\s+|the\\s+)?';
for (const [first, second, ids] of [
  [ECG_RIGHT, ECG_POSTERIOR, ['right_sided_ecg', 'posterior_ecg']],
  [ECG_POSTERIOR, ECG_RIGHT, ['posterior_ecg', 'right_sided_ecg']],
]) {
  const body = `(?:${ECG_NOUN}\\s+(?:with\\s+)?)?${first}(?:\\s+${ECG_NOUN})?${ECG_JOIN}${second}(?:\\s+${ECG_NOUN})?`;
  DETECT_PATTERNS.unshift({
    key: 'right sided and posterior ECG',
    pattern: new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`, 'i'),
    proc: INTERVENTIONS.find(p => p.id === ids[0]),
    ecgProcedures: ids.map(id => INTERVENTIONS.find(p => p.id === id)),
    specific: true,
  });
}

// ---------------------------------------------------------------------------
// Fuzzy normalization — corrects misspellings before pattern matching.
// Only single-word synonyms with length ≥ 5 are indexed.
// Threshold: one edit; ambiguous corrections are left untouched.
// Short words (< 5 chars) are left exact-only to prevent false positives.
// ---------------------------------------------------------------------------

function editDistance(a, b, cap) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let corner = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const saved = prev[j];
      prev[j] = a[i-1] === b[j-1] ? corner : 1 + Math.min(corner, prev[j], prev[j-1]);
      corner = saved;
    }
  }
  return prev[b.length];
}

// Some single-word synonyms are too collision-prone to ever be a FUZZY TARGET:
// the edit-distance corrector will "fix" an unrelated valid word into them and
// roll the wrong — sometimes dangerous — intervention. Two classes:
//   • plain English words that are themselves common in orders/narration
//     ("strain" ← "restrain")
//   • minimal-pair drug names one edit from an everyday verb
//     ("activase" ← "activate"/"activated" — Activase is tPA; this both killed
//      cath-lab activation and made "activated charcoal" roll a thrombolytic)
// These still match when typed EXACTLY (they stay in DETECT_PATTERNS) — they are
// only barred from absorbing fuzzy corrections.
const FUZZY_TARGET_BLOCKLIST = new Set(['strain', 'activase']);

// Index: single-word synonyms ≥ 5 chars, keyed by first two chars for quick pruning
const FUZZY_INDEX = new Map();  // twoChar → [{ word, proc }]
for (const { key, proc } of DETECT_PATTERNS) {
  if (key.includes(' ') || key.length < 5) continue;
  if (FUZZY_TARGET_BLOCKLIST.has(key)) continue;
  const bucket = key.slice(0, 2);
  if (!FUZZY_INDEX.has(bucket)) FUZZY_INDEX.set(bucket, []);
  FUZZY_INDEX.get(bucket).push({ word: key, proc });
}

// Valid words that must NEVER be treated as a misspelling (defense in depth on
// the INPUT side, complementing the target blocklist above). Even if a future
// synonym lands within edit distance of these, they pass through untouched.
const FUZZY_INPUT_BLOCKLIST = new Set([
  'activate', 'activated', 'activates', 'activating', 'activation',
  'restrain', 'restrained', 'restrains', 'restraining',
]);

// Cap fuzzy correction at a SINGLE edit, regardless of length. Real-world drug
// misspellings are overwhelmingly one error ("epinephrin", "amioderone",
// "midazlam" — all edit distance 1). Allowing distance 2 on long words turned
// ordinary English into unrelated drugs by deleting/altering a couple letters
// ("breathing" -> "brethine"/terbutaline, "restrain" -> "strain"), phantom-
// logging meds into the debrief. One-edit correction keeps the genuine typo
// fixes while removing that whole class of two-edit false positives.
function fuzzyThreshold(len) {
  return len < 5 ? 0 : 1;
}

// Dictation can split a device name into ordinary words. Limit corrections to
// known equipment and leave literal eye-care instructions alone.
function normalizeDictatedEquipment(text) {
  return text.replace(/\b(?:eye[ -]?gel|i gel)\b/gi, (match, offset) => {
    const before = text.slice(0, offset).split(/[.;!?\n]/).at(-1);
    const after = text.slice(offset + match.length).split(/[.;!?\n]/)[0];
    if (/\b(?:eyes?|eyelids?|ocular|ophthalmic|cornea\w*|lubricat\w*|ointment|conjunctiv\w*)\b/i.test(before + ' ' + after)) return match;
    if ((!before.trim() && !after.trim())
        || /\b(?:place|insert|drop|use|attempt|retry|size|airway|keep|remove|swap|exchange|replace|throw in|put in|put|placing|inserting)\b/i.test(before)
        || /^\s+(?:airway|size\b)/i.test(after)) return 'igel';
    return match;
  }).replace(/\b(?:b v m|o p a|n p a|l m a|s g a|c p r|e k g|e c g)\b/gi,
    letters => letters.replaceAll(' ', '').toUpperCase())
    .replace(/\be t tube\b/gi, 'ET tube')
    .replace(/\b(?:see|c)[ -]pap\b/gi, 'CPAP');
}

/**
 * Replace individual misspelled tokens in `text` with their closest known
 * synonym. Only substitutes if the best match is within threshold AND the
 * word doesn't already match exactly.
 */
function normalizeForDetection(text) {
  // Narrow keyboard-neighbor typo from a reported retry; do not fuzzy-correct
  // arbitrary short words or reinterpret unrelated semicolon-separated orders.
  return normalizeDictatedEquipment(text).replace(/\b(12|twelve)([\s\-\u2010-\u2014]*);ead\b/gi, '$1$2lead')
    // The period in this common abbreviation is not a sentence boundary.
    .replace(/\bbilat\.(?=\s|$)/gi, 'bilat')
    .replace(/\b[a-zA-Z]{5,}\b/g, token => {
    const lower = token.toLowerCase();
    // Preserve all words in exact phrases, including packing, section, and delivery.
    if (SYNONYM_WORDS.has(lower)) return token;
    // Valid word that collides with a synonym under edit distance — never rewrite
    if (FUZZY_INPUT_BLOCKLIST.has(lower)) return token;
    const threshold = fuzzyThreshold(lower.length);
    if (threshold === 0) return token;
    // Only accept a unique closest spelling.
    let bestWord = null, bestDist = threshold + 1, ambiguous = false;
    for (const entries of FUZZY_INDEX.values()) {
      for (const { word } of entries) {
        if (Math.abs(word.length - lower.length) > threshold) continue;
        const d = editDistance(lower, word, threshold);
        if (d > 0 && d < bestDist) { bestWord = word; bestDist = d; ambiguous = false; }
        else if (d === bestDist && word !== bestWord) ambiguous = true;
      }
    }
    return (!ambiguous && bestWord) || token;
  });
}


// ---------------------------------------------------------------------------
// Administration verbs — required before a SINGLE-WORD medication synonym
// fires a roll. Multi-word synonyms ("give epi", "push the epi") already
// contain the verb, so they bypass this check.
// ---------------------------------------------------------------------------
// Past-tense forms (gave, pushed, administered …) are intentionally excluded —
// they indicate reporting ('we gave epi') rather than ordering ('give epi').
const ADMIN_VERB_RE = /\b(restart|reapply|reinsert|replace|resume|transfus(?:e|ing)|appl(?:y|ying)|instill(?:s|ing)?|give|giving|push(ing)?|administer(ing)?|inject(ing)?|insert(ing)?|hang(ing)?|start(ing)?(?:\s+the\s+\w+)?|dose|dosing|spray(ing)?|running?\s+the|hang(ing)?\s+the|attempt(ing)?|retry(ing)?|tr(?:y|ying)|plac(?:e|ing)|obtain(ing)?|establish(ing)?|get(ting)?|do(?:ing)?|perform(ing)?|set(ting)?\s+up|go(?:ing)?\s+for\s+(?:(?:a|an|the)\s+)?|I(?:'m| am)\s+going\s+to\s+give|I(?:'m| am)\s+giving|followed\s+by|in\s+addition\s+to|as\s+well\s+as|and\s+then|then\s+give|also\s+give|also\s+push|also\s+administer|along\s+with|begin(ning)?|titrat(e|ing)|connect(ing)?|run(ning)?|infus(e|ing)|drip(ping)?|bolus(ing)?|sedat(?:e|ing)|paralyz(?:e|ing)|premedicat(?:e|ing)|treat(?:ing)?\s+with|medicat(?:e|ing))\b/i;

// Oxygen device changes are administration orders without a generic "give" verb.
// Keep this gate local to oxygen so "switch" cannot authorize unrelated drugs.
const OXYGEN_ORDER_RE = /\b(?:switch(?:ing)?|chang(?:e|ing)|transition(?:ing)?|wean(?:ing)?|increas(?:e|ing)|decreas(?:e|ing)|turn(?:ing)?|put(?:ting)?|pre[ -]?oxygenat(?:e|ing|ion)|pre[ -]?ox)\b/i;

function isSamplingCannula(text,start,length,key) {
  if(!/^(?:nc|nasal can(?:nula|ula|nulla))$/i.test(key))return false;
  // Bound the context to this device's clause, not a separate oxygen order.
  const before=text.slice(0,start).split(/[,;.!?\n]|\b(?:and|then|but|also)\b/i).at(-1);
  const after=text.slice(start+length).split(/[,;!?\n]|\.(?!\d)|\b(?:and|then|but|also)\b/i)[0];
  const clause=(before+' '+key+after).replace(/₂/g,'2');
  const sampling=/\b(?:etco[2₂]|end[ -]?tidal(?: co[2₂])?|capnograph\w*|capnometry|sidestream|sampling)\b/i.test(clause);
  // A specified delivery flow makes a combined sampling/O2 cannula an oxygen
  // order too. Bare ETCO2 NC, including "apply", only places the monitor.
  const flowMatch=/\b(\d+(?:\.\d+)?)\s*(?:lpm|l\s*\/\s*min|lit(?:er|re)s?(?:\s*(?:per|\/)\s*min(?:ute)?)?|l)\b/i.exec(clause)
    || /^\s*(?:at|to|@)\s*(\d+(?:\.\d+)?)\b/i.exec(after);
  return sampling&&!(flowMatch&&Number(flowMatch[1])>0);
}

/**
 * Detect a procedure from user text.
 * Uses word-boundary patterns; single-word medication synonyms require
 * an explicit administration verb.
 */
// Single-word synonyms that are plain English words can produce false
// positives when a user explains or discusses a concept rather than
// performing it ("they'll suction the air out") → should not roll).
// Equipment names, acronyms, and multi-word phrases are specific enough
// to fire without a verb check.
// (PLAIN_WORD_RE and SPECIFIC_EQUIPMENT declared above the registration loop.)

function isSpecificSynonym(key) {
  if (key.includes(' '))   return true;   // multi-word → specific
  if (!/^[a-z]/.test(key)) return true;   // starts uppercase / acronym → specific
  if (/[0-9\-]/.test(key)) return true;   // contains digits or hyphens → equipment
  if (SPECIFIC_EQUIPMENT.has(key.toLowerCase())) return true;
  return false;
}

// Negation tokens that, when they immediately precede a procedure keyword,
// indicate the user is talking about NOT doing it — suppress the roll.
// `stop/halt/cease/pause/quit` suppress an order to CEASE an in-progress
// intervention ("stop CPR while I get a line") — without them, "stop CPR" matched
// the bare "cpr" keyword and phantom-rolled a compression attempt. Safe to add:
// the hemorrhage-control synonym is "control the bleeding", so "stop the bleeding"
// does not collide here.
const NEGATION_RE = /\b(no|not|don'?t|doesn'?t|isn'?t|won'?t|wouldn'?t|without|lack(?:s|ing|ed)?|denies?|denied|skip(?:ped|ping)?|cancel(?:led|ling)?|hold(?:ing)?|avoid(?:ed|ing)?|stage(?:d|s|ing)?|prep(?:ped|ping)?|staging|standby|stand-by|remove(?:d|s|ing)?|remov(?:e|ing)|pull(?:ed|ing|s|ing\s+out)?|discontinue(?:d|s|ing)?|disconnect(?:ed|s|ing)?|d\/c|stop(?:ped|ping)?|halt(?:ed|ing)?|cease(?:d|ing)?|paus(?:e|ed|ing)|quit(?:ting)?)\b/i;

// Route qualifier prepositions: when immediately preceding a device/access synonym,
// the user is specifying an admin route ("push epi through the IO"), not placing new access.
const ROUTE_QUALIFIER_RE = /\b(?:through|via|into|from|out\s+of)\s*(?:(?:the|an?|my|both|bilateral|bilat|existing|established|patent|working|previously|placed|\d+|gauge|g)\s+)*$/i;

// Contingent / hypothetical phrasing — the action is NOT a committed order this
// turn. Rolling these produced phantom outcomes ("if respiratory depression, give
// narcan" rolled narcan; "IV or IO if needed" rolled both; "consider sedation"
// rolled the sedative) that were then logged into the objective debrief log even
// though the action never happened. Scanned across the match's whole sentence.
const HEDGE_RE = /\b(?:if\s+(?:needed|necessary|required|indicated|warranted|appropriate|tolerated)|as\s+needed|prn|consider(?:ing)?|in\s+case\b|in\s+the\s+event|(?:may|might|would|could)\s+(?:need|want|have)\s+to|anticipat\w+|be\s+(?:ready|prepared)|get\s+ready|stand(?:ing)?\s+by|standby|prepared?\s+to)\b/i;

// Interrogative verbs that turn a following "if" into an embedded QUESTION
// ("ask if she's allergic", "check if there's a pulse") rather than a conditional
// order — these must NOT suppress a later action in the same sentence.
const INTERROG_BEFORE_IF_RE = /\b(?:ask(?:s|ed|ing)?|know|knows|knew|wonder(?:s|ing|ed)?|see|seeing|saw|check(?:s|ed|ing)?|determine|find\s+out|finding\s+out|tell|told|confirm(?:s|ed|ing)?|verif(?:y|ies|ied|ying)|assess(?:es|ed|ing)?|figure\s+out|unsure|not\s+sure|question(?:s|ed|ing)?)\b[^.;!?]*$/i;

// Past-tense / reporting context words that indicate the player is describing
// something already done rather than ordering it now.
const PAST_CONTEXT_RE = /\b(gave|administered|was\s+given|had\s+received|received|already\s+(?:gave|given|pushed|administered|established|placed|started|performed)|after\s+\d[\d.]*\s*(?:mg|ml|mcg|g|mEq)|was\s+(?:doing|performing|in|on)|had\s+(?:been|started)|were\s+(?:doing|performing|on)|had\s+CPR|did\s+CPR|performed\s+CPR|did\s+compressions|were\s+doing\s+compressions)\b/i;

/**
 * Returns true if the procedure match at matchStart is inside a sentence that
 * is clearly reporting past administration rather than ordering it.
 * Used as an extra guard for multi-word synonyms (which bypass ADMIN_VERB_RE).
 */
function isPastContext(text, matchStart) {
  const before = text.slice(0, matchStart);
  let sentStart = 0;
  for (const ch of '.;!?\n') {
    const idx = before.lastIndexOf(ch);
    if (idx + 1 > sentStart) sentStart = idx + 1;
  }
  return PAST_CONTEXT_RE.test(before.slice(sentStart));
}

/**
 * Returns true when the procedure keyword at `matchStart` is preceded by a
 * negation within the same sentence and within ~3 words.
 *
 * Sentence boundaries (.;!?\n) bound the scan, so a negation in a previous
 * sentence does NOT suppress later orders:
 *   "Morphine sulfate IVP 4mg. No intubation needed yet."
 *   → morphine fires; intubation suppressed.
 */
function isNegated(text, matchStart) {
  const before = text.slice(0, matchStart);
  // Find the last sentence boundary in `before`
  let sentenceStart = 0;
  for (const ch of '.;!?\n') {
    const idx = before.lastIndexOf(ch);
    if (idx + 1 > sentenceStart) sentenceStart = idx + 1;
  }
  const sentenceTail = before.slice(sentenceStart).trim();
  if (!sentenceTail) return false;
  // Limit scope to the last 3 words immediately preceding the keyword
  const words = sentenceTail.split(/\s+/).filter(Boolean);
  const windowText = words.slice(-3).join(' ');
  return NEGATION_RE.test(windowText);
}

/**
 * Returns true when the procedure keyword at `matchStart` sits inside a
 * contingent / hypothetical clause rather than a committed order this turn —
 * "if respiratory depression, give narcan", "IV or IO if needed", "consider
 * sedation", "be ready to shock". Rolling these phantom-logged outcomes into the
 * debrief. Two signals, both scoped to the match's own sentence:
 *   1. an explicit hedge anywhere in the sentence (HEDGE_RE), or
 *   2. a leading "if <condition>, <action>" — an `if` earlier in the sentence
 *      that is NOT an embedded question ("ask if …", "check if …").
 */
/** Bounds of the sentence containing index `idx` — [start, end). */
function sentenceBounds(text, idx) {
  const before = text.slice(0, idx);
  let sentStart = 0;
  for (const ch of '.;!?\n') {
    const i = before.lastIndexOf(ch);
    if (i + 1 > sentStart) sentStart = i + 1;
  }
  let sentEnd = text.length;
  for (const ch of '.;!?\n') {
    const i = text.indexOf(ch, idx);
    if (i !== -1 && i < sentEnd) sentEnd = i;
  }
  return [sentStart, sentEnd];
}

function isConditional(text, matchStart) {
  const [sentStart, sentEnd] = sentenceBounds(text, matchStart);
  const sentence = text.slice(sentStart, sentEnd);
  if (HEDGE_RE.test(sentence)) return true;

  // Leading conditional: an `if` before the action, within the same sentence,
  // that isn't the object of an interrogative verb.
  const beforeInSent = text.slice(sentStart, matchStart);
  const ifMatch = /\bif\b/i.exec(beforeInSent);
  if (ifMatch) {
    const beforeIf = beforeInSent.slice(0, ifMatch.index);
    if (!INTERROG_BEFORE_IF_RE.test(beforeIf)) return true;
  }
  return false;
}

/**
 * Returns true when the matched keyword is immediately preceded by a route
 * preposition ("through the IO", "via the IV", "into the line") — meaning the
 * user is specifying an administration route, not placing new access.
 */
function isRouteQualifier(text, matchStart) {
  const tail = text.slice(Math.max(0, matchStart - 100), matchStart);
  return ROUTE_QUALIFIER_RE.test(tail);
}

// ── Uncertainty classification ───────────────────────────────────────────────
// Real transcripts showed the detector firing on MENTIONS: "preoxygenate her
// for intubation later" intubated the patient immediately; "handoff report
// explaining ... unresponsiveness to narcan" pushed a phantom narcan dose at
// the ED door. These matches aren't safely skippable either — sometimes the
// player really does mean "RSI her". So instead of a silent yes/no, matches in
// ambiguous contexts are flagged UNCERTAIN and surfaced to the player for a
// one-click confirm (✓ perform / ✗ just talking) before the turn runs.

// The sentence is talking ABOUT care rather than ordering it: reports,
// handoffs, explanations, summaries.
const UNCERTAIN_DISCUSS_RE = /\b(?:report|handoff|hand-off|explain\w*|describe|describing|discuss\w*|summariz\w*|debrief|recap|tell (?:them|him|her|the \w+)|talking about|thoughts? (?:on|about)|what (?:do you|about))\b/i;

// The sentence defers the action to a future moment: "for intubation later",
// "once cap gets here we'll...", "planning to", "prep for".
const UNCERTAIN_FUTURE_RE = /\b(?:later|in a (?:bit|minute|moment|few)|after (?:we|the|that|this|cap)|once (?:we|the|cap|he|she|they)|when (?:we|the|cap|he|she|they)|we(?:'|’)ll\b|we will|going to|gonna|about to|plan(?:ning)?(?: to| on)?|prep(?:are|ping)? for|get(?:ting)? ready for|set(?:ting)? up for|thinking about|consider(?:ing)?|might|may need|eventually|soon|next)\b/i;

// Procedure NOUNS that name the act without performing it ("RSI", "intubation").
// Acronyms bypass the admin-verb gate, so a bare mention in prose rolled the
// full procedure. These only roll confidently when the sentence carries a
// performance verb; otherwise they're uncertain.
const NOUN_MENTION_KEYS = new Set([
  'rsi', 'dsi', 'dai', 'intubation', 'rapid sequence intubation',
  'rapid sequence induction', 'ett', 'endotracheal tube', 'definitive airway',
  'advanced airway', 'definitive airway management', 'oral intubation',
  'orotracheal intubation', 'needle decompression', 'ncd', 'cardioversion',
  'defibrillation', 'cricothyrotomy', 'needle cricothyrotomy',
  'lateral_canthotomy', 'lateral canthotomy with inferior cantholysis',
  'lateral canthotomy and cantholysis', 'lateral canthotomy',
  'canthotomy', 'inferior cantholysis', 'cantholysis', 'lcic',
]);
const PERFORMANCE_VERB_RE = /\b(?:perform|proceed(?:ing)? with|attempt(?:ing)?|do(?:ing)?(?: the| an?)?|start(?:ing)?|begin(?:ning)?|go(?:ing)? (?:ahead|for)|carry out|execut\w+|intubate|tube|drop(?:ping)?|pass(?:ing)?|plac(?:e|ing)|deliver(?:ing)?|shock|cardiovert|defibrillate|decompress|cric|cut|drill|paralyze|induce|sedate and|push(?:ing)?|giv(?:e|ing)|administer(?:ing)?|now\b)\b/i;

/**
 * Classify how confident we are that a matched procedure is a real order this
 * turn. Returns null (confident) or a short reason string (uncertain).
 */
function uncertaintyReason(text, matchStart, matchedKey, proc) {
  if (proc.no_roll) return null;   // routine logged actions — never worth a confirm prompt
  const [s, e] = sentenceBounds(text, matchStart);
  const sentence = text.slice(s, e);
  if (UNCERTAIN_DISCUSS_RE.test(sentence)) return 'sounds like a report/discussion, not an order';
  if (UNCERTAIN_FUTURE_RE.test(sentence)) return 'sounds like a plan for later, not an order for now';
  if (NOUN_MENTION_KEYS.has(matchedKey) && !PERFORMANCE_VERB_RE.test(sentence)) {
    return 'named the procedure without a clear "do it now"';
  }
  return null;
}

/** Stable key identifying one detected entry (per-drug for medication_push). */
function procEntryKey(procId, matchedKey) {
  return procId + '|' + (matchedKey || '');
}

// ── Pre-charge guard ─────────────────────────────────────────────────────────
// "Pre-charging" the defib during compressions is anticipatory CHARGING, not a
// shock order — observed: "Pulse check, pre charging defib" rolled defibrillation
// and the model delivered a shock into asystole. When pre-charge wording precedes
// a shock synonym in the same sentence, the entry is force-suppressed: no roll,
// no confirm prompt, and the model is told to narrate charging only.
const PRECHARGE_RE = /\bpre[\s-]?charg\w*/i;

function isPrecharge(text, matchStart, procId) {
  if (!SHOCK_PROC_IDS.has(procId)) return false;
  // The precharge wording must be DIRECTLY attached to this synonym (at most an
  // article between): "pre charging defib" / "precharging the defib" suppress,
  // but "defib was precharged — shock him now" leaves the shock order live.
  const [sentStart] = sentenceBounds(text, matchStart);
  const tail = text.slice(sentStart, matchStart);
  let last = null;
  const re = new RegExp(PRECHARGE_RE.source, 'gi');
  for (let m; (m = re.exec(tail)) !== null;) last = m;
  if (!last) return false;
  const between = tail.slice(last.index + last[0].length);
  return /^[\s,]*(?:(?:the|a|an|my|our|that)\s+)?$/i.test(between);
}

function detectProcedure(userText) {
  return detectAllProcedures(userText)[0]?.proc || null;
}

/**
 * Determine which DC to use given context.
 */
function selectDC(proc, contextFlags = {}) {
  if (!proc.dc || proc.no_roll) return null;

  const {
    difficult_airway, hypotensive, obese, pediatric, junctional, moving,
    suction_assisted, two_hand_bvm, cold_water_immersion,
  } = contextFlags;
  const dcs = proc.dc;
  let selectedDC;

  switch (proc.id) {
    case 'peripheral_iv':
      selectedDC = obese || pediatric ? dcs[1] : dcs[0] + (hypotensive ? 2 : 0);
      break;
    case 'intubation':
      selectedDC = difficult_airway ? dcs[dcs.length - 1] : dcs[0];
      // SALAD: active suction in the same turn improves the intubation view,
      // regardless of whether the suction roll itself succeeds.
      if (suction_assisted) selectedDC -= 2;
      break;
    case 'supraglottic_airway':
      selectedDC = difficult_airway ? dcs[dcs.length - 1] : dcs[0];
      break;
    case 'bvm':
      selectedDC = dcs[0] - (two_hand_bvm ? 2 : 0);
      break;
    case 'needle_decompression':
      selectedDC = obese ? 13 : dcs[0];
      break;
    case 'cricothyrotomy':
      selectedDC = difficult_airway ? 13 : dcs[0];
      break;
    case 'emergency_delivery':
      selectedDC = contextFlags.complicated_delivery ? dcs[1] : dcs[0];
      break;
    case 'bleeding_control':
      selectedDC = junctional ? 14 : dcs[0];
      break;
    case 'newborn_resuscitation':
      selectedDC = contextFlags.resuscitative_steps ? dcs[1] : dcs[0];
      if (contextFlags.preterm_newborn) selectedDC += 3;
      break;
    case 'active_cooling':
      selectedDC = cold_water_immersion ? 4 : dcs[0];
      break;
    case 'cpr':
      // DC 17 in a moving ambulance — provider can't brace, compressions suffer.
      // DC 12 on scene or stationary.
      selectedDC = moving ? dcs[1] : dcs[0];
      break;
    case 'lateral_canthotomy':
      selectedDC = (contextFlags.canthotomy_moving ?? moving) ? dcs[1] : dcs[0];
      break;
    case 'medication_push':
      selectedDC = dcs[0];
      break;
    default:
      selectedDC = dcs[0];
      break;
  }

  // Apply a +2 DC penalty for fine-motor invasive procedures in a moving ambulance
  if (moving && ['peripheral_iv', 'intubation', 'cricothyrotomy', 'needle_decompression', 'chest_tube_insertion','foreign_body_removal','emergency_delivery','reboa','abdominal_thrusts','finger_thoracostomy','resuscitative_thoracotomy','perimortem_csection'].includes(proc.id)) {
    selectedDC += 2;
  }

  return selectedDC;
}

function rollD20() {
  return Math.floor(Math.random() * 20) + 1;
}

/** Roll twice, or three times when timed pressure stacks with Black Cloud. */
function rollD20Disadvantage(count = 2) {
  const both = Array.from({ length: count }, () => rollD20());
  return { result: Math.min(...both), both };
}

/**
 * Outcomes: nat-1 = COMPLICATION | ≥DC = SUCCESS | ≥DC-3 = MARGINAL | else FAILURE
 */
function calcOutcome(roll, dc, difficulty) {
  // EASY: rolls succeed automatically unless the player rolls a natural 1.
  if (difficulty === 'EASY') return roll === 1 ? 'COMPLICATION' : 'SUCCESS';
  if (roll === 1) return 'COMPLICATION';
  if (roll >= dc) return 'SUCCESS';
  if (roll >= dc - 3) return 'MARGINAL';
  return 'FAILURE';
}

/**
 * Roll for a procedure by id or object.
 */
function rollProcedure(procedureOrId, contextFlags = {}, difficulty = 'NORMAL') {
  const proc = typeof procedureOrId === 'string'
    ? (SYNONYM_MAP.get(procedureOrId.toLowerCase()) || INTERVENTIONS.find(p => p.id === procedureOrId))
    : procedureOrId;

  if (!proc) {
    return { procedure_id: typeof procedureOrId === 'string' ? procedureOrId : 'unknown', no_roll: true, outcome: 'SUCCESS', note: 'procedure not found' };
  }

  if (proc.no_roll) {
    return { procedure_id: proc.id, patient: proc.patient || 'primary', no_roll: true, outcome: 'SUCCESS', dc: null, roll: null };
  }

  // A DC-1 guaranteed application still rolls a real d20. No natural-one,
  // timed, or difficulty penalty can turn it into a procedural failure.
  if (proc.always_success) {
    return { procedure_id: proc.id, patient: proc.patient || 'primary',
      dc: proc.dc[0], base_dc: proc.dc[0], penalty_applied: 0,
      both_rolls: null, disadvantage: false, roll: rollD20(), outcome: 'SUCCESS', no_roll: false };
  }

  let dc = selectDC(proc, contextFlags);
  if (!dc) dc = proc.dc[0];

  const penalty = (proc.nat_one_only || proc.fixed_dc) ? 0 : difficulty === 'BLACK_CLOUD' ? BLACK_CLOUD_DC_PENALTY
                : difficulty === 'HARD'        ? HARD_MODE_DC_PENALTY
                : 0;
  // BLACK_CLOUD: every roll is at DISADVANTAGE — roll twice, take the lower.
  const timed = contextFlags.timed_penalty;
  const timedDC = timed?.dc || 0;
  const useDis = (!proc.nat_one_only && difficulty === 'BLACK_CLOUD') || timed?.disadvantage === true;
  const disadvantageDice = difficulty === 'BLACK_CLOUD' && timed?.disadvantage ? 3 : 2;
  // Timed mode intentionally adds pressure even to Easy and fixed-DC rolls.
  const outcomeDifficulty = timedDC > 0 && difficulty === 'EASY' ? 'NORMAL' : difficulty;

  // Multi-DC procedures (cardioversion, defibrillation, pacing)
  if (Array.isArray(dc)) {
    const rolls = dc.map(d => {
      const adj = d + penalty + timedDC;
      let r, bothRolls;
      if (useDis) { const d2 = rollD20Disadvantage(disadvantageDice); r = d2.result; bothRolls = d2.both; }
      else        { r = rollD20(); }
      return { dc: adj, base_dc: d, roll: r, both_rolls: bothRolls || null, outcome: calcOutcome(r, adj, outcomeDifficulty) };
    });
    const outcomes = rolls.map(r => r.outcome);
    const summary = outcomes.includes('COMPLICATION') ? 'COMPLICATION'
      : outcomes.every(o => o === 'SUCCESS') ? 'SUCCESS'
      : outcomes.every(o => o === 'FAILURE') ? 'FAILURE'
      : 'MARGINAL';
    return {
      procedure_id: proc.id,
      patient: proc.patient || 'primary',
      dc: rolls.map(r => r.dc),
      base_dc: rolls.map(r => r.base_dc),
      penalty_applied: penalty + timedDC,
      ...(timed ? { timed_penalty: timed } : {}),
      roll: rolls[0].roll,
      rolls,
      outcome: summary,
      no_roll: false,
      multi_roll: true,
      disadvantage: useDis,
    };
  }

  const adjustedDC = dc + penalty + timedDC;
  let roll, bothRolls;
  if (useDis) { const d2 = rollD20Disadvantage(disadvantageDice); roll = d2.result; bothRolls = d2.both; }
  else        { roll = rollD20(); }
  const outcome = proc.nat_one_only && !timedDC ? (roll === 1 ? 'COMPLICATION' : 'SUCCESS')
    : calcOutcome(roll, adjustedDC, proc.fixed_dc ? 'NORMAL' : outcomeDifficulty);

  return {
    procedure_id: proc.id,
    patient: proc.patient || 'primary',
    dc: adjustedDC,
    base_dc: dc,
    penalty_applied: penalty + timedDC,
    ...(timed ? { timed_penalty: timed } : {}),
    both_rolls: bothRolls || null,
    disadvantage: useDis,
    roll,
    outcome,
    no_roll: false,
  };
}

// Equipment staging nouns: if one of these immediately follows a matched keyword,
// the player is staging/positioning equipment rather than deploying it.
// e.g. "LUCAS backboard" → the physical backboard component, not a deploy order.
const STAGING_NOUN_RE = /^\s+(?:backboard|board)\b/i;

/**
 * Returns true when the word(s) immediately after the matched keyword are
 * equipment staging nouns — indicating preparation, not deployment.
 * e.g. "LUCAS backboard" should not roll.
 */
function hasStagingPostContext(text, matchEnd) {
  return STAGING_NOUN_RE.test(text.slice(matchEnd));
}

/**
 * Detect a procedure from text and roll if applicable.
 * Returns null if nothing detected.
 */
function detectAndRoll(userText, contextFlags = {}, difficulty = 'NORMAL') {
  const entries = detectAllProcedures(userText);
  const proc = entries[0]?.proc || null;
  if (!proc) return null;
  const suction_assisted = entries.some(e => e.proc.id === 'suction' && !e.precharge);
  return rollProcedure(proc, { ...contextFlags, suction_assisted }, difficulty);
}


/**
 * Detect ALL distinct procedures in a message and roll each one.
 * Scans greedily (longest synonym first); once a procedure fires its
 * matched text is consumed so shorter overlapping synonyms don't double-fire.
 * Site procedures may repeat for distinct targets; other procedures roll once.
 * Returns an array (may be empty).
 */
function isTreatmentAssessment(text, start, length, proc, key) {
  if (proc.id === 'decontamination') {
    const [s] = sentenceBounds(text,start);
    if (/\b(?:after|following)\s+(?:(?:the|successful|initial|adequate|completed)\s+)*$/i.test(text.slice(s,start))) return true;
  }
  if (['twelve_lead', 'posterior_ecg', 'right_sided_ecg', 'v4r_ecg'].includes(proc.id)) {
    const [s,e] = sentenceBounds(text,start);
    const before = text.slice(s,start).split(/,|\b(?:and|then|but|also)\b/i).at(-1);
    const after = text.slice(start+length,e);
    // Inspecting an existing tracing must not acquire another one. Check the
    // local clause so "read the ECG and obtain a repeat 12-lead" still rolls.
    return /\b(?:read|interpret|inspect|review|look at|what|show me|tell me|already|obtained|acquired|performed)\b/i.test(before)
      || /^\s*(?:shows?|showing|reveals?|was|is|looks?|results?|interpretation)\b/i.test(after);
  }
  if (proc.id === 'glucometry') {
    const clause = actionClause(text, start, length);
    return /\b(?:what|tell me|show me|review|last|previous)\b/.test(clause)
      && !/\b(?:check|recheck|repeat|measure|obtain|get|take)\b/.test(clause);
  }
  if (proc.id === 'sling_and_swathe') {
    const [s] = sentenceBounds(text, start);
    const before = text.slice(s, start).split(/[,;]|\b(?:and|then|but|also)\b/i).at(-1);
    return /\b(?:check|inspect|assess|remove|loosen|take off|keep|maintain)\b/i.test(before)
      && !/\b(?:apply|place|fit|put on|reapply|replace)\b/i.test(before);
  }
  const oxygen = proc.id === 'oxygen';
  const ambiguousFluid = proc.id === 'medication_push' && /^(?:plasma|plazma|platelets?|platlets|plt|plts|albumin|albumen|fibrinogen|pcc|ns|lr|crystalloid|saline|blood|units? of blood|blood products?|blood components?)$/i.test(key);
  if (!oxygen && !ambiguousFluid) return false;
  const before = text.slice(0, start).split(/[;.!?\n]|\b(?:and|then|but|also)\b/i).at(-1);
  const after = text.slice(start + length);
  if (oxygen && isSamplingCannula(text,start,length,key)) return true;
  // Another vital-sign alias may already have consumed the BP acquisition in
  // `remaining`. Classify the original compound noun so its leftover "blood"
  // cannot become a transfusion in a multi-measurement order.
  if (!oxygen && /(?:^|\s)blood$/i.test(key)
      && /^\s*(?:pressures?|sugars?|glucose|gas(?:es)?|cultures?|samples?|counts?|urea|alcohol)\b/i.test(after)) return true;
  if (oxygen && /^\s*(?:levels?|sats?|saturations?|readings?|concentrations?|requirements?|tanks?|cylinders?|supply|situation|flow|flowing)\b/i.test(after)) return true;
  if (!oxygen && /^\s*(?:levels?|counts?|results?|tests?|studies|samples?)\b/i.test(after)) return true;
  return /\b(?:check(?:ing)?|recheck|assess(?:ing)?|measure|monitor|read|inspect|look at|what(?:\s+is|'s|\s+are)?|how(?:\s+is|'s|\s+are)?|draw|collect|order|send|request)\b[^;.!?]*$/i.test(before)
    && !/\b(?:giv(?:e|ing)|administer(?:ing)?|apply(?:ing)?|start(?:ing)?|infus(?:e|ing)|transfus(?:e|ing)|hang(?:ing)?|put|plac(?:e|ing))\b[^;.!?]*$/i.test(before);
}

function traumaPresentationAt(text, start, length, procedure) {
  if (!['splinting', 'sling_and_swathe', 'spinal_motion_restriction', 'bleeding_control'].includes(procedure)) return {};
  if (procedure === 'sling_and_swathe') {
    // The conjunction inside the equipment name is not an order boundary.
    const before = text.slice(0, start).match(/\b(left|right)\s+(?:(?:arm|shoulder)\s+)?$/i);
    const after = text.slice(start + length).match(/^\s*(?:(?:to|on|for)\s+)?(?:the\s+)?(left|right)\s+(?:upper\s+)?(?:arm|shoulder|elbow|wrist|forearm|hand)\b/i);
    const side = (after || before)?.[1].toLowerCase();
    return side ? { splint_side: side } : {};
  }
  const clause = actionClause(text, start, length);
  if (procedure === 'spinal_motion_restriction') {
    return COLLAR_PATTERN.test(clause) && !/\b(?:remove|loosen|take off|check|inspect|keep|maintain|continue)\b/.test(clause)
      ? { trauma_variant: 'collar' } : {};
  }
  if (procedure === 'bleeding_control') {
    const action = hemorrhageActions(clause).find(a => a.kind === 'treat' && ['packing', 'dressing'].includes(a.method));
    return action ? { hemorrhage_method: action.method } : {};
  }
  const site = SPLINT_SITE_PATTERN.exec(clause);
  const traction = /\b(?:traction splint|sager|hare traction)\b/.test(clause);
  return {
    splint_region: SPLINT_SITES[site?.[2]?.toLowerCase()] || (traction ? 'thigh' : 'forearm'),
    ...(site ? { splint_site: site[2].toLowerCase(), splint_side: site[1]?.toLowerCase() } : {}),
    ...(traction ? { splint_device: 'traction' } : {}),
  };
}

function detectAllProcedures(userText, patients = {}) {
  const normalized = normalizeForDetection(userText);
  const context = normalized.toLowerCase();
  const resolvePatient = patientResolver(context, patients.focus, patients.records);
  let remaining = context;
  let found = [];
  const usedProcIds = new Set();
  const usedMedications = new Set();
  const distinctEntries = new Set();

  // Command-style input: the whole message is a terse list of bare keywords
  // separated by commas / "and" / "or" / "then" — no sentence structure.
  // e.g. "atropine", "defib and epi", "IO, bicarb, intubate"
  // In this mode skip the admin-verb requirement so bare drug/procedure names fire.
  // Target modifiers do not make an otherwise terse procedure order into prose.
  const commandText = remaining.replace(/\b(?:bilateral(?:ly)?|bilat)\b/g, '').trim();
  const chunks = commandText.split(/\s*[,;]\s*|\s+(?:and|or|then|also|&)\s+/i).map(c => c.trim()).filter(Boolean);
  const commandStyle = !ADMIN_VERB_RE.test(remaining) &&
                       chunks.length >= 1 && chunks.length <= 8 &&
                       chunks.every(c => c.split(/\s+/).length <= 3);

  // Safety cap — no message should have more than 10 distinct procedures
  for (let i = 0; i < 40 && distinctEntries.size < 10; i++) {
    let bestMatch = null;
    let bestMatchIndex = -1;

    for (const { key, pattern, proc, specific, ecgProcedures } of DETECT_PATTERNS) {
      // Even a repeated pair must be consumed to keep its shared ECG noun
      // from falling through to a spurious standard 12-lead acquisition.
      const exec = pattern.exec(remaining);
      if (!exec) continue;
      // Bare paired shorthand is an order, but anatomical prose such as
      // "right sided and posterior breath sounds" is not an ECG acquisition.
      if (ecgProcedures && !new RegExp(`\\b${ECG_NOUN}\\b`, 'i').test(exec[0])
          && !/^\s*(?:$|[.;!?\n,]|\b(?:and|then|also|but)\b)/i.test(remaining.slice(exec.index + exec[0].length))) continue;
      // Use precomputed 'specific' flag so uppercase acronyms (BGL, SpO2, IV)
      // don't require an admin verb. Also bypass verb check in command-style input.
      // The verb must live in the SAME SENTENCE as the match — a message-wide
      // check let "I place a nasal cannula" license "for intubation later" in a
      // different sentence, intubating a patient the provider was only
      // planning to intubate.
      if (!specific && !commandStyle) {
        const [s, e] = sentenceBounds(context, exec.index);
        const sentence=context.slice(s,e);
        if (!ADMIN_VERB_RE.test(sentence) && !(proc.id==='oxygen'&&OXYGEN_ORDER_RE.test(sentence))) continue;
      }
      bestMatch = { key, pattern, proc, ecgProcedures, matchLen: exec[0].length };
      bestMatchIndex = exec.index;
      break; // sorted longest-first, so first match is most specific
    }

    if (!bestMatch) break;

    // Per-match negation guard: scoped to the keyword's sentence + last 3 words,
    // so an order on a different sentence isn't accidentally suppressed.
    // ("Morphine 4mg. No intubation needed yet." → morphine fires, intubation does not.)
    const negated = isNegated(context, bestMatchIndex);
    const bareIVMention = bestMatch.proc.id === 'peripheral_iv' && bestMatch.key === 'iv'
      && (context[sentenceBounds(context, bestMatchIndex)[1]] === '?'
        || !bareIVOrder(actionClause(context, bestMatchIndex, bestMatch.matchLen)));

    // Conditional/hedge guard: "if respiratory depression, give narcan",
    // "IV or IO if needed", "consider sedation" — contingent, not a committed
    // order this turn. Rolling them phantom-logs outcomes the action never had.
    const conditional = isConditional(context, bestMatchIndex);

    // Route qualifier guard: "push epi through the IO" → IO synonym is a route,
    // not a new procedure order. Suppress access/device rolls in this context.
    const ioPush = bestMatch.proc.id === 'io_access'
      && /^io$/i.test(bestMatch.key)
      && /^\s+push\b/i.test(context.slice(bestMatchIndex + bestMatch.matchLen));
    const localBefore = context.slice(0, bestMatchIndex).split(/[;.!?,\n]|\b(?:and|then|also|but)\b/i).at(-1);
    const clauseStart = bestMatchIndex - localBefore.length;
    const medicationRoute = ['io_access', 'peripheral_iv'].includes(bestMatch.proc.id) && found.some(entry =>
      entry.proc.id === 'medication_push' && entry.orderIndex >= clauseStart && entry.orderIndex < bestMatchIndex
      && !/\b(?:place|start|establish|insert|drill|attempt|try|obtain)\b/i.test(context.slice(entry.orderIndex + entry.matchedKey.length, bestMatchIndex)));
    const routeQual = isRouteQualifier(context, bestMatchIndex) || ioPush || medicationRoute;

    // Post-match staging guard: e.g. "LUCAS backboard" should not roll.
    const stagingPost = hasStagingPostContext(context, bestMatchIndex + bestMatch.matchLen);

    // Pre-charge guard: charging the defib in anticipation is not a shock order.
    // Applies to defibrillation/cardioversion only (see PRECHARGE_RE above).
    const precharge = isPrecharge(context, bestMatchIndex, bestMatch.proc.id);

    // Ambiguous-context classification (reports, plans, bare procedure nouns).
    // Terse command-style input is always a real order — skip the check there.
    const uncertain = commandStyle ? null
      : uncertaintyReason(context, bestMatchIndex, bestMatch.key, bestMatch.proc);
    const [uS, uE] = sentenceBounds(context, bestMatchIndex);
    const sentence = context.slice(uS, uE).trim();

    // Always consume the matched span so we don't loop on the same hit.
    remaining = remaining.slice(0, bestMatchIndex) + ' '.repeat(bestMatch.matchLen)
      + remaining.slice(bestMatchIndex + bestMatch.matchLen);

    if (!bareIVMention && !negated && !conditional && !routeQual && !stagingPost && !isTreatmentAssessment(context, bestMatchIndex, bestMatch.matchLen, bestMatch.proc, bestMatch.key) && !isPastContext(context, bestMatchIndex)) {
      for (const proc of bestMatch.ecgProcedures || [bestMatch.proc]) {
        const patient = resolvePatient(bestMatchIndex);
        if (usedProcIds.has(`${patient}|${proc.id}`)) continue;
        const matchedKey = bestMatch.ecgProcedures
          ? (proc.id === 'right_sided_ecg' ? 'right sided ecg' : 'posterior ecg') : bestMatch.key;
        const medication = proc.id === 'medication_push' ? MEDICATION_NAMES.get(matchedKey) : null;
        if (medication && usedMedications.has(`${patient}|${medication}`)) continue;
        if (medication) usedMedications.add(`${patient}|${medication}`);
        distinctEntries.add(`${patient}|${procEntryKey(proc.id, medication || proc.id)}`);
        found.push({
          proc, patient,
          orderIndex: bestMatchIndex,
          ...(SITE_PROCEDURES.has(proc.id) ? { targets: procedureTargets(normalized, bestMatchIndex, bestMatch.matchLen, proc.id) } : {}),
          matchedKey,
          presentation: traumaPresentationAt(normalized, bestMatchIndex, bestMatch.matchLen, proc.id),
          ...(proc.id === 'medication_push'
            ? medicationPresentationAt(normalized, bestMatchIndex, bestMatch.matchLen, medication, matchedKey) : {}),
          uncertain: !!uncertain,
          reason: uncertain || null,
          precharge,
          sentence,
          key: procEntryKey(proc.id, matchedKey),
        });
        // medication_push can fire multiple times in one message (once per drug).
        // Canonical medication identities also prevent brand/generic double rolls.
        if (proc.id !== 'medication_push' && !SITE_PROCEDURES.has(proc.id)) {
          usedProcIds.add(`${patient}|${proc.id}`);
        }
      }
    }
    // If negated, leave proc.id eligible — a NON-negated mention later in the
    // same message should still fire ("no IV yet, give morphine 4mg, then try IV").
  }

  // Merge repeated aliases and repeated site orders into one confirmation row.
  // Each unique anatomical target is rolled separately after confirmation.
  const siteEntries = new Map();
  found = found.filter(entry => {
    if (!SITE_PROCEDURES.has(entry.proc.id)) return true;
    const identity = `${entry.patient}|${entry.proc.id}`;
    const previous = siteEntries.get(identity);
    if (!previous) { siteEntries.set(identity, entry); return true; }
    // Discussion about one site must not become an order just because a
    // different site was clearly ordered in the same message.
    if (previous.uncertain && !entry.uncertain) Object.assign(previous, entry);
    else if (previous.uncertain === entry.uncertain) {
      previous.targets = [...new Set([...previous.targets, ...entry.targets])];
    }
    return false;
  });

  // A generic bag/bolus description beside a named solution is the same order.
  const genericFluids = new Set(['IV Fluids (specify solution)', 'Blood Products (specify component)']);
  found = found.filter(entry => !genericFluids.has(entry.medication_name) || !found.some(other =>
    other !== entry && other.patient === entry.patient && other.sentence === entry.sentence && other.medication_kind
    && !genericFluids.has(other.medication_name)
    && (entry.medication_kind === 'fluid' || other.medication_kind === 'blood')));

  // ONE SHOCK ORDER = ONE ROLL. "Synchronized cardioversion at 200 joules"
  // matched BOTH cardioversion ("cardiovert") and defibrillation ("200 joules"),
  // rolling two shocks for a single order. When both fire in the same message
  // the synchronized intent is explicit — keep cardioversion, drop the
  // defibrillation entry (precharge suppressions are kept; they never roll).
  if (found.some(e => e.proc.id === 'cardioversion' && !e.precharge)) {
    return found.filter(e => !(e.proc.id === 'defibrillation' && !e.precharge));
  }

  const bleeding = hemorrhageActions(userText);
  found = found.filter(e => !['bleeding_control','tourniquet'].includes(e.proc.id)
    || !nonWoundCare(e.sentence || userText) && (!hemorrhageActions(e.sentence || userText).length
    || hemorrhageActions(e.sentence || userText).some(a => a.kind !== 'assess' && a.kind !== 'release')));
  for (const action of bleeding.filter(a => ['treat','maintain'].includes(a.kind) && a.method)) {
    const id = action.method === 'tourniquet' ? 'tourniquet' : 'bleeding_control';
    if (found.some(e => e.proc.id === id || ['epistaxis_control','chest_seal'].includes(e.proc.id))) continue;
    if (found.length && !/\b(?:wound|bleed\w*|hemorrhag\w*|gauze|towel|laceration|armpit|axill\w*|(?:direct|manual|sustained) pressure)\b/i.test(action.source)) continue;
    const proc = INTERVENTIONS.find(p => p.id === id);
    found.push({ proc, orderIndex: context.indexOf(action.source.toLowerCase()), matchedKey:action.source.toLowerCase(), sentence:action.source,
      targets:procedureTargets(action.source,0,action.source.length,id), presentation:{hemorrhage_method:action.method}, uncertain:false, reason:null, key:procEntryKey(id,action.source.toLowerCase()) });
  }
  const sharedKeys = new Set(found.filter(entry => found.some(other => other !== entry && other.key === entry.key && other.patient !== entry.patient)).map(entry => entry.key));
  for (const entry of found) {
    if (sharedKeys.has(entry.key)) {
      entry.key += `|${entry.patient}`;
    }
  }
  return found;
}

function splitCareCheckpoint(text) {
  // An observation-dependent branch belongs to the next decision window.
  // Keep the exact order on either side so confirmation and narration agree.
  const boundaries = /[;.!?\n,]\s*(?:(?:and\s+then|and|then)\s+)?|\s+(?:and\s+then|and|then)\s+/gi;
  const breaks = [...text.matchAll(boundaries)];
  for (const [index, match] of breaks.entries()) {
    const start = match.index + match[0].length;
    const clause = text.slice(start, breaks[index + 1]?.index).trim();
    const condition = /\bif\b/i.exec(clause);
    if (!condition) continue;
    const action = clause.slice(0, condition.index);
    if (action && (INTERROG_BEFORE_IF_RE.test(action) || !detectAllProcedures(action).length)) continue;
    const now = text.slice(0, match.index).replace(/[\s,]+$/, '');
    const pending = text.slice(start).trim();
    if (detectAllProcedures(now).some(entry => !entry.uncertain && !entry.precharge)
        || /^(?:assess|reassess|check|inspect|look|listen)\b/i.test(now)) {
      return { now, pending };
    }
  }
  return { now: text, pending: '' };
}

function detectAllAndRoll(userText, contextFlags = {}, difficulty = 'NORMAL') {
  const entries = detectAllProcedures(userText);
  const suction_assisted = entries.some(e => e.proc.id === 'suction' && !e.precharge);
  return entries.flatMap(entry => {
    const { proc, matchedKey, administration_route, medication_animation_route, medication_name, medication_kind, medication_route_explicit } = entry;
    const results = rollEntry(entry, { ...contextFlags, suction_assisted }, difficulty, rollProcedure);
    const result = results[0];
    if (proc.id === 'medication_push' && matchedKey) {
      result.matched_drug = matchedKey;
      if (medication_name) result.medication_name = medication_name;
      if (medication_kind) result.medication_kind = medication_kind;
      if (medication_route_explicit) result.medication_route_explicit = true;
      if (administration_route) result.administration_route = administration_route;
      if (medication_animation_route) result.medication_animation_route = medication_animation_route;
    }
    return results;
  });
}

/**
 * Confirmation-aware detection. Overrides come from the player's ✓/✗ choices:
 *   allow — uncertain entries the player confirmed (roll them)
 *   deny  — entries the player rejected (suppress + tell the model)
 * Unresolved uncertain entries are suppressed too (safe default: a mention is
 * not an order) — the API layer surfaces them for confirmation before the turn
 * ever reaches this point, so unresolved only happens in CLI/tests.
 *
 * Returns { rolls, suppressed } where suppressed is
 * [{ procedure_id, matchedKey, reason }].
 */
function detectWithConfirmation(userText, contextFlags = {}, difficulty = 'NORMAL', overrides = {}, shock = {}) {
  const allow = new Set(overrides.allow || []);
  const deny  = new Set(overrides.deny  || []);
  const entries = detectAllProcedures(userText, shock).sort((a, b) => a.orderIndex - b.orderIndex);
  const stagedAccess = structuredClone(shock.access || []);
  const removals = accessRemovals(userText, shock.focus, shock.records);
  // The benefit comes from suction being attempted in this turn, not from its
  // outcome. Respect confirmation choices so a rejected/uncertain suction
  // mention cannot lower an unrelated intubation roll.
  const ongoingByEntry = new Map(entries.map(entry => [entry, shock.ongoingCare?.(entry)]));
  const suctionEntries = entries.filter(entry =>
    entry.proc.id === 'suction' && !entry.precharge && !deny.has(entry.key)
    && (!entry.uncertain || allow.has(entry.key)));
  const rolls = [];
  const suppressed = [];
  for (const entry of entries) {
    while (removals.length && removals[0].orderIndex <= entry.orderIndex) removeAccess(stagedAccess, removals.shift());
    const { proc, matchedKey, uncertain, reason, precharge, key } = entry;
    if (contextFlags.managed_hemorrhage && ['bleeding_control','tourniquet'].includes(proc.id)) continue;
    // Pre-charge is a forced suppression — deterministic, not overridable by a
    // confirm click: the wording itself says "charge, don't shock."
    if (precharge) {
      suppressed.push({ procedure_id: proc.id, matchedKey, precharge: true, reason: 'pre-charging — charging the defibrillator in anticipation, no shock ordered' });
      continue;
    }
    const unavailable = unavailableProcedure(proc.id, contextFlags);
    if (unavailable) {
      suppressed.push({ procedure_id: proc.id, matchedKey, unavailable: true, reason: unavailable });
      continue;
    }
    if (deny.has(key)) {
      suppressed.push({ procedure_id: proc.id, matchedKey, reason: 'player said not performed' });
      continue;
    }
    if (uncertain && !allow.has(key)) {
      suppressed.push({ procedure_id: proc.id, matchedKey, reason });
      continue;
    }
    const ongoing = ongoingByEntry.get(entry);
    if (ongoing?.continued) {
      rolls.push({ procedure_id: proc.id, patient: ongoing.patient, continued: true,
        outcome: 'SUCCESS', no_roll: true, dc: null, roll: null, orderIndex: entry.orderIndex });
      continue;
    }
    const patient = ongoing?.patient || entry.patient || shock.focus || 'patient_1';
    const vascular = shock.access && needsAccess(entry);
    const route = ['IV', 'IO'].includes(entry.administration_route) ? entry.administration_route : null;
    const line = vascular ? bestAccess(stagedAccess, patient, route, entry.access_target) : null;
    if (vascular && !line) {
      suppressed.push(heldMedication(entry, patient, route));
      continue;
    }
    const suction_assisted = proc.id === 'intubation'
      && suctionEntries.some(suction => ongoingByEntry.get(suction)?.patient === ongoing?.patient);
    const resolved = resolveIVTargets(entry, userText, stagedAccess, shock.turns || []);
    if (resolved.reason) suppressed.push({ procedure_id: proc.id, patient, matchedKey, iv_site: true, reason: resolved.reason });
    if (!resolved.entry) continue;
    const results = rollEntry(resolved.entry, { ...contextFlags, suction_assisted }, difficulty, rollProcedure);
    for (const result of results) addPlacement(stagedAccess, { ...result, patient });
    const result = results[0];
    if (proc.id === 'medication_push' && matchedKey) {
      result.matched_drug = matchedKey;
      if (entry.medication_name) result.medication_name = entry.medication_name;
      if (entry.medication_kind) result.medication_kind = entry.medication_kind;
      if (entry.medication_route_explicit) result.medication_route_explicit = true;
      if (entry.administration_route) result.administration_route = entry.administration_route;
      if (entry.medication_animation_route) result.medication_animation_route = entry.medication_animation_route;
      if (entry.access_target) result.access_target = entry.access_target;
      if (entry.vascular_required) result.vascular_required = true;
    }
    rolls.push(...results.map(result => ({ ...result, orderIndex: entry.orderIndex,
      ...((ongoing || proc.id === 'peripheral_iv') ? { patient } : {}), ...(line ? { access_route: line.kind } : {}) })));
  }
  return { rolls, suppressed };
}

function getProcedure(id) {
  return INTERVENTIONS.find(p => p.id === id) || null;
}

module.exports = { detectProcedure, detectAllProcedures, rollProcedure, detectAndRoll, detectAllAndRoll, detectWithConfirmation, splitCareCheckpoint, getProcedure, calcOutcome, rollD20, normalizeDictatedEquipment, normalizeForDetection, PRECHARGE_RE };
