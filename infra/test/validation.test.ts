import { describe, expect, it } from 'vitest';
import { bookSchema, decodeCursor, encodeCursor, ownedPhotoKey } from '../functions/validation.js';

const book = { copyId: 'b4a357cd-20ca-48d5-897d-1fc60db60c20', title: ' The Hobbit ', author: 'Tolkien', category: 'Fantasy', condition: 'Good', pickupLocation: 'Library', availableFrom: '2026-12-20', availableUntil: '2027-01-10' };
describe('listing validation', () => {
  it('normalizes text and rejects client ownership fields', () => {
    expect(bookSchema.parse(book).title).toBe('The Hobbit');
    expect(bookSchema.safeParse({ ...book, ownerId: 'another-user' }).success).toBe(false);
  });
  it('rejects impossible dates and reversed availability', () => {
    expect(bookSchema.safeParse({ ...book, availableFrom: '2026-02-30' }).success).toBe(false);
    expect(bookSchema.safeParse({ ...book, availableUntil: '2026-12-01' }).success).toBe(false);
  });
  it('restricts photo ownership and supported key formats', () => {
    expect(ownedPhotoKey('users/alice/abc-123.jpeg', 'alice')).toBe(true);
    expect(ownedPhotoKey('users/bob/abc-123.jpeg', 'alice')).toBe(false);
    expect(ownedPhotoKey('users/alice/../bob/photo.svg', 'alice')).toBe(false);
  });
  it('round-trips pagination keys and rejects malformed input', () => {
    const key = { copyId: '123', campusId: 'campus-001', createdAt: 'now' };
    expect(decodeCursor(encodeCursor(key))).toEqual(key);
    expect(() => decodeCursor('garbage')).toThrow();
    expect(() => decodeCursor(Buffer.from('{"unexpected":true}').toString('base64url'))).toThrow();
  });
});
