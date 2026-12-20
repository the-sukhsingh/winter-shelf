import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleCoordination, proposalSchema } from '../functions/coordination.js';
import { handleHandover, type StoredLoan } from '../functions/pickup.js';
import { campusDateTimeInput, pickupDateProblem, pickupMeetingProblem, type PickupPlan } from '../../shared/loan-rules.js';
const config = { loans:'loans',books:'books',campusId:'campus' };
const base: StoredLoan = { loanId:'loan',copyId:'copy',ownerId:'owner',borrowerId:'reader',ownerName:'Owner',borrowerName:'Reader',campusId:'campus',titleSnapshot:'Winter book',pickupLocation:'Library',pickupDate:'2026-12-18',dueDate:'2026-12-25',createdAt:'2026-12-18T09:00:00Z',status:'APPROVED' };
const proposal = { proposalId:'1d23ac1e-e24a-4bf2-8bcd-3b5e20c4cd60',expectedVersion:0,at:'2026-12-18T16:30:00+05:30',location:'Library front desk',note:'Beside the entrance' };
const plan: PickupPlan = { ...proposal, at:'2026-12-18T11:00:00.000Z',state:'PROPOSED',proposedBy:'reader',proposedAt:'2026-12-18T10:00:00.000Z' };
const send = vi.fn(); const db = {send} as any;
beforeEach(()=>{send.mockReset().mockResolvedValue({});vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-18T10:00:00Z'));});
afterEach(()=>vi.useRealTimers());
describe('pickup coordination',()=>{
  it('validates timezone, location, ownership injection and optimistic version',()=>{
    for(const input of [{...proposal,at:'2026-12-18T16:30:00'},{...proposal,location:'x'},{...proposal,ownerId:'victim'},{...proposal,expectedVersion:-1}])expect(proposalSchema.safeParse(input).success).toBe(false);
  });
  it('keeps the meeting in the future and within campus borrowing dates',()=>{
    expect(pickupMeetingProblem('2026-12-18T09:59:00Z',base)).toMatch(/future/);
    expect(pickupMeetingProblem('2026-12-25T18:30:00Z',base)).toMatch(/within/);
    expect(pickupMeetingProblem('2026-12-25T18:29:00Z',base)).toBeNull();
    expect(campusDateTimeInput(new Date('2026-12-18T18:30:00Z'))).toBe('2026-12-19T00:00');
  });
  it('requires a party and an approved reservation',async()=>{
    await expect(handleCoordination('pickup-proposal',base,proposal,'stranger',db,config)).rejects.toMatchObject({statusCode:404});
    await expect(handleCoordination('pickup-proposal',{...base,campusId:'other'},proposal,'reader',db,config)).rejects.toMatchObject({statusCode:404});
    for(const status of ['REQUESTED','CANCELLED','BORROWED','RETURNED'] as const)await expect(handleCoordination('pickup-proposal',{...base,status},proposal,'reader',db,config)).rejects.toMatchObject({statusCode:409});
    expect(send).not.toHaveBeenCalled();
  });
  it('normalizes time and guards the loan version and matching reserved copy atomically',async()=>{
    const result=await handleCoordination('pickup-proposal',base,proposal,'reader',db,config);
    expect(result.data.loan).toMatchObject({pickupPlanVersion:1,pickupPlan:{at:'2026-12-18T11:00:00.000Z',proposedBy:'reader',state:'PROPOSED'}});
    const writes=send.mock.calls[0][0].input.TransactItems;
    expect(writes[0].Update.ConditionExpression).toContain('attribute_not_exists(pickupPlanVersion)');
    expect(writes[0].Update.UpdateExpression).toContain('REMOVE pickupCodeHash');
    expect(writes[1].ConditionCheck.ConditionExpression).toContain('activeLoanId = :loan');
  });
  it('lets an owner counter-propose and strips old code fields from the response',async()=>{
    const result=await handleCoordination('pickup-proposal',{...base,pickupPlan:plan,pickupPlanVersion:1,pickupCodeHash:'old',pickupCodeSalt:'old',pickupCodeExpiresAt:'soon'}, {...proposal,proposalId:'1e36f1b0-c989-4b3b-b6aa-3444197e95cd',expectedVersion:1},'owner',db,config);
    expect(result.data.loan.pickupPlan?.proposedBy).toBe('owner');expect(result.data.loan).not.toHaveProperty('pickupCodeExpiresAt');expect(result.data.loan).not.toHaveProperty('pickupCodeHash');
  });
  it('does not let proposers accept themselves',async()=>{
    await expect(handleCoordination('pickup-agreement',{...base,pickupPlan:plan,pickupPlanVersion:1},{proposalId:plan.proposalId,expectedVersion:1},'reader',db,config)).rejects.toMatchObject({statusCode:403});
    expect(send).not.toHaveBeenCalled();
  });
  it('requires the current proposal and rejects stale counter-proposals',async()=>{
    const loan={...base,pickupPlan:plan,pickupPlanVersion:1};
    await expect(handleCoordination('pickup-agreement',loan,{proposalId:'1e36f1b0-c989-4b3b-b6aa-3444197e95cd',expectedVersion:1},'owner',db,config)).rejects.toMatchObject({statusCode:409});
    await expect(handleCoordination('pickup-proposal',loan,{...proposal,proposalId:'1e36f1b0-c989-4b3b-b6aa-3444197e95cd',expectedVersion:0},'owner',db,config)).rejects.toMatchObject({statusCode:409});
  });
  it('confirms as the other person and increments the version',async()=>{
    const result=await handleCoordination('pickup-agreement',{...base,pickupPlan:plan,pickupPlanVersion:1},{proposalId:plan.proposalId,expectedVersion:1},'owner',db,config);
    expect(result.data.loan).toMatchObject({pickupPlanVersion:2,pickupPlan:{state:'CONFIRMED',confirmedBy:'owner'}});
    expect(send.mock.calls[0][0].input.TransactItems[0].Update.ConditionExpression).toContain('pickupPlanVersion = :planVersion');
  });
  it('replays a successful proposal or acceptance without rewriting the plan',async()=>{
    const pending={...base,pickupPlan:plan,pickupPlanVersion:1};
    await handleCoordination('pickup-proposal',pending,proposal,'reader',db,config);
    const confirmed={...pending,pickupPlan:{...plan,state:'CONFIRMED' as const,confirmedBy:'owner'}};
    await handleCoordination('pickup-agreement',confirmed,{proposalId:plan.proposalId,expectedVersion:1},'owner',db,config);
    expect(send).not.toHaveBeenCalled();
  });
  it('rejects acceptance after the proposed time passes',async()=>{
    await expect(handleCoordination('pickup-agreement',{...base,pickupPlan:{...plan,at:'2026-12-18T09:00:00Z'},pickupPlanVersion:1},{proposalId:plan.proposalId,expectedVersion:1},'owner',db,config)).rejects.toMatchObject({statusCode:409});
  });
  it('blocks handover codes for pending or future-day arrangements',async()=>{
    expect(pickupDateProblem({...base,pickupPlan:plan})).toMatch(/pending/);
    expect(pickupDateProblem({...base,pickupPlan:{...plan,state:'CONFIRMED',at:'2026-12-19T10:00:00Z'}})).toMatch(/agreed pickup date/);
    await expect(handleHandover('pickup-code',{...base,pickupPlan:plan,pickupPlanVersion:1},{},'reader',db,config)).rejects.toMatchObject({statusCode:409});
    expect(send).not.toHaveBeenCalled();
  });
  it('guards pickup-code issuance against a concurrent plan change',async()=>{
    await handleHandover('pickup-code',{...base,pickupPlan:{...plan,state:'CONFIRMED'},pickupPlanVersion:2},{},'reader',db,config);
    const update=send.mock.calls[0][0].input.TransactItems[0].Update;
    expect(update.ConditionExpression).toContain('pickupPlanVersion = :planVersion');expect(update.ExpressionAttributeValues[':planVersion']).toBe(2);
  });
});
