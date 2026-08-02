export type QuestionCandidateDecision = 'ignore' | 'ambiguous' | 'strong';

export interface QuestionCandidateAssessment {
  text: string;
  score: number;
  decision: QuestionCandidateDecision;
  reasons: string[];
  isIncomplete: boolean;
}

const DIRECT_QUESTION_START = /^(what|why|how|when|where|who|which)\b/i;
const AUXILIARY_QUESTION_START = /^(can|could|would|will|do|does|did|is|are|was|were|have|has|should|may|might)\s+(you|we|i|this|that|there)\b/i;
const INTERVIEW_REQUEST_START = /^(please\s+)?(tell me about|walk me through|talk me through|describe|explain|give me an example|help me understand)\b/i;
const TECHNICAL_TASK_START = /^(please\s+)?(design|implement|write|debug|optimize|compare|refactor|review|calculate|derive|solve|build|create|outline)\b/i;
const FOLLOW_UP_START = /^(what about|how about|and if|why not|then how|what happens (if|when)|anything else)\b/i;
const ACKNOWLEDGEMENT_ONLY = /^(okay|ok|right|exactly|sounds good|i see|fair enough|got it|sure|thanks|thank you)[.!?]*$/i;
const SOCIAL_CHECK = /\b(does that make sense|do you know what i mean|you know what i mean)\b/i;
const REPORTED_QUESTION = /\b(asked|wondered|the question was|they said)\b[\s\S]*\b(what|why|how|when|where|who|which)\b/i;
const INCOMPLETE_END = /\b(and|but|because|if|so|or|then|which|that|to)$/i;
const LEADING_SPEAKER = /^(interviewer|speaker|system|audio)\s*:\s*/i;
const LEADING_QUESTION_TRANSITION = /^(?:one more(?: thing| question)?|next question)\s*(?:[-—–,:;.!?]\s*)*(?=(?:what|why|how|when|where|who|which|can|could|would|will|do|does|did|is|are|was|were|have|has|should|may|might)\b)/i;

const TOKEN_STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'can', 'could', 'did', 'do', 'does',
  'for', 'from', 'have', 'how', 'i', 'in', 'is', 'it', 'me', 'of', 'on', 'or',
  'that', 'the', 'this', 'to', 'we', 'what', 'when', 'where', 'which', 'who',
  'why', 'will', 'with', 'would', 'you', 'your',
]);

export function cleanQuestionCandidate(text: string): string {
  const withoutSpeaker = text.replace(LEADING_SPEAKER, '');
  const withoutTransition = withoutSpeaker.replace(LEADING_QUESTION_TRANSITION, '');
  const cleaned = withoutTransition
    .replace(/\s+/g, ' ')
    .trim();

  if (withoutTransition !== withoutSpeaker && cleaned) {
    return cleaned[0].toUpperCase() + cleaned.slice(1);
  }

  return cleaned;
}

