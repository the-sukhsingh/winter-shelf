import type { AlertKind } from './notification-rules.js';
export const preferenceCategories = [
  { key:'requestUpdates', label:'Borrowing requests', description:'New requests, approvals, declines and cancellations.' },
  { key:'pickupUpdates', label:'Pickup updates', description:'Pickup proposals, confirmations and collection.' },
  { key:'returnUpdates', label:'Return confirmations', description:'Confirmation that a copy has been returned.' },
  { key:'extensionUpdates', label:'Loan extensions', description:'Requests for more time and owner decisions.' },
  { key:'waitlistOffers', label:'Waitlist offers', description:'An exclusive offer when it is your turn to borrow.' },
  { key:'pickupReminders', label:'Pickup reminders', description:'A nudge before a confirmed pickup.' },
  { key:'returnReminders', label:'Return reminders', description:'Upcoming, due-today and overdue return reminders.' },
  { key:'offerExpiryReminders', label:'Offer-expiry reminders', description:'A nudge before your unclaimed waitlist offer expires.' },
  { key:'bookMatches', label:'Wishlist book matches', description:'Available copies matching your wishlist.' },
] as const;
export type PreferenceKey = typeof preferenceCategories[number]['key'];
export type NotificationPreferences = Record<PreferenceKey, boolean>;
export interface PreferenceSettings { preferences: NotificationPreferences; version: number }
export const defaultPreferences = (): NotificationPreferences => Object.fromEntries(preferenceCategories.map(row=>[row.key,true])) as NotificationPreferences;
export function normalizePreferences(value: unknown): NotificationPreferences {
  const stored = value && typeof value === 'object' ? value as Record<string,unknown> : {};
  return Object.fromEntries(preferenceCategories.map(row=>[row.key,typeof stored[row.key] === 'boolean' ? stored[row.key] : true])) as NotificationPreferences;
}
export const alertPreference: Record<AlertKind, PreferenceKey> = {
  REQUEST_RECEIVED:'requestUpdates', REQUEST_APPROVED:'requestUpdates', REQUEST_DECLINED:'requestUpdates', RESERVATION_CANCELLED:'requestUpdates',
  PICKUP_PROPOSED:'pickupUpdates', PICKUP_CONFIRMED:'pickupUpdates', PICKUP_COMPLETED:'pickupUpdates', RETURN_CONFIRMED:'returnUpdates',
  EXTENSION_REQUESTED:'extensionUpdates', EXTENSION_APPROVED:'extensionUpdates', EXTENSION_DECLINED:'extensionUpdates',
  WAITLIST_AVAILABLE:'waitlistOffers', WAITLIST_OFFER:'waitlistOffers', WAITLIST_OFFER_EXPIRING:'offerExpiryReminders',
  PICKUP_REMINDER:'pickupReminders', DUE_SOON:'returnReminders', DUE_TODAY:'returnReminders', OVERDUE:'returnReminders',
};
