export const categories = ['Fiction', 'Fantasy', 'Mystery', 'Non-fiction', 'Science & tech', 'Academic', 'Other'] as const;
export type { Loan, LoanInput, LoanAction, LoanStatus } from '../../../shared/loan-rules';
import type { ShelfLocation } from '../../../shared/location-rules';
export interface Profile { userId: string; displayName: string; campusId: string; location?: ShelfLocation }
export interface Book {
  geoPoint?: import('../../../shared/nearby-rules').BookGeoPoint; distanceKm?: number;
  location?: ShelfLocation;
  copyId: string; ownerId: string; ownerName: string; campusId: string;
  title: string; author: string; category: string; condition: string;
  pickupLocation: string; availableFrom: string; availableUntil: string;
  waitlistHeld?: boolean; waitlistOffer?: import('../../../shared/waitlist-rules').StoredWaitlistOffer; waitlistPending?: boolean;
  status: string; activeLoanId?: string; availabilityId?: string; createdAt: string; photoKey?: string; photoUrl?: string;
}
export type BookInput = Pick<Book, 'location' | 'copyId' | 'title' | 'author' | 'category' | 'condition' | 'pickupLocation' | 'availableFrom' | 'availableUntil' | 'photoKey'>;
