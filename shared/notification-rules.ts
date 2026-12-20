import { campusToday, type Loan } from './loan-rules.js';
export const reminderKinds = ['PICKUP_REMINDER', 'DUE_SOON', 'DUE_TODAY', 'OVERDUE'] as const;
export type ReminderKind = typeof reminderKinds[number];
export type AlertKind = ReminderKind | 'REQUEST_RECEIVED' | 'REQUEST_APPROVED' | 'REQUEST_DECLINED' | 'RESERVATION_CANCELLED' | 'PICKUP_PROPOSED' | 'PICKUP_CONFIRMED' | 'PICKUP_COMPLETED' | 'RETURN_CONFIRMED' | 'EXTENSION_REQUESTED' | 'EXTENSION_APPROVED' | 'EXTENSION_DECLINED' | 'WAITLIST_AVAILABLE' | 'WAITLIST_OFFER' | 'WAITLIST_OFFER_EXPIRING';
export interface LoanAlert {
  notificationId: string; loanId?: string; copyId: string; title: string; kind: AlertKind; createdAt: string;
  offerId?: string; offerExpiresAt?: string; availabilityId?: string; joinId?: string; copyAvailable?: boolean;
  actorName?: string; dueDate: string; planVersion?: number; meetingAt?: string; meetingLocation?: string;
  extensionVersion?: number; extensionRequestId?: string; requestedDueDate?: string;
  readAt?: string; current: boolean; requestAvailable: boolean;
}
export interface ReminderInput { loanId: string; kind: ReminderKind; expectedDueDate: string; expectedPlanVersion: number }
export const alertLabels: Record<AlertKind, string> = {
  WAITLIST_OFFER_EXPIRING: 'Your waitlist offer expires soon',
  WAITLIST_OFFER: 'Your 24-hour waitlist offer',
  WAITLIST_AVAILABLE: 'A copy is back on the shelf',
  REQUEST_RECEIVED: 'New borrowing request', REQUEST_APPROVED: 'Request approved', REQUEST_DECLINED: 'Request declined', RESERVATION_CANCELLED: 'Reservation cancelled',
  PICKUP_PROPOSED: 'Pickup proposed', PICKUP_CONFIRMED: 'Pickup confirmed', PICKUP_COMPLETED: 'Book picked up', RETURN_CONFIRMED: 'Return confirmed',
  EXTENSION_REQUESTED: 'More time requested', EXTENSION_APPROVED: 'Extension approved', EXTENSION_DECLINED: 'Extension declined',
  PICKUP_REMINDER: 'Pickup coming up', DUE_SOON: 'Return tomorrow', DUE_TODAY: 'Return today', OVERDUE: 'Return overdue',
};
const dayOffset = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
export function reminderThreshold(loan: Loan, kind: ReminderKind): number {
  if (kind === 'PICKUP_REMINDER') return Date.parse(loan.pickupPlan?.at ?? '') - 3600000;
  return Date.parse(`${dayOffset(loan.dueDate, kind === 'DUE_SOON' ? -1 : kind === 'OVERDUE' ? 1 : 0)}T09:00:00+05:30`);
}
export function reminderRelevant(loan: Loan, kind: ReminderKind, now = new Date()): boolean {
  if (kind === 'PICKUP_REMINDER') return loan.status === 'APPROVED' && loan.pickupPlan?.state === 'CONFIRMED' && Date.parse(loan.pickupPlan.at) > now.getTime();
  if (loan.status !== 'BORROWED') return false;
  const today = campusToday(now);
  return kind === 'DUE_SOON' ? today <= dayOffset(loan.dueDate, -1) : kind === 'DUE_TODAY' ? today <= loan.dueDate : true;
}
export function reminderSchedules(loan: Loan, now = new Date()): { input: ReminderInput; at: string }[] {
  return reminderKinds.filter(kind => reminderRelevant(loan, kind, now)).map(kind => ({
    input: { loanId: loan.loanId, kind, expectedDueDate: loan.dueDate, expectedPlanVersion: loan.pickupPlanVersion ?? 0 },
    at: new Date(Math.ceil(Math.max(reminderThreshold(loan, kind), now.getTime() + 90000) / 60000) * 60000).toISOString(),
  }));
}
export function alertCurrent(alert: Pick<LoanAlert, 'kind' | 'planVersion' | 'dueDate' | 'extensionVersion' | 'extensionRequestId'>, loan: Loan, now = new Date()): boolean {
  if (alert.kind.startsWith('EXTENSION_')) return loan.status === 'BORROWED' && alert.extensionVersion === loan.extensionVersion && alert.extensionRequestId === loan.extension?.requestId && loan.extension?.state === ({ EXTENSION_REQUESTED: 'PENDING', EXTENSION_APPROVED: 'APPROVED', EXTENSION_DECLINED: 'DECLINED' } as Record<string,string>)[alert.kind];
  if (reminderKinds.includes(alert.kind as ReminderKind)) return alert.dueDate === loan.dueDate && (alert.kind !== 'PICKUP_REMINDER' || alert.planVersion === (loan.pickupPlanVersion ?? 0)) && reminderRelevant(loan, alert.kind as ReminderKind, now);
  if (alert.kind === 'PICKUP_PROPOSED' || alert.kind === 'PICKUP_CONFIRMED') return loan.status === 'APPROVED' && alert.planVersion === loan.pickupPlanVersion && loan.pickupPlan?.state === (alert.kind === 'PICKUP_PROPOSED' ? 'PROPOSED' : 'CONFIRMED');
  return loan.status === ({ REQUEST_RECEIVED: 'REQUESTED', REQUEST_APPROVED: 'APPROVED', REQUEST_DECLINED: 'DECLINED', RESERVATION_CANCELLED: 'CANCELLED', PICKUP_COMPLETED: 'BORROWED', RETURN_CONFIRMED: 'RETURNED' } as Record<string, string>)[alert.kind];
}
