import { isLikelyNetworkError } from '../../network.ts';

const errorDetails = (error: unknown) => {
  const candidate = error as { message?: unknown; status?: unknown; statusCode?: unknown } | null;
  return {
    message: String(candidate?.message || error || ''),
    status: Number(candidate?.status || candidate?.statusCode || 0),
  };
};

/** Whether a failed upload can safely return to the durable outbox. */
export const isRetryableUploadError = (error: unknown) => {
  const { message: rawMessage, status } = errorDetails(error);
  const message = rawMessage.toLowerCase();
  return (
    isLikelyNetworkError(error) ||
    message.includes('timeout') ||
    message.includes('network') ||
    message.includes('abort') ||
    status === 408 ||
    status === 429 ||
    status >= 500
  );
};

/** User-facing attachment failure copy, without exposing provider internals. */
export const getAttachmentUploadErrorMessage = (error: unknown) => {
  const { message: rawMessage } = errorDetails(error);
  const message = rawMessage.toLowerCase();
  if (message === 'chat_media_enqueue_outcome_uncertain') {
    return 'We could not confirm whether this media was queued. Check this conversation before trying again.';
  }
  if (message.includes('could not be reduced enough') || message.includes('2 minutes or shorter')) {
    return rawMessage;
  }
  if (message.includes('payload too large') || message.includes('entity too large') || message.includes('maximum allowed size')) {
    return 'This file is still too large to send. Try trimming the video or choosing a smaller document.';
  }
  if (message.includes('chat_storage_capacity_insufficient')) {
    return 'Your device needs more free space before this attachment can be prepared. Free some storage, then try again.';
  }
  if (message.includes('chat_preview_generation_failed')) {
    return 'One photo could not be prepared. Please choose the photos again.';
  }
  if (message.includes('timeout') || message.includes('network')) {
    return 'The upload timed out. Try again on a stronger connection or send a smaller video.';
  }
  if (isLikelyNetworkError(error)) {
    return 'The connection was interrupted. This attachment will resume when you are back online.';
  }
  return 'This file could not be sent. Please try again.';
};
