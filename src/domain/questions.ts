// Question detection: a text heuristic. Output is candidates to review, not exact answers (TOOL_DESIGN 3.4).
import type { Message } from "./types.js";

export type QuestionMatch = "question_mark" | "question_word";

export const ANSWER_WINDOW_MS = 48 * 3_600_000;

// Interrogative openers, English and Spanish, without accents.
const QUESTION_WORDS = new Set([
  "who", "what", "when", "where", "why", "how", "which", "is", "are", "does", "do", "did",
  "can", "could", "should", "would", "will",
  "quien", "quienes", "que", "cuando", "donde", "como", "cual", "cuales", "es", "puede", "pueden", "hay", "son",
]);

function normalizeWord(word: string): string {
  return word
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^\p{L}]/gu, "")
    .toLowerCase();
}

export function questionMatch(content: string): QuestionMatch | null {
  if (/[?¿]/.test(content)) {
    return "question_mark";
  }
  const first = normalizeWord(content.trim().split(/\s+/)[0] ?? "");
  return QUESTION_WORDS.has(first) ? "question_word" : null;
}

export interface UnansweredCandidate {
  message: Message;
  match: QuestionMatch;
}

/**
 * A question from a human is unanswered when no later message in the same channel, within 48 hours,
 * references it or comes from another human. Questions newer than `minAgeMs` are ignored.
 * Returns oldest first. Expects the messages of one channel.
 */
interface Timed {
  message: Message;
  /** Epoch milliseconds, parsed once per message. */
  at: number;
}

export function detectUnanswered(
  messages: readonly Message[],
  opts: { nowMs: number; minAgeMs: number },
): UnansweredCandidate[] {
  // Oldest first, timestamps parsed once. The answer scan can therefore stop at the end of the window.
  const ordered: Timed[] = messages
    .map((message) => ({ message, at: Date.parse(message.createdAt) }))
    .sort((a, b) => a.at - b.at);
  const cutoff = opts.nowMs - opts.minAgeMs;
  const result: UnansweredCandidate[] = [];

  ordered.forEach((question, index) => {
    if (question.message.authorIsBot) return;
    // The age filter is cheap, so it runs before the text heuristic.
    if (question.at > cutoff) return;
    const match = questionMatch(question.message.content);
    if (match === null) return;
    if (!isAnswered(ordered, index)) {
      result.push({ message: question.message, match });
    }
  });
  return result;
}

/** True when a later message, within the answer window, references the question or comes from another human. */
function isAnswered(ordered: readonly Timed[], index: number): boolean {
  const question = ordered[index];
  if (question === undefined) return false;
  for (let j = index + 1; j < ordered.length; j++) {
    const later = ordered[j];
    if (later === undefined || later.at - question.at > ANSWER_WINDOW_MS) break;
    if (
      later.message.referencedMessageId === question.message.id ||
      (!later.message.authorIsBot && later.message.authorId !== question.message.authorId)
    ) {
      return true;
    }
  }
  return false;
}
