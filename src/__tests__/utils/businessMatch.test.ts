import { findBusinessForClient, clientsForBusiness } from '../../utils/businessMatch';

const bizA = { id: 'a', businessName: 'Acme' };
const bizB = { id: 'b', businessName: 'Acme' };
const bizC = { id: 'c', businessName: 'Solo' };

describe('findBusinessForClient', () => {
  it('matches by id even when the name belongs to another business', () => {
    expect(findBusinessForClient([bizA, bizB], { businessId: 'b', businessName: 'Acme' })).toBe(bizB);
  });
  it('refuses to guess when the name is ambiguous', () => {
    expect(findBusinessForClient([bizA, bizB], { businessName: 'Acme' })).toBeUndefined();
  });
  it('falls back to a unique name for legacy rows without an id', () => {
    expect(findBusinessForClient([bizA, bizC], { businessName: 'Solo' })).toBe(bizC);
  });
  it('returns undefined when nothing matches', () => {
    expect(findBusinessForClient([bizA], {})).toBeUndefined();
    expect(findBusinessForClient([bizA], { businessName: 'Nobody' })).toBeUndefined();
    expect(findBusinessForClient([bizA], { businessId: 'zzz' })).toBeUndefined();
  });
});

describe('clientsForBusiness', () => {
  const clients = [
    { businessId: 'a', businessName: 'Acme' },
    { businessId: 'b', businessName: 'Acme' },
    { businessName: 'Solo' },
    { businessName: 'Acme' },
  ];
  it('attributes id-carrying rows to their own business only', () => {
    expect(clientsForBusiness(clients, bizA, [bizA, bizB])).toEqual([clients[0]]);
    expect(clientsForBusiness(clients, bizB, [bizA, bizB])).toEqual([clients[1]]);
  });
  it('includes a legacy nameless-id row only when the name is unique', () => {
    expect(clientsForBusiness(clients, bizC, [bizA, bizC])).toEqual([clients[2]]);
    // 'Acme' is ambiguous here, so the legacy row is excluded, not cross-attributed.
    expect(clientsForBusiness(clients, bizA, [bizA, bizB])).not.toContain(clients[3]);
  });
});
