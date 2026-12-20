import { defaultPreferences, normalizePreferences, alertPreference, type NotificationPreferences, type PreferenceKey, type PreferenceSettings } from '../../../shared/notification-preferences';
import { readerOffer, offerDeadline, waitlistOrder, type WaitlistEntry, type WaitlistListing, type WaitlistState } from '../../../shared/waitlist-rules';
import { extensionDateProblem, type ExtensionAction, type ExtensionInput } from '../../../shared/loan-rules';
import { alertCurrent, reminderKinds, reminderRelevant, reminderThreshold, type LoanAlert, type AlertKind } from '../../../shared/notification-rules';
import type { JourneyEntry, JourneyNoteInput } from '../../../shared/journey-rules';
import { pickupMeetingProblem, type PickupProposalInput } from '../../../shared/loan-rules';
import { bookTitleKey, wishMatches, type Wish, type MatchNotification } from '../../../shared/wishlist-rules';
import { campusToday } from '../../../shared/loan-rules';
import { Amplify } from 'aws-amplify';
import { fetchAuthSession } from 'aws-amplify/auth';
import type { Book, BookInput, Profile, Loan, LoanInput, LoanAction } from './types';
import { loanDateProblem, pickupDateProblem, PICKUP_CODE_LIFETIME_MS, PICKUP_CODE_COOLDOWN_MS, PICKUP_CODE_ATTEMPTS } from '../../../shared/loan-rules';

import { browseParams, inLocation, type ShelfLocation, type BrowseLocation } from '../../../shared/location-rules';
import { nearbyBooks, nearbyCells, type NearbySearch } from '../../../shared/nearby-rules';
const env = import.meta.env;
const configValues = [env.VITE_API_URL, env.VITE_USER_POOL_ID, env.VITE_USER_POOL_CLIENT_ID];
export const cloudMode = configValues.every(Boolean);
export const configError = configValues.some(Boolean) && !cloudMode;
if (cloudMode) Amplify.configure({ Auth: { Cognito: { userPoolId: env.VITE_USER_POOL_ID, userPoolClientId: env.VITE_USER_POOL_CLIENT_ID } } });

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const session = await fetchAuthSession();
  const token = session.tokens?.accessToken.toString();
  if (!token) throw new Error('Your session expired. Please sign in again.');
  const result = await fetch(`${env.VITE_API_URL.replace(/\/$/, '')}${path}`, {
    ...options, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...options.headers },
  });
  const data = await result.json();
  if (!result.ok) throw new Error(data.message ?? 'Request failed. Please try again.');
  return data as T;
}

