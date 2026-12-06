/**
 * Confirmation text shown after a service request is closed from the admin list.
 * With an invoice: "Request SR-1 closed — invoice INV-1 created". Without one
 * (non-Complete closure reasons) the server's own message is used.
 */
export const buildCloseNotice = (
  requestNumber: string | null | undefined,
  response: { message?: string; data?: { invoice?: { invoiceNumber?: string } | null } } | null | undefined
): string => {
  const invoiceNumber = response?.data?.invoice?.invoiceNumber;
  const label = requestNumber ? `Request ${requestNumber}` : 'Request';
  if (invoiceNumber) return `${label} closed — invoice ${invoiceNumber} created`;
  return response?.message || `${label} closed`;
};
