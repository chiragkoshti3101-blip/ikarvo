import { aiJsonRoute, NO_HYPE, DOC_SHAPES, briefText, docParts, docRepairCalls, normaliseDoc, validateDoc, type Json } from '@/lib/growth';
import { str } from '@/lib/http';
export const runtime = 'nodejs';
export const maxDuration = 120;

/** Extra context documents generated from the brief: competitor analysis, content calendar, design guide, content strategy. */
export const POST = aiJsonRoute(b => {
  const doc = str(b.doc, 20); const shape = DOC_SHAPES[doc]; if (!shape) return 'doc must be competitors, calendar, design or content.';
  const signals = briefText(b.signals);
  const ctx = `Brief:\n${briefText(b.brief)}\n\n${doc === 'design' ? `Signals extracted from the live site (colors, fonts):\n${signals}\n` : ''}${doc === 'competitors' ? `Known competitors and live snapshots:\n${signals}\n` : ''}General instructions from the owner:\n${str(b.instructions, 4000)}`;
  return {
    maxTokens: 5000,
    system: `You are a CMO writing one internal ${doc} document for a team. ${NO_HYPE} Mark guesses as "Assumption:". Language: ${str(b.language, 40) || 'English'}. Return strict JSON: ${shape}`,
    user: ctx,
    normalize: (r: Json) => normaliseDoc(doc, r),
    validate: (r: Json) => validateDoc(doc, r),
    repair: (r: Json) => docRepairCalls(doc, r, ctx),
    parts: docParts(doc, ctx),
    rounds: 2,
  };
});
