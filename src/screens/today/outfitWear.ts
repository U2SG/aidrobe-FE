type Receipt = { success: boolean; wornDate: string | null; recorded: boolean | null };

const pending = new Set<string>();

export async function performOutfitWear(input: {
  key: string;
  readDate?: string;
  preview: boolean;
  isCurrent: () => boolean;
  isWorn: () => boolean;
  post: () => Promise<Receipt>;
  confirm: (actualDate: string | null) => void;
}): Promise<'recorded' | 'feedback' | 'failed' | 'changed_day' | 'inactive'> {
  if (input.preview || !input.isCurrent() || pending.has(input.key)) return 'inactive';
  if (input.isWorn()) return 'feedback';
  pending.add(input.key);
  try {
    const ack = await input.post();
    if (!input.isCurrent()) return 'inactive';
    if (ack.success !== true) return 'failed';
    if (ack.wornDate && input.readDate && ack.wornDate !== input.readDate) return 'changed_day';
    input.confirm(ack.wornDate);
    // An old server only returned success. New servers distinguish inserts from retries.
    return ack.recorded === true || (ack.recorded == null && ack.wornDate == null) ? 'recorded' : 'feedback';
  } catch {
    return input.isCurrent() ? 'failed' : 'inactive';
  } finally {
    pending.delete(input.key);
  }
}