const demoKey = 'winter-shelf-demo-v1';
const seed: Book[] = [
  ['The Hobbit', 'J. R. R. Tolkien', 'Fantasy', 'Maya', 'A well-loved adventure. A few notes in pencil.'],
  ['A Room of One’s Own', 'Virginia Woolf', 'Non-fiction', 'Ishaan', 'Paperback, almost new.'],
  ['The Secret Garden', 'Frances Hodgson Burnett', 'Fiction', 'Maya', 'A little worn around the edges, all pages intact.'],
  ['The Adventures of Sherlock Holmes', 'Arthur Conan Doyle', 'Mystery', 'Ishaan', 'Good condition. Perfect for a long train ride.'],
].map(([title, author, category, ownerName, condition], i) => ({
  copyId: `sample-${i}`, ownerId: `sample-owner-${i}`, ownerName, campusId: 'campus-001', geoPoint: {lat:i===3?18.52:i===1?19.06:19.12, lon:i===3?73.856:i===1?72.84:72.846, basis:i===3?'city':'area'}, location: {state:'Maharashtra', city:i === 3 ? 'Pune' : 'Mumbai', area:i === 3 ? undefined : i === 1 ? 'Bandra' : 'Andheri'}, title, author, category, condition,
  pickupLocation: 'Campus library entrance', availableFrom: '2026-12-17', availableUntil: '2027-01-15', status: 'AVAILABLE', createdAt: '2026-12-17T10:00:00Z',
}));
function readDemo(): { books: Book[]; profiles: Record<string, Profile>; loans: Loan[] } {
  const value = localStorage.getItem(demoKey);
  const data = value ? { ...JSON.parse(value), loans: JSON.parse(value).loans ?? [] } : { books: seed, profiles: {}, loans: [] };
  reconcileDemoOffers(data); return data;
}
function writeDemo(data: ReturnType<typeof readDemo>) { localStorage.setItem(demoKey, JSON.stringify(data)); }
const demoCodesKey = `${demoKey}-pickup-codes`;
type DemoCode = { code: string; expiresAt: string; issuedAt: number; attempts: number };
const demoCodes = (): Record<string, DemoCode> => JSON.parse(localStorage.getItem(demoCodesKey) ?? '{}');
export const api = {
  async extendLoan(loan: Loan, action: ExtensionAction, input: ExtensionInput | Pick<ExtensionInput, 'requestId' | 'expectedVersion'>, userId: string): Promise<Loan> {
    if (cloudMode) return (await request<{loan: Loan}>(`/loans/${encodeURIComponent(loan.loanId)}/${action}`, {method:'POST',body:JSON.stringify(input)})).loan;
    const data = readDemo(); const current = data.loans.find(row => row.loanId === loan.loanId);
    if (!current || ![current.ownerId,current.borrowerId].includes(userId)) throw new Error('Request not found.');
    const requesting = action === 'extension-request';
    if (userId !== (requesting ? current.borrowerId : current.ownerId)) throw new Error(requesting ? 'Only the borrower can ask for more time.' : 'Only the owner can decide an extension.');
    if (current.status !== 'BORROWED') throw new Error('Extensions require a borrowed copy.');
    if ((current.extensionVersion ?? 0) !== input.expectedVersion) throw new Error('The extension changed. Refresh your requests.');
    const book = data.books.find(row => row.copyId === current.copyId && row.activeLoanId === current.loanId && row.status === 'BORROWED');
    if (!book) throw new Error('The borrowed copy changed.');
    const approving = action === 'extension-approve'; const stamp = new Date().toISOString();
    if (requesting) {
      if (current.extension?.state === 'PENDING') throw new Error('An extension is already awaiting a decision.');
      const request = input as ExtensionInput; const problem = extensionDateProblem(request.requestedDueDate,current.dueDate,book.availableUntil); if (problem) throw new Error(problem);
      const reason = request.reason.trim(); if (reason.length > 300) throw new Error('Keep the reason within 300 characters.');
      current.extension = {requestId:request.requestId,fromDueDate:current.dueDate,requestedDueDate:request.requestedDueDate,reason,state:'PENDING',requestedAt:stamp};
    } else {
      if (current.extension?.state !== 'PENDING' || current.extension.requestId !== input.requestId) throw new Error('This extension is no longer pending.');
      if (approving) { const problem = extensionDateProblem(current.extension.requestedDueDate,current.dueDate,book.availableUntil); if (problem) throw new Error(problem); current.originalDueDate ??= current.dueDate; current.dueDate = current.extension.requestedDueDate; }
      current.extension = {...current.extension,state:approving ? 'APPROVED' : 'DECLINED',decidedAt:stamp,decidedBy:userId};
    }
    current.extensionVersion = input.expectedVersion+1; writeDemo(data); return current;
  },
  async bookJourney(copyId: string, cursor?: string): Promise<{entries:JourneyEntry[];nextCursor?:string}> {
    if(cloudMode) return request(`/books/${encodeURIComponent(copyId)}/journey${cursor?`?cursor=${encodeURIComponent(cursor)}`:''}`);
    const data=readDemo();if(!data.books.some(book=>book.copyId===copyId))throw new Error('Book not found.');
    return {entries:data.loans.filter(loan=>loan.copyId===copyId&&loan.status==='RETURNED'&&loan.returnedAt).sort((a,b)=>b.returnedAt!.localeCompare(a.returnedAt!)).map(loan=>({entryId:`demo-${loan.loanId}`,returnedAt:loan.returnedAt!,...(loan.journeyNote?.text?{note:{text:loan.journeyNote.text,updatedAt:loan.journeyNote.updatedAt,...(loan.journeyNote.shareName?{readerName:loan.borrowerName}:{})}}:{})}))};
  },
  async saveJourneyNote(loan: Loan, input: JourneyNoteInput, userId: string): Promise<Loan> {
    if(cloudMode) return (await request<{loan:Loan}>(`/loans/${loan.loanId}/journey-note`,{method:'POST',body:JSON.stringify(input)})).loan;
    const data=readDemo();const current=data.loans.find(row=>row.loanId===loan.loanId);
    if(!current||current.borrowerId!==userId)throw new Error('Only the borrower can leave this reader note.');
    if(current.status!=='RETURNED')throw new Error('Wait for the owner to confirm return.');
    if((current.journeyNoteVersion??0)!==input.expectedVersion)throw new Error('Your note changed. Refresh before saving.');
    const text=input.text.trim();if(text.length>500)throw new Error('Keep your note within 500 characters.');
    current.journeyNote={text,shareName:!!text&&input.shareName,updatedAt:new Date().toISOString()};current.journeyNoteVersion=input.expectedVersion+1;writeDemo(data);return current;
  },
  async proposePickup(loan: Loan, input: PickupProposalInput, userId: string): Promise<Loan> {
    if (cloudMode) return (await request<{ loan: Loan }>(`/loans/${loan.loanId}/pickup-proposal`, { method: 'POST', body: JSON.stringify(input) })).loan;
    const data = readDemo(); const current = data.loans.find(row => row.loanId === loan.loanId);
    if (!current || ![current.ownerId, current.borrowerId].includes(userId)) throw new Error('Request not found.');
    if (current.status !== 'APPROVED' || (current.pickupPlanVersion ?? 0) !== input.expectedVersion) throw new Error('The reservation changed. Refresh before proposing pickup.');
    const problem = pickupMeetingProblem(input.at, current); if (problem) throw new Error(problem);
    current.pickupPlan = { proposalId: input.proposalId, at: input.at, location: input.location, note: input.note, state: 'PROPOSED', proposedBy: userId, proposedAt: new Date().toISOString() };
    current.pickupPlanVersion = input.expectedVersion + 1; delete current.pickupCodeExpiresAt;
    const codes = demoCodes(); delete codes[loan.loanId]; localStorage.setItem(demoCodesKey, JSON.stringify(codes)); writeDemo(data); return current;
  },
  async agreePickup(loan: Loan, userId: string): Promise<Loan> {
    if (cloudMode) return (await request<{ loan: Loan }>(`/loans/${loan.loanId}/pickup-agreement`, { method: 'POST', body: JSON.stringify({ proposalId: loan.pickupPlan?.proposalId, expectedVersion: loan.pickupPlanVersion ?? 0 }) })).loan;
    const data = readDemo(); const current = data.loans.find(row => row.loanId === loan.loanId);
    if (!current || ![current.ownerId, current.borrowerId].includes(userId)) throw new Error('Request not found.');
    if (current.status !== 'APPROVED' || !current.pickupPlan || current.pickupPlan.proposalId !== loan.pickupPlan?.proposalId || (current.pickupPlanVersion ?? 0) !== (loan.pickupPlanVersion ?? 0)) throw new Error('The proposal changed. Refresh before confirming.');
    if (current.pickupPlan.proposedBy === userId) throw new Error('The other reader must confirm your proposal.');
    const problem = pickupMeetingProblem(current.pickupPlan.at, current); if (problem) throw new Error(problem);
    current.pickupPlan = { ...current.pickupPlan, state: 'CONFIRMED', confirmedBy: userId, confirmedAt: new Date().toISOString() }; current.pickupPlanVersion = (current.pickupPlanVersion ?? 0) + 1;
    writeDemo(data); return current;
  },
  async pickupCode(loanId: string, userId: string): Promise<{ code: string; expiresAt: string; loan: Loan }> {
    if (cloudMode) return request(`/loans/${encodeURIComponent(loanId)}/pickup-code`, { method: 'POST', body: '{}' });
    const data = readDemo(); const loan = data.loans.find(l => l.loanId === loanId);
    if (!loan || loan.borrowerId !== userId) throw new Error('Only the borrower can generate the pickup code.');
    if (loan.status !== 'APPROVED') throw new Error('A pickup code requires an approved reservation.');
    const copy = data.books.find(b => b.copyId === loan.copyId);
    if (!copy || copy.status !== 'RESERVED' || copy.activeLoanId !== loanId) throw new Error('This reservation has changed.');
    const problem = pickupDateProblem(loan); if (problem) throw new Error(problem);
    const codes = demoCodes();
    if (codes[loanId] && Date.now() - codes[loanId].issuedAt < PICKUP_CODE_COOLDOWN_MS) throw new Error('Wait 30 seconds before generating another code.');
    const code = (crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).toString().padStart(6, '0');
    const expiresAt = new Date(Date.now() + PICKUP_CODE_LIFETIME_MS).toISOString();
    codes[loanId] = { code, expiresAt, issuedAt: Date.now(), attempts: 0 }; localStorage.setItem(demoCodesKey, JSON.stringify(codes));
    loan.pickupCodeExpiresAt = expiresAt; writeDemo(data); return { code, expiresAt, loan };
  },
  async confirmPickup(loanId: string, code: string, userId: string): Promise<Loan> {
    if (cloudMode) return (await request<{ loan: Loan }>(`/loans/${encodeURIComponent(loanId)}/pickup`, { method: 'POST', body: JSON.stringify({ code }) })).loan;
    const data = readDemo(); const loan = data.loans.find(l => l.loanId === loanId);
    if (!loan || loan.ownerId !== userId) throw new Error('Only the owner can confirm pickup.');
    if (loan.status !== 'APPROVED') throw new Error('Pickup requires an approved reservation.');
    const problem = pickupDateProblem(loan); if (problem) throw new Error(problem);
    const codes = demoCodes(); const current = codes[loanId];
    if (!current) throw new Error('Ask the borrower to generate a pickup code first.');
    if (Date.parse(current.expiresAt) <= Date.now()) throw new Error('This pickup code has expired.');
    if (current.attempts >= PICKUP_CODE_ATTEMPTS) throw new Error('Too many incorrect attempts. Ask for a new code.');
    if (current.code !== code) { current.attempts++; localStorage.setItem(demoCodesKey, JSON.stringify(codes)); throw new Error('Incorrect pickup code.'); }
    const book = data.books.find(b => b.copyId === loan.copyId);
    if (!book || book.status !== 'RESERVED' || book.activeLoanId !== loanId) throw new Error('This reservation has changed.');
    loan.status = 'BORROWED'; loan.pickedUpAt = new Date().toISOString(); loan.pickupConfirmedBy = userId; delete loan.pickupCodeExpiresAt;
    book.status = 'BORROWED'; delete codes[loanId]; localStorage.setItem(demoCodesKey, JSON.stringify(codes)); writeDemo(data); return loan;
  },
  async loans(userId: string, incoming: boolean, cursor?: string): Promise<{ loans: Loan[]; nextCursor?: string }> {
    if (cloudMode) return request(`${incoming ? '/me/incoming' : '/me/loans'}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
    return { loans: readDemo().loans.filter(l => incoming ? l.ownerId === userId : l.borrowerId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
  },
  async requestBook(input: LoanInput, profile: Profile): Promise<Loan> {
    if (cloudMode) return (await request<{ loan: Loan }>('/loans', { method: 'POST', body: JSON.stringify(input) })).loan;
    const data = readDemo();
    const existing = data.loans.find(l => l.loanId === input.loanId);
    if (existing) {
      if (existing.borrowerId !== profile.userId || existing.copyId !== input.copyId || existing.pickupDate !== input.pickupDate || (existing.originalDueDate ?? existing.dueDate) !== input.dueDate) throw new Error('This request identifier is already in use.');
      return existing;
    }
    const book = data.books.find(b => b.copyId === input.copyId);
    if (!book) throw new Error('Book not found.');
    if (book.ownerId === profile.userId) throw new Error('You cannot borrow your own copy.');
    if (book.status !== 'AVAILABLE') throw new Error('This copy is currently reserved or borrowed.');
    const offer = book.waitlistOffer;
    if (offer && (offer.state !== 'OFFERED' || offer.userId !== profile.userId || offer.offerId !== input.offerId || offer.expiresAt <= new Date().toISOString())) throw new Error('This copy is held for its timed waitlist offer.');
    if (!offer && input.offerId) throw new Error('This waitlist offer is no longer active.');
    const problem = loanDateProblem(input.pickupDate, input.dueDate, book);
    if (problem) throw new Error(problem);
    const {offerId,...requestInput}=input;
    const loan: Loan = { ...requestInput, ...(offerId ? {waitlistOfferId:offerId} : {}), campusId: profile.campusId, ownerId: book.ownerId, borrowerId: profile.userId, ownerName: book.ownerName, borrowerName: profile.displayName, titleSnapshot: book.title, pickupLocation: book.pickupLocation, status: 'REQUESTED', createdAt: new Date().toISOString() };
    if (offer) book.waitlistOffer = {...offer,state:'CLAIMED',loanId:loan.loanId,claimedAt:new Date().toISOString()};
    data.loans.push(loan); writeDemo(data); return loan;
  },
  async actOnLoan(loanId: string, action: LoanAction, userId: string): Promise<Loan> {
    if (cloudMode) return (await request<{ loan: Loan }>(`/loans/${encodeURIComponent(loanId)}/${action}`, { method: 'POST', body: '{}' })).loan;
    const data = readDemo();
    const loan = data.loans.find(l => l.loanId === loanId);
    if (!loan || (loan.ownerId !== userId && loan.borrowerId !== userId)) throw new Error('Request not found.');
    if (action !== 'cancel' && loan.ownerId !== userId) throw new Error('Only the owner can perform this action.');
    const target = { approve: 'APPROVED', decline: 'DECLINED', cancel: 'CANCELLED', return: 'RETURNED' }[action] as Loan['status'];
    if (loan.status === target) return loan;
    if (action === 'cancel' ? !['REQUESTED', 'APPROVED'].includes(loan.status) : action === 'return' ? loan.status !== 'BORROWED' : loan.status !== 'REQUESTED') throw new Error('This request has already changed. Refresh its status.');
    const book = data.books.find(b => b.copyId === loan.copyId);
    if (action === 'approve') {
      if (!book || book.status !== 'AVAILABLE' || book.activeLoanId) throw new Error('Another request has already reserved this copy.');
      if (book.waitlistOffer && (book.waitlistOffer.state !== 'CLAIMED' || book.waitlistOffer.loanId !== loan.loanId || book.waitlistOffer.offerId !== loan.waitlistOfferId)) throw new Error('The current waitlist offer must be claimed by its recipient first.');
      const problem = loanDateProblem(loan.pickupDate, loan.dueDate, book);
      if (problem) throw new Error(problem);
      delete book.waitlistOffer; delete book.waitlistPending; book.waitlistHeld=false; book.status = 'RESERVED'; book.activeLoanId = loan.loanId; loan.approvedAt = new Date().toISOString();
    }
    if (action === 'decline') loan.declinedAt = new Date().toISOString();
    if (action === 'return') {
      if (!book || book.status !== 'BORROWED' || book.activeLoanId !== loanId) throw new Error('This borrowed copy has changed.');
      loan.returnedAt = new Date().toISOString(); loan.returnedBy = userId; book.status = 'AVAILABLE'; book.availabilityId = loan.loanId; book.waitlistPending = true; delete book.activeLoanId; delete book.waitlistOffer;
    }
    if (action === 'cancel') {
      if (loan.status === 'APPROVED') {
        if (!book || book.status !== 'RESERVED' || book.activeLoanId !== loan.loanId) throw new Error('This reservation has changed. Refresh before trying again.');
        book.status = 'AVAILABLE'; book.availabilityId = loan.loanId; book.waitlistPending = true; delete book.activeLoanId; delete book.waitlistOffer;
      }
      loan.cancelledAt = new Date().toISOString(); loan.cancelledBy = userId;
      delete loan.pickupCodeExpiresAt; const codes = demoCodes(); delete codes[loanId]; localStorage.setItem(demoCodesKey, JSON.stringify(codes));
    }
    if ((action === 'decline' || action === 'cancel') && loan.status === 'REQUESTED' && loan.waitlistOfferId && book?.waitlistOffer?.loanId === loan.loanId) { localStorage.setItem(demoWaitersKey,JSON.stringify(demoWaiters().filter(row=>row.copyId!==loan.copyId||row.userId!==loan.borrowerId))); delete book.waitlistOffer; book.waitlistPending=true; }
    if (action === 'approve') localStorage.setItem(demoWaitersKey,JSON.stringify(demoWaiters().filter(row=>row.copyId!==loan.copyId||row.userId!==loan.borrowerId)));
    loan.status = target; writeDemo(data); return loan;
  },
  async profile(userId: string): Promise<Profile | null> {
    return cloudMode ? (await request<{ profile: Profile | null }>('/me')).profile : readDemo().profiles[userId] ?? null;
  },
  async saveProfile(userId: string, displayName: string, location: ShelfLocation): Promise<Profile> {
    if (cloudMode) return (await request<{ profile: Profile }>('/me', { method: 'PUT', body: JSON.stringify({ displayName, location }) })).profile;
    const data = readDemo();
    const profile = { ...data.profiles[userId], userId, displayName, location, campusId: 'campus-001' };
    data.profiles[userId] = profile; writeDemo(data); return profile;
  },
  async books(userId: string, mine: boolean, cursor?: string, scope?: BrowseLocation, nearby?: NearbySearch, signal?: AbortSignal): Promise<{ books: Book[]; nextCursor?: string }> {
    if (!mine && nearby) {
      if (!cloudMode) return { books: nearbyBooks(readDemo().books, nearby) };
      const cells = nearbyCells(nearby.center, nearby.radiusKm);
      let next = cursor; const matches: Book[] = [];
      // Skip sparse/out-of-radius candidate pages without an unbounded browser request.
      for (let page = 0; page < 5; page++) {
        const result = await request<{books:Book[];nextCursor?:string}>('/books/nearby', {method:'POST', signal, body:JSON.stringify({cells, ...(next ? {cursor:next} : {})})});
        matches.push(...nearbyBooks(result.books,nearby)); next = result.nextCursor;
        if (!next || matches.length >= 24) break;
      }
      return {books:matches, nextCursor:next};
    }
    const params = browseParams(mine ? undefined : scope); if (cursor) params.set('cursor', cursor);
    if (cloudMode) return request(`${mine ? '/me/books' : '/books'}?${params}`, {signal});
    return { books: readDemo().books.filter(b => mine ? b.ownerId === userId : !!scope && inLocation(b.location, scope)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
  },
  async book(copyId: string): Promise<Book> {
    if (cloudMode) return (await request<{ book: Book }>(`/books/${encodeURIComponent(copyId)}`)).book;
    const book = readDemo().books.find(b => b.copyId === copyId);
    if (!book) throw new Error('Book not found.');
    return book;
  },
  async upload(file: File): Promise<string> {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024 || file.size === 0) throw new Error('Choose a JPEG, PNG, or WebP photo under 5 MB.');
    if (!cloudMode) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('Could not read photo.')); reader.readAsDataURL(file);
      });
    }
    const upload = await request<{ key: string; url: string; fields: Record<string, string> }>('/uploads/presign', { method: 'POST', body: JSON.stringify({ contentType: file.type }) });
    const form = new FormData(); Object.entries(upload.fields).forEach(([key, value]) => form.append(key, value)); form.append('file', file);
    const result = await fetch(upload.url, { method: 'POST', body: form });
    if (!result.ok) throw new Error('Photo upload failed. Please try again.');
    return upload.key;
  },
  async updateBookLocation(copyId: string, location: ShelfLocation, userId: string): Promise<Book> {
    if (cloudMode) return (await request<{book: Book}>(`/books/${encodeURIComponent(copyId)}/location`, {method:'PUT', body:JSON.stringify(location)})).book;
    const data = readDemo(); const book = data.books.find(row => row.copyId === copyId);
    if (!book || book.ownerId !== userId || book.status !== 'AVAILABLE' || book.activeLoanId || book.waitlistOffer || book.waitlistPending) throw new Error('Only the owner can update an available copy without a reservation or waitlist hold.');
    book.location = location; delete book.geoPoint; writeDemo(data); return book;
  },
  async createBook(input: BookInput, profile: Profile): Promise<Book> {
    if (cloudMode) return (await request<{ book: Book }>('/books', { method: 'POST', body: JSON.stringify(input) })).book;
    const data = readDemo();
    if (data.books.some(b => b.copyId === input.copyId)) throw new Error('This book has already been listed.');
    const book: Book = { ...input, location: input.location ?? profile.location, ownerId: profile.userId, ownerName: profile.displayName, campusId: profile.campusId, status: 'AVAILABLE', createdAt: new Date().toISOString(), photoUrl: input.photoKey };
    data.books.push(book);
    try { writeDemo(data); } catch { throw new Error('Browser storage is full. Try a smaller photo.'); }
    return book;
  },
};


const discoveryKey = 'winter-shelf-demo-discovery-v1';
const readDiscovery = (): { wishes: Wish[]; notifications: MatchNotification[] } => JSON.parse(localStorage.getItem(discoveryKey) ?? '{"wishes":[],"notifications":[]}');
const saveDiscovery = (data: ReturnType<typeof readDiscovery>) => localStorage.setItem(discoveryKey, JSON.stringify(data));
function repairDemoMatches() {
  const data = readDiscovery();
  for (const wish of data.wishes) for (const book of readDemo().books) {
    const notificationId = `${wish.wishId}:${book.copyId}`;
    if (wishMatches(wish, book, campusToday()) && !data.notifications.some(item => item.notificationId === notificationId)) data.notifications.push({ notificationId, userId: wish.userId, campusId: wish.campusId, wishId: wish.wishId, copyId: book.copyId, title: book.title, author: book.author, ownerName: book.ownerName, createdAt: new Date().toISOString() });
  }
  saveDiscovery(data); return data;
}
export const discoveryApi = {
  async wishes(profile: Profile, mine = false, cursor?: string, scope?: BrowseLocation): Promise<{ wishes: Wish[]; nextCursor?: string }> {
    const params = browseParams(mine ? undefined : scope ?? profile.location); if (cursor) params.set('cursor', cursor);
    if (cloudMode) return request(`${mine ? '/me/wishes' : '/wishes'}?${params}`);
    return { wishes: repairDemoMatches().wishes.filter(wish => wish.campusId === profile.campusId && (mine ? wish.userId === profile.userId : wish.status === 'OPEN' && inLocation(wish.location, scope ?? profile.location ?? {state:''}))).sort((a,b) => b.createdAt.localeCompare(a.createdAt)) };
  },
  async create(input: { title: string; author?: string; note: string }, profile: Profile): Promise<Wish> {
    if (cloudMode) return (await request<{ wish: Wish }>('/wishes', { method: 'POST', body: JSON.stringify(input) })).wish;
    const data = readDiscovery(); const titleKey = bookTitleKey(profile.campusId, input.title);
    const existing = data.wishes.find(wish => wish.userId === profile.userId && JSON.stringify(wish.location) === JSON.stringify(profile.location) && wish.titleKey === titleKey && (wish.author ?? '').toLowerCase() === (input.author ?? '').toLowerCase());
    if (existing) { if (existing.status === 'CLOSED') throw new Error('Reopen this wish from My wishlist.'); return existing; }
    const wish: Wish = { ...input, location: profile.location, wishId: crypto.randomUUID(), userId: profile.userId, displayName: profile.displayName, campusId: profile.campusId, titleKey, status: 'OPEN', createdAt: new Date().toISOString() };
    data.wishes.unshift(wish); saveDiscovery(data); repairDemoMatches(); return wish;
  },
  async setOpen(wish: Wish, open: boolean): Promise<Wish> {
    if (cloudMode) return (await request<{ wish: Wish }>(`/wishes/${wish.wishId}/${open ? 'reopen' : 'close'}`, { method: 'POST', body: '{}' })).wish;
    const data = readDiscovery(); const updated: Wish = { ...wish, status: open ? 'OPEN' : 'CLOSED' }; data.wishes = data.wishes.map(row => row.wishId === wish.wishId ? updated : row); saveDiscovery(data); repairDemoMatches(); return updated;
  },
  async notifications(profile: Profile, cursor?: string): Promise<{ notifications: MatchNotification[]; nextCursor?: string }> {
    if (cloudMode) return request(`/me/notifications${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
    const data = repairDemoMatches(); const books = readDemo().books;
    return { notifications: filterDemoNotifications(data.notifications.filter(item => item.userId === profile.userId),profile,()=> 'bookMatches').map(item => ({ ...item, available: books.some(book => book.copyId === item.copyId && data.wishes.some(wish => wish.wishId === item.wishId && wishMatches(wish, book, campusToday()))), wishOpen: data.wishes.some(wish => wish.wishId === item.wishId && wish.status === 'OPEN') })).sort((a,b) => b.createdAt.localeCompare(a.createdAt)) };
  },
  async markRead(notificationId: string) {
    if (cloudMode) { await request(`/notifications/${notificationId}/read`, { method: 'POST', body: '{}' }); return; }
    const data = readDiscovery(); data.notifications = data.notifications.map(item => item.notificationId === notificationId ? { ...item, readAt: new Date().toISOString() } : item); saveDiscovery(data);
  },
};

// Browser demo reconstructs current lifecycle events; AWS stores the full activity history.
export const alertsApi = {
  async list(profile: Profile, cursor?: string): Promise<{ alerts: LoanAlert[]; nextCursor?: string }> {
    if (cloudMode) return request(`/me/alerts${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
    const read = JSON.parse(localStorage.getItem('winter-shelf-alert-reads') ?? '{}') as Record<string, string>;
    const alerts: LoanAlert[] = [];
    for (const loan of readDemo().loans.filter(row => [row.ownerId, row.borrowerId].includes(profile.userId))) {
      const owner = profile.userId === loan.ownerId;
      const add = (kind: AlertKind, createdAt: string) => {
        const notificationId = `${loan.loanId}:${kind}:${kind.startsWith('EXTENSION_') ? loan.extensionVersion ?? 0 : loan.pickupPlanVersion ?? 0}`;
        const item: LoanAlert = { notificationId, loanId: loan.loanId, copyId: loan.copyId, title: loan.titleSnapshot, kind, createdAt, dueDate: loan.dueDate, planVersion: loan.pickupPlanVersion, meetingAt: kind.startsWith('PICKUP_') ? loan.pickupPlan?.at : undefined, meetingLocation: kind.startsWith('PICKUP_') ? loan.pickupPlan?.location : undefined, extensionVersion: loan.extensionVersion, extensionRequestId: loan.extension?.requestId, requestedDueDate: loan.extension?.requestedDueDate, readAt: read[notificationId], current: true, requestAvailable: true };
        item.current = alertCurrent(item, loan); alerts.push(item);
      };
      if (loan.extension) { if (owner && loan.extension.state === 'PENDING') add('EXTENSION_REQUESTED',loan.extension.requestedAt); else if (!owner && loan.extension.decidedAt) add(loan.extension.state === 'APPROVED' ? 'EXTENSION_APPROVED' : 'EXTENSION_DECLINED',loan.extension.decidedAt); }
      if (owner) add('REQUEST_RECEIVED', loan.createdAt);
      if (!owner && loan.approvedAt) add('REQUEST_APPROVED', loan.approvedAt);
      if (!owner && loan.declinedAt) add('REQUEST_DECLINED', loan.declinedAt);
      if (loan.cancelledAt && loan.cancelledBy !== profile.userId) add('RESERVATION_CANCELLED', loan.cancelledAt);
      if (loan.pickupPlan?.state === 'PROPOSED' && loan.pickupPlan.proposedBy !== profile.userId) add('PICKUP_PROPOSED', loan.pickupPlan.proposedAt);
      if (loan.pickupPlan?.confirmedAt && loan.pickupPlan.proposedBy === profile.userId) add('PICKUP_CONFIRMED', loan.pickupPlan.confirmedAt);
      if (!owner && loan.pickedUpAt) add('PICKUP_COMPLETED', loan.pickedUpAt);
      if (!owner && loan.returnedAt) add('RETURN_CONFIRMED', loan.returnedAt);
      for (const kind of reminderKinds) if ((!owner || kind === 'OVERDUE' || kind === 'PICKUP_REMINDER') && reminderRelevant(loan, kind) && Date.now() >= reminderThreshold(loan, kind)) add(kind, new Date(reminderThreshold(loan, kind)).toISOString());
    }
    for (const member of demoWaiters().filter(row=>row.userId===profile.userId)) { const book=readDemo().books.find(row=>row.copyId===member.copyId); const offer=book?.waitlistOffer; if(book?.status==='AVAILABLE' && offer?.userId===profile.userId && offer.joinId===member.joinId && offer.state==='OFFERED' && offer.expiresAt>new Date().toISOString()){ const notificationId=`offer-${offer.offerId}`; alerts.push({notificationId,copyId:book.copyId,title:book.title,kind:'WAITLIST_OFFER',createdAt:offer.offeredAt,dueDate:'',readAt:read[notificationId],availabilityId:book.availabilityId,joinId:member.joinId,offerId:offer.offerId,offerExpiresAt:offer.expiresAt,current:true,copyAvailable:true,requestAvailable:false}); if(Date.parse(offer.expiresAt)-Date.now()<=3600000){ const reminderId=`offer-reminder-${offer.offerId}`; alerts.push({notificationId:reminderId,copyId:book.copyId,title:book.title,kind:'WAITLIST_OFFER_EXPIRING',createdAt:new Date(Math.max(Date.parse(offer.offeredAt),Date.parse(offer.expiresAt)-3600000)).toISOString(),dueDate:'',readAt:read[reminderId],availabilityId:book.availabilityId,joinId:member.joinId,offerId:offer.offerId,offerExpiresAt:offer.expiresAt,current:true,copyAvailable:true,requestAvailable:false}); } } }
    return { alerts: filterDemoNotifications(alerts,profile,item=>alertPreference[item.kind]).sort((a,b) => b.createdAt.localeCompare(a.createdAt)) };
  },
  async markRead(id: string) {
    if (cloudMode) { await request(`/alerts/${encodeURIComponent(id)}/read`, { method: 'POST', body: '{}' }); return; }
    const read = JSON.parse(localStorage.getItem('winter-shelf-alert-reads') ?? '{}'); read[id] ??= new Date().toISOString(); localStorage.setItem('winter-shelf-alert-reads', JSON.stringify(read));
  },
  async loan(id: string, profile: Profile): Promise<Loan> {
    if (cloudMode) return (await request<{ loan: Loan }>(`/loans/${encodeURIComponent(id)}`)).loan;
    const loan = readDemo().loans.find(row => row.loanId === id && [row.ownerId,row.borrowerId].includes(profile.userId)); if (!loan) throw new Error('Request not found.'); return loan;
  },
};

type DemoWaiter = { copyId: string; userId: string; campusId: string; joinId: string; joinedAt: string };
const demoWaitersKey = 'winter-shelf-waitlist-v1';
const demoWaiters = (): DemoWaiter[] => JSON.parse(localStorage.getItem(demoWaitersKey) ?? '[]');
export const waitlistApi = {
  async state(copyId: string, profile: Profile): Promise<WaitlistState> {
    if (cloudMode) return request(`/books/${encodeURIComponent(copyId)}/waitlist`);
    const book = readDemo().books.find(row => row.copyId === copyId); if (!book) throw new Error('Book not found.');
    const rows = demoWaiters().filter(row => row.copyId === copyId && row.campusId === profile.campusId).sort(waitlistOrder); const own = rows.find(row => row.userId === profile.userId);
    const active = readDemo().loans.find(row => row.loanId === book.activeLoanId);
    const held = !!book.waitlistHeld; const offer = readerOffer(book,profile.userId,own?.joinId);
    const reason = book.ownerId === profile.userId ? 'You own this copy.' : active?.borrowerId === profile.userId ? 'This copy is already reserved for you or borrowed by you.' : book.availableUntil < campusToday() ? 'This copy’s availability window has ended.' : book.status === 'AVAILABLE' && !held ? 'This copy is available. You can request it now.' : undefined;
    return { entry: own ? {copyId,joinId:own.joinId,joinedAt:own.joinedAt,position:rows.indexOf(own)+1,total:rows.length,held,offer,available:book.status==='AVAILABLE'&&book.availableUntil>=campusToday()&&(!held||offer?.state==='OFFERED')} : null, total:rows.length, canJoin:!reason&&!own, held,offer,reason };
  },
  async join(copyId: string, joinId: string, profile: Profile): Promise<WaitlistState> {
    if (cloudMode) return request(`/books/${encodeURIComponent(copyId)}/waitlist`,{method:'POST',body:JSON.stringify({joinId})});
    const state = await this.state(copyId,profile); if (state.entry) return state; if (!state.canJoin) throw new Error(state.reason??'Cannot join this waitlist.');
    const rows = demoWaiters(); rows.push({copyId,userId:profile.userId,campusId:profile.campusId,joinId,joinedAt:new Date().toISOString()}); localStorage.setItem(demoWaitersKey,JSON.stringify(rows)); return this.state(copyId,profile);
  },
  async leave(entry: Pick<WaitlistEntry,'copyId'|'joinId'>, profile: Profile) {
    if (cloudMode) { await request(`/books/${encodeURIComponent(entry.copyId)}/waitlist/leave`,{method:'POST',body:JSON.stringify({joinId:entry.joinId})}); return; }
    const data=readDemo(); const book=data.books.find(row=>row.copyId===entry.copyId); if(book?.waitlistOffer?.userId===profile.userId && book.waitlistOffer.state==='CLAIMED') throw new Error('Cancel your pending request to release this claimed offer.');
    const rows = demoWaiters(); const own = rows.find(row=>row.copyId===entry.copyId&&row.userId===profile.userId); if (own && own.joinId!==entry.joinId) throw new Error('Your waitlist entry changed. Refresh first.');
    localStorage.setItem(demoWaitersKey,JSON.stringify(rows.filter(row=>row.copyId!==entry.copyId||row.userId!==profile.userId)));
    if(book?.waitlistOffer?.userId===profile.userId){delete book.waitlistOffer;book.waitlistPending=true;writeDemo(data);}
  },
  async mine(profile: Profile, cursor?: string): Promise<{entries:WaitlistListing[];nextCursor?:string}> {
    if(cloudMode) return request(`/me/waitlist${cursor?`?cursor=${encodeURIComponent(cursor)}`:''}`);
    const entries:WaitlistListing[]=[];
    for(const member of demoWaiters().filter(row=>row.userId===profile.userId)){ const state=await this.state(member.copyId,profile);const book=readDemo().books.find(row=>row.copyId===member.copyId); if(state.entry) entries.push({...state.entry,title:book?.title??'Copy no longer listed',status:book?.status??'UNLISTED',availableUntil:book?.availableUntil}); }
    return {entries:entries.sort((a,b)=>b.joinedAt.localeCompare(a.joinedAt))};
  },
};

function reconcileDemoOffers(data: {books:Book[];profiles:Record<string,Profile>;loans:Loan[]}) {
  let dirty=false; let members=demoWaiters(); const now=new Date();
  for(const book of data.books){
    if(book.status!=='AVAILABLE'||!book.availabilityId){book.waitlistHeld=false;continue;}
    const old=book.waitlistOffer;
    if(old?.state==='OFFERED'&&(old.expiresAt<=now.toISOString()||book.availableUntil<campusToday())){members=members.filter(row=>row.copyId!==book.copyId||row.userId!==old.userId||row.joinId!==old.joinId);delete book.waitlistOffer;dirty=true;}
    if(!book.waitlistOffer&&book.availableUntil>=campusToday()){
      const head=members.filter(row=>row.copyId===book.copyId&&row.userId!==book.ownerId).sort(waitlistOrder)[0];
      if(head){book.waitlistOffer={offerId:crypto.randomUUID(),userId:head.userId,joinId:head.joinId,availabilityId:book.availabilityId,offeredAt:now.toISOString(),expiresAt:offerDeadline(book.availableUntil,now),state:'OFFERED'};dirty=true;}
    }
    if(book.waitlistPending){delete book.waitlistPending;dirty=true;}book.waitlistHeld=!!book.waitlistOffer;
  }
  if(dirty){localStorage.setItem(demoWaitersKey,JSON.stringify(members));localStorage.setItem(demoKey,JSON.stringify(data));}
}

function filterDemoNotifications<T extends {notificationId:string}>(rows:T[],profile:Profile,category:(row:T)=>PreferenceKey):T[] {
  const key=`${demoKey}-delivery-${profile.userId}`;
  const seen=JSON.parse(localStorage.getItem(key)??'{}') as Record<string,boolean>;
  const settings=JSON.parse(localStorage.getItem(`${demoKey}-preferences-${profile.userId}`)??'null');
  const prefs=normalizePreferences(settings?.preferences);
  for(const row of rows)seen[row.notificationId]??=prefs[category(row)];
  localStorage.setItem(key,JSON.stringify(seen));return rows.filter(row=>seen[row.notificationId]);
}
export const preferenceApi = {
  async get(profile:Profile):Promise<PreferenceSettings> {
    if(cloudMode)return request('/me/notification-preferences');
    const saved=JSON.parse(localStorage.getItem(`${demoKey}-preferences-${profile.userId}`)??'null');
    return saved??{preferences:defaultPreferences(),version:0};
  },
  async save(profile:Profile,preferences:NotificationPreferences,expectedVersion:number):Promise<PreferenceSettings> {
    if(cloudMode)return request('/me/notification-preferences',{method:'PUT',body:JSON.stringify({preferences,expectedVersion})});
    await alertsApi.list(profile);await discoveryApi.notifications(profile);
    const saved=await this.get(profile);if(saved.version!==expectedVersion)throw new Error('Settings changed. Reload settings before saving.');
    const next={preferences,version:expectedVersion+1};localStorage.setItem(`${demoKey}-preferences-${profile.userId}`,JSON.stringify(next));return next;
  },
};
