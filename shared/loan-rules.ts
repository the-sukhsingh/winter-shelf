export type LoanStatus = 'REQUESTED' | 'APPROVED' | 'DECLINED' | 'CANCELLED' | 'BORROWED' | 'RETURNED';
export interface PickupPlan {
  proposalId: string; at: string; location: string; note: string;
  state: 'PROPOSED' | 'CONFIRMED'; proposedBy: string; proposedAt: string;
  confirmedBy?: string; confirmedAt?: string;
}
export interface PickupProposalInput { proposalId: string; expectedVersion: number; at: string; location: string; note: string }
export interface LoanExtension {
  requestId: string; fromDueDate: string; requestedDueDate: string; reason: string;
  state: 'PENDING' | 'APPROVED' | 'DECLINED'; requestedAt: string; decidedAt?: string; decidedBy?: string;
}
export interface ExtensionInput { requestId: string; expectedVersion: number; requestedDueDate: string; reason: string }
export type ExtensionAction = 'extension-request' | 'extension-approve' | 'extension-decline';
export interface Loan {
  loanId: string; copyId: string; campusId: string;
  ownerId: string; borrowerId: string; ownerName: string; borrowerName: string;
  titleSnapshot: string; pickupLocation: string;
  pickupDate: string; dueDate: string; status: LoanStatus; createdAt: string;
  approvedAt?: string; declinedAt?: string; cancelledAt?: string; cancelledBy?: string;
  pickedUpAt?: string; pickupConfirmedBy?: string; returnedAt?: string; returnedBy?: string;
  pickupCodeExpiresAt?: string;
  pickupPlan?: PickupPlan; pickupPlanVersion?: number;
  waitlistOfferId?: string;
  originalDueDate?: string; extension?: LoanExtension; extensionVersion?: number;
  journeyNote?: import('./journey-rules.js').JourneyNote; journeyNoteVersion?: number;
  dueStatus?: DueStatus; daysUntilDue?: number | null;
}
export interface LoanInput { loanId: string; copyId: string; pickupDate: string; dueDate: string; offerId?: string }
export type LoanAction = 'approve' | 'decline' | 'cancel' | 'return';
export type DueStatus = 'NOT_STARTED' | 'UPCOMING' | 'DUE_TODAY' | 'OVERDUE' | 'RETURNED' | 'CLOSED';
export const PICKUP_CODE_LIFETIME_MS = 10 * 60 * 1000;
export const PICKUP_CODE_COOLDOWN_MS = 30 * 1000;
export const PICKUP_CODE_ATTEMPTS = 5;

export function campusToday(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const value = (type: string) => parts.find(p => p.type === type)!.value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}
export function loanDateProblem(pickup: string, due: string, book: { availableFrom: string; availableUntil: string }, today = campusToday()): string | null {
  if (pickup < today) return 'Pickup cannot be in the past.';
  if (due < pickup) return 'Return date must be on or after pickup.';
  if (pickup < book.availableFrom || due > book.availableUntil) return 'Choose dates within this copy’s availability window.';
  return null;
}
export function extensionDateProblem(requested: string, due: string, availableUntil: string, today = campusToday()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requested) || !Number.isFinite(Date.parse(`${requested}T00:00:00Z`)) || new Date(`${requested}T00:00:00Z`).toISOString().slice(0, 10) !== requested) return 'Choose a valid return date.';
  if (requested <= due) return 'Choose a date later than the current return deadline.';
  if (requested < today) return 'The new return date cannot be in the past.';
  if (requested > availableUntil) return 'Choose a date within this copy’s availability window.';
  return null;
}

export function pickupDateProblem(loan: Pick<Loan, 'pickupDate' | 'dueDate' | 'pickupPlan'>, today = campusToday()): string | null {
  if (loan.pickupPlan?.state === 'PROPOSED') return 'Confirm the pending pickup arrangements before generating or using a pickup code.';
  const date = loan.pickupPlan?.state === 'CONFIRMED' ? campusToday(new Date(loan.pickupPlan.at)) : loan.pickupDate;
  if (today < date) return 'Pickup codes are available on the agreed pickup date.';
  if (today > loan.dueDate) return 'The return date has passed. Cancel this reservation and agree new dates.';
  return null;
}

export function pickupMeetingProblem(at: string, loan: Pick<Loan, 'pickupDate' | 'dueDate'>, now = new Date()): string | null {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return 'Choose a valid pickup date and time.';
  if (time <= now.getTime()) return 'Choose a pickup time in the future.';
  const date = campusToday(new Date(time));
  if (date < loan.pickupDate || date > loan.dueDate) return 'Pickup must be within the agreed borrowing dates.';
  return null;
}

export function campusDateTimeInput(date: Date): string {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
  return `${campusToday(date)}T${time}`;
}

export function loanDue(loan: Pick<Loan, 'status' | 'dueDate'>, today = campusToday()): { dueStatus: DueStatus; daysUntilDue: number | null } {
  if (loan.status === 'RETURNED') return { dueStatus: 'RETURNED', daysUntilDue: null };
  if (loan.status !== 'BORROWED') return { dueStatus: ['REQUESTED', 'APPROVED'].includes(loan.status) ? 'NOT_STARTED' : 'CLOSED', daysUntilDue: null };
  const daysUntilDue = Math.round((Date.parse(`${loan.dueDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  return { dueStatus: daysUntilDue < 0 ? 'OVERDUE' : daysUntilDue === 0 ? 'DUE_TODAY' : 'UPCOMING', daysUntilDue };
}
