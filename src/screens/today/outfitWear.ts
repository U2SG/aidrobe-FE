type WearReceipt = { success: boolean; wornDate: string | null; recorded: boolean | null };
type UndoReceipt = { success: boolean; wornDate: string; removed: boolean };

type WearRequest =
  | { action: 'mark'; submit: () => Promise<WearReceipt> }
  | { action: 'undo'; readDate: string; submit: () => Promise<UndoReceipt> };

const pending = new Set<string>();

export async function performOutfitWear(input: {
  key: string;
  readDate?: string;
  preview: boolean;
  isCurrent: () => boolean;
  isWorn: () => boolean;
  confirm: (actualDate: string | null) => void;
} & WearRequest) {
  if (input.preview || !input.isCurrent() || pending.has(input.key)) return 'inactive';
  if (input.action === 'undo' && !input.isWorn()) return 'inactive';
  if (input.action === 'mark' && input.isWorn()) return 'feedback';
  pending.add(input.key);
  try {
    const ack = await input.submit();
    if (!input.isCurrent()) return 'inactive';
    if (ack.success !== true) return 'failed';
    if (ack.wornDate && input.readDate && ack.wornDate !== input.readDate) return 'changed_day';
    input.confirm(ack.wornDate);
    if ('removed' in ack) return ack.removed ? 'removed' : 'already_removed';
    // An old server only returned success. New servers distinguish inserts from retries.
    return ack.recorded === true || (ack.recorded == null && ack.wornDate == null) ? 'recorded' : 'feedback';
  } finally {
    pending.delete(input.key);
  }
}
