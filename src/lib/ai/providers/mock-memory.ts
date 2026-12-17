import { sentences } from "./mock";

// The mock for "Suggest memories from this note" (V3 feature 10): a script, not a model. It takes the first few sentences of the
// note that read like a statement about the person ("I ...", "my ...", "we ...") and offers them back, so tests can predict the
// result. A note with none gives an empty list, like a real model asked for something the note does not say.

type Fixture = { noteText?: string };

const ABOUT_ME = /^(i|my|we|our)\b/i;

export function mockMemorySuggest(fixture: Fixture) {
  const picked = sentences(fixture.noteText ?? "")
    .map((s) => s.trim())
    .filter((s) => ABOUT_ME.test(s) && s.split(/\s+/).length >= 3)
    .slice(0, 3);
  return {
    suggestions: picked.map((text, n) => ({
      text,
      category: /\b(morning|evening|every|daily|weekly)\b/i.test(text) ? "ROUTINES" : "OTHER",
      confidence: n === 0 ? 0.8 : 0.5,
    })),
  };
}
