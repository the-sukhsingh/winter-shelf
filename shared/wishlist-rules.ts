import { inLocation, type ShelfLocation } from './location-rules.js';
export interface Wish {
  location?: ShelfLocation;
  wishId: string; userId: string; displayName: string; campusId: string;
  title: string; author?: string; note: string; titleKey: string;
  status: 'OPEN' | 'CLOSED'; createdAt: string; closedAt?: string;
}
export interface MatchNotification {
  notificationId: string; userId: string; campusId: string; wishId: string;
  copyId: string; title: string; author: string; ownerName: string;
  createdAt: string; readAt?: string; available?: boolean; wishOpen?: boolean;
}
export function normalizeBookText(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}
export const bookTitleKey = (campusId: string, title: string) => `${campusId}#${normalizeBookText(title)}`;
export function wishMatches(wish: Wish, book: { location?: ShelfLocation; title: string; author: string; campusId: string; ownerId: string; status: string; availableUntil: string; waitlistHeld?: boolean; waitlistOffer?: unknown; waitlistPending?: boolean }, today: string): boolean {
  return (!wish.location ? !book.location : inLocation(book.location, wish.location)) && wish.status === 'OPEN' && wish.campusId === book.campusId && wish.userId !== book.ownerId && book.status === 'AVAILABLE' && !book.waitlistHeld && !book.waitlistOffer && !book.waitlistPending && book.availableUntil >= today
    && normalizeBookText(wish.title) === normalizeBookText(book.title)
    && (!wish.author || normalizeBookText(wish.author) === normalizeBookText(book.author));
}