export function normalizeQuestionText(text: string): string {
  return cleanQuestionCandidate(text)
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function meaningfulTokens(text: string): string[] {
  return normalizeQuestionText(text)
    .split(' ')
    .filter(token => token.length > 1 && !TOKEN_STOP_WORDS.has(token));
}

export function assessQuestionCandidate(rawText: string): QuestionCandidateAssessment {
  const text = cleanQuestionCandidate(rawText);
  const normalized = normalizeQuestionText(text);
  const wordCount = normalized ? normalized.split(' ').length : 0;
  const reasons: string[] = [];
  let score = 0;

  if (!text) {
    return { text, score: -10, decision: 'ignore', reasons: ['empty'], isIncomplete: false };
  }

  if (wordCount >= 4) {
    score += 1;
    reasons.push('enough-words');
  } else if (wordCount < 3) {
    score -= 3;
    reasons.push('too-short');
  }

  if (DIRECT_QUESTION_START.test(text)) {
    score += 4;
    reasons.push('direct-question');
  }
  if (AUXILIARY_QUESTION_START.test(text)) {
    score += 3;
    reasons.push('auxiliary-question');
  }
  if (INTERVIEW_REQUEST_START.test(text)) {
    score += 4;
    reasons.push('interview-request');
  }
  if (TECHNICAL_TASK_START.test(text)) {
    score += 4;
    reasons.push('technical-task');
  }
  if (FOLLOW_UP_START.test(text)) {
    score += 3;
    reasons.push('follow-up');
  }
  if (/\?\s*$/.test(text)) {
    score += 2;
    reasons.push('question-mark');
  }

  if (ACKNOWLEDGEMENT_ONLY.test(text)) {
    score -= 6;
    reasons.push('acknowledgement');
  }
  if (SOCIAL_CHECK.test(text)) {
    score -= 5;
    reasons.push('social-check');
  }
  if (REPORTED_QUESTION.test(text)) {
    score -= 3;
    reasons.push('reported-question');
  }

  const isIncomplete = !/[.!?]\s*$/.test(text) && INCOMPLETE_END.test(normalized);
  if (isIncomplete) {
    score -= 2;
    reasons.push('incomplete');
  }

  const decision: QuestionCandidateDecision = score >= 5
    ? 'strong'
    : score >= 3
      ? 'ambiguous'
      : 'ignore';

  return { text, score, decision, reasons, isIncomplete };
}

function splitCandidateFragments(text: string): string[] {
  const fragments = text
    .split(/\n+/)
    .flatMap(line => line.match(/[^.!?]+[.!?]?/g) ?? [])
    .map(cleanQuestionCandidate)
    .filter(Boolean);

  return Array.from(new Set(fragments));
}

export function getStrongQuestionCandidates(text: string): string[] {
  const fragments = splitCandidateFragments(text)
    .filter(fragment => assessQuestionCandidate(fragment).decision === 'strong');

  if (fragments.length > 0) {
    return fragments;
  }

  const whole = assessQuestionCandidate(text);
  return whole.decision === 'strong' && whole.text.length <= 420 ? [whole.text] : [];
}

// Small extraction models sometimes return only the final clause of a compound
// question. Prefer the shortest strong local candidate that fully contains that
// extracted clause, preserving the complete question captured by the transcript.
export function preferCompleteQuestionText(
  extractedText: string,
  strongCandidates: string[]
): string {
  const extractedCompact = normalizeQuestionText(extractedText).replace(/\s+/g, '');
  if (!extractedCompact) return cleanQuestionCandidate(extractedText);

  const containingCandidate = strongCandidates
    .map(cleanQuestionCandidate)
    .filter(candidate => {
      const candidateCompact = normalizeQuestionText(candidate).replace(/\s+/g, '');
      return candidateCompact.length > extractedCompact.length + 12 &&
        candidateCompact.includes(extractedCompact);
    })
    .sort((left, right) => left.length - right.length)[0];

  return containingCandidate ?? cleanQuestionCandidate(extractedText);
}

export function mergeQuestionContinuation(previousText: string, newText: string): string {
  const previous = cleanQuestionCandidate(previousText);
  const continuation = cleanQuestionCandidate(newText);

  if (!/^(and|or|also)\b/i.test(continuation)) {
    return continuation;
  }

  const base = previous.replace(/[\s,.!?;:]+$/g, '');
  const joinedContinuation = continuation[0].toLowerCase() + continuation.slice(1);
  return `${base}, ${joinedContinuation}`;
}

export function shouldHoldQuestionCandidate(assessment: QuestionCandidateAssessment): boolean {
  const wordCount = normalizeQuestionText(assessment.text).split(' ').filter(Boolean).length;
  return assessment.isIncomplete || (assessment.decision === 'ignore' && wordCount < 5);
}

export function areQuestionsSimilar(left: string, right: string): boolean {
  const normalizedLeft = normalizeQuestionText(left);
  const normalizedRight = normalizeQuestionText(right);

  if (!normalizedLeft || !normalizedRight) return false;
  if (normalizedLeft === normalizedRight) return true;

  const shorter = normalizedLeft.length <= normalizedRight.length ? normalizedLeft : normalizedRight;
  const longer = shorter === normalizedLeft ? normalizedRight : normalizedLeft;
  if (shorter.length >= 18 && longer.includes(shorter)) return true;

  const leftTokens = new Set(meaningfulTokens(left));
  const rightTokens = new Set(meaningfulTokens(right));
  if (leftTokens.size === 0 || rightTokens.size === 0) return false;

  let intersection = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) intersection += 1;
  }

  const union = new Set([...leftTokens, ...rightTokens]).size;
  return intersection / union >= 0.72;
}
