// Single source of truth for how a customer (business or individual) is labelled in admin UIs.
// Individual customers are stored as a businesses row named `Individual: <email>`; that storage
// string must never be shown. Individuals display as the person's own name.

export interface CustomerDisplayInput {
  businessName?: string | null;
  isIndividual?: boolean | null;
  firstName?: string | null;
  lastName?: string | null;
}

export interface CustomerDisplay {
  label: string;
  kind: 'individual' | 'business';
}

const INDIVIDUAL_PREFIX = /^Individual:\s*/;

export function getCustomerDisplay(input: CustomerDisplayInput): CustomerDisplay {
  const stored = input.businessName || '';
  if (input.isIndividual) {
    const person = [input.firstName, input.lastName]
      .map(part => (part || '').trim())
      .filter(Boolean)
      .join(' ');
    return { label: person || stored.replace(INDIVIDUAL_PREFIX, ''), kind: 'individual' };
  }
  return { label: stored, kind: 'business' };
}
