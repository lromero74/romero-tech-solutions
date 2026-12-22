// Business identity matching without name-keyed cross-attribution.
//
// Businesses are keyed by id everywhere that matters. A few older flows
// still carry only a business name, so these helpers resolve by id first
// and accept a name match ONLY when exactly one business bears that name.
// That preserves legacy rows while making duplicate names unmatchable
// instead of attributing one business's clients to another.

interface BusinessLike {
  id: string;
  businessName: string;
}

interface ClientLike {
  businessId?: string;
  businessName?: string;
}

/** The business a client row belongs to, or undefined when ambiguous. */
export function findBusinessForClient<T extends BusinessLike>(
  businesses: T[],
  client: ClientLike
): T | undefined {
  if (client.businessId) {
    return businesses.find(b => b.id === client.businessId);
  }
  if (!client.businessName) return undefined;
  const named = businesses.filter(b => b.businessName === client.businessName);
  return named.length === 1 ? named[0] : undefined;
}

/** Clients belonging to a business: id match, plus legacy nameless-id rows only when unambiguous. */
export function clientsForBusiness<T extends ClientLike, B extends BusinessLike>(
  clients: T[],
  business: B,
  businesses: BusinessLike[]
): T[] {
  const nameIsUnique =
    businesses.filter(b => b.businessName === business.businessName).length === 1;
  return clients.filter(c => {
    if (c.businessId) return c.businessId === business.id;
    return nameIsUnique && c.businessName === business.businessName;
  });
}
