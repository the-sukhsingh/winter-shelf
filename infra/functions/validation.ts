import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1).max(max);
const date = z.iso.date();
export const locationSchema = z.object({ state: text(80), city: text(100), area: z.string().trim().max(100).optional() }).strict();
export const browseSchema = z.object({ state: text(80), city: text(100).optional(), area: text(100).optional() }).refine(value => !value.area || !!value.city, { message: 'Choose a city before an area.' });
export const profileSchema = z.object({ displayName: text(60), location: locationSchema }).strict();
export const uploadSchema = z.object({ contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']) }).strict();
export const loanSchema = z.object({ loanId: z.uuid(), copyId: z.uuid(), pickupDate: date, dueDate: date, offerId: z.uuid().optional() }).strict();
export const pickupSchema = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the six-digit pickup code.') }).strict();
export const bookSchema = z.object({
  location: locationSchema.optional(),
  copyId: z.uuid(), title: text(160), author: text(120),
  category: z.enum(['Fiction', 'Fantasy', 'Mystery', 'Non-fiction', 'Science & tech', 'Academic', 'Other']),
  condition: text(400), pickupLocation: text(120),
  availableFrom: date, availableUntil: date,
  photoKey: z.string().max(300).optional(),
}).strict().refine(b => b.availableUntil >= b.availableFrom, { message: 'Return-by date must be on or after availability starts.', path: ['availableUntil'] });

export function ownedPhotoKey(key: string, userId: string): boolean {
  return key.startsWith(`users/${userId}/`) && /^users\/[^/]+\/[a-f0-9-]+\.(jpeg|png|webp)$/.test(key);
}

export function encodeCursor(key: Record<string, unknown> | undefined): string | undefined {
  return key ? Buffer.from(JSON.stringify(key)).toString('base64url') : undefined;
}
export function decodeCursor(value: string | undefined): Record<string, string> | undefined {
  if (!value) return undefined;
  if (value.length > 2000) throw new Error('Invalid cursor');
  const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString());
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid cursor');
  const entries = Object.entries(parsed);
  if (!entries.length || entries.some(([k, v]) => !['entryId', 'wishId', 'notificationId', 'userId', 'copyId', 'loanId', 'borrowerId', 'campusId', 'stateKey', 'ownerId', 'createdAt', 'joinedAt'].includes(k) || typeof v !== 'string')) throw new Error('Invalid cursor');
  return parsed as Record<string, string>;
}
