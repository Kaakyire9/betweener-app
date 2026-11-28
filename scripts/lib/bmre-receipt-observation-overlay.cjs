// Pure source transform for the separately attested staging diagnostic.
// The retained snapshot itself is never modified by this module.
const { createHash } = require('node:crypto');

const FILES = Object.freeze({
  diagnostic: 'lib/chat/receipt-diagnostic.ts',
  sync: 'lib/chat/sync/chat-owner-mutation-sync.ts',
  row: 'components/chat/MessageRowItem.tsx',
});
const EVENTS = Object.freeze([
  'sender_readback_read', 'sender_projection_read_input', 'sender_text_gold_commit',
]);

function replaceOnce(source, before, after) {
  const first = source.indexOf(before);
  if (first < 0 || source.indexOf(before, first + before.length) >= 0) {
    throw new Error('Diagnostic overlay anchor missing or duplicated');
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function makeObservationOverlay(original) {
  if (original[FILES.diagnostic]?.includes("'sender_readback_read'")) {
    throw new Error('Diagnostic overlay anchor already present');
  }
  const result = {};
  result[FILES.diagnostic] = replaceOnce(original[FILES.diagnostic],
    "  'ack_positive', 'ack_unknown', 'ack_failure', 'ack_scope_expired',",
    "  'ack_positive', 'ack_unknown', 'ack_failure', 'ack_scope_expired',\n" +
    "  'sender_readback_read', 'sender_projection_read_input', 'sender_text_gold_commit',");
  result[FILES.sync] = replaceOnce(original[FILES.sync],
    '  const rows = (data ?? []) as unknown as MessageDatabaseRow[];',
    `  const rows = (data ?? []) as unknown as MessageDatabaseRow[];
  // Aggregate only; this is the result of the existing participant-scoped fetch.
  const senderReadbackCount = rows.filter((row) => row.sender_id === owner &&
    row.message_type === 'text' && Boolean(row.recipient_read_at) && !row.deleted_for_all).length;
  if (senderReadbackCount) logReceiptDiagnostic('sender_readback_read', senderReadbackCount);`);
  result[FILES.sync] = replaceOnce(result[FILES.sync],
    '          if (applied) listeners.get(ownerUserId)?.forEach((listener) => listener({',
    `          if (applied) {
            // This describes committed projection input, not a post-merge readback.
            const senderReadInputs = upserts.filter((row) => row.direction === 'outgoing' &&
              row.message_type === 'text' && Boolean(row.recipient_read_at)).length;
            if (senderReadInputs) logReceiptDiagnostic('sender_projection_read_input', senderReadInputs);
          }
          if (applied) listeners.get(ownerUserId)?.forEach((listener) => listener({`);
  result[FILES.row] = replaceOnce(original[FILES.row],
    "import { getReadReceiptColor, getReceiptIconState } from '@/components/chat/message-variants/shared';",
    "import { getReadReceiptColor, getReceiptIconState } from '@/components/chat/message-variants/shared';\n" +
    "import { logReceiptDiagnostic } from '@/lib/chat/receipt-diagnostic';");
  result[FILES.row] = replaceOnce(result[FILES.row],
    '    const showEdited = Boolean(item.editedAt) && !item.deletedForAll;',
    `    // A React commit is not proof the icon was physically visible on screen.
    const diagnosticPrevious = useRef({ id: item.id, status: item.status });
    useEffect(() => {
      const previous = diagnosticPrevious.current;
      diagnosticPrevious.current = { id: item.id, status: item.status };
      if (previous.id === item.id && previous.status !== 'read' && isMyMessage &&
          item.type === 'text' && !item.deletedForAll && !mediaOutcomeUnresolved &&
          item.status === 'read' && receiptIcon?.name === 'check-all' &&
          inlineReceiptIconColor === getReadReceiptColor(isDark)) {
        logReceiptDiagnostic('sender_text_gold_commit');
      }
    }, [inlineReceiptIconColor, isDark, isMyMessage, item.deletedForAll, item.id,
      item.status, item.type, mediaOutcomeUnresolved, receiptIcon?.name]);

    const showEdited = Boolean(item.editedAt) && !item.deletedForAll;`);
  return result;
}

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
module.exports = { EVENTS, FILES, hash, makeObservationOverlay };
