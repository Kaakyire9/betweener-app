export const CHAT_COMPOSER_DRAFT_MAX_LENGTH = 4000;

export const normalizeChatComposerDraft = (value?: string | null) =>
  String(value ?? '').slice(0, CHAT_COMPOSER_DRAFT_MAX_LENGTH);

export const hasChatComposerDraft = (value?: string | null) =>
  normalizeChatComposerDraft(value).trim().length > 0;

export const getChatComposerDraftPreview = (value?: string | null) => {
  const text = normalizeChatComposerDraft(value).trim().replace(/\s+/g, ' ');
  return text ? `Draft: ${text}` : null;
};
