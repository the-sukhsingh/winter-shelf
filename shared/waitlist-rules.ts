export const OFFER_LIFETIME_MS = 24 * 60 * 60 * 1000;
export interface StoredWaitlistOffer { offerId: string; userId: string; joinId: string; availabilityId: string; offeredAt: string; expiresAt: string; state: 'OFFERED' | 'CLAIMED'; loanId?: string; claimedAt?: string }
export interface ReaderWaitlistOffer { offerId: string; offeredAt: string; expiresAt: string; state: 'OFFERED' | 'CLAIMED' | 'EXPIRED'; loanId?: string }
export function offerDeadline(availableUntil: string, now = new Date()): string { return new Date(Math.min(now.getTime() + OFFER_LIFETIME_MS, Date.parse(`${availableUntil}T23:59:59.999+05:30`))).toISOString(); }
export function readerOffer(book: { waitlistOffer?: StoredWaitlistOffer }, userId: string, joinId?: string, now = new Date()): ReaderWaitlistOffer | undefined {
  const offer = book.waitlistOffer; if (!offer || offer.userId !== userId || (joinId && offer.joinId !== joinId)) return undefined;
  return { offerId: offer.offerId, offeredAt: offer.offeredAt, expiresAt: offer.expiresAt, state: offer.state === 'OFFERED' && offer.expiresAt <= now.toISOString() ? 'EXPIRED' : offer.state, ...(offer.loanId ? { loanId: offer.loanId } : {}) };
}
export interface WaitlistEntry { copyId: string; joinId: string; joinedAt: string; position: number; total: number; available: boolean; held?: boolean; offer?: ReaderWaitlistOffer }
export interface WaitlistState { entry: WaitlistEntry | null; total: number; canJoin: boolean; held?: boolean; offer?: ReaderWaitlistOffer; reason?: string }
export interface WaitlistListing extends WaitlistEntry { title: string; status: string; availableUntil?: string }
export function waitlistOrder(a: { joinedAt: string; userId: string }, b: { joinedAt: string; userId: string }): number {
  const left = `${a.joinedAt}#${a.userId}`, right = `${b.joinedAt}#${b.userId}`; return left < right ? -1 : left > right ? 1 : 0;
}
