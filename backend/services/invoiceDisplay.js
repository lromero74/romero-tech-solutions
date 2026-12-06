/**
 * Live (non-snapshot) display data shared by the admin and client invoice detail
 * endpoints. Invoices are immutable snapshots, so anything added after an invoice
 * was created (client name, manual-time flags) is read live and only attached to
 * the response, never written back.
 */

/** "First Last" from the requesting client's user row; null when both are empty. */
export const formatClientName = (first, last) => {
  const name = [first, last].map(v => (typeof v === 'string' ? v.trim() : '')).filter(Boolean).join(' ');
  return name || null;
};

/**
 * Move the joined client first/last name columns into a single `client_name`
 * field (raw name columns are not exposed). Returns a new object.
 */
export const withClientName = (row) => {
  const { client_first_name, client_last_name, ...rest } = row;
  return { ...rest, client_name: formatClientName(client_first_name, client_last_name) };
};

/**
 * ISO start instants of the manually entered sessions of a request. Only the
 * instants are returned (never the reason / who entered it), so this is safe for
 * client-facing responses.
 */
export async function getManualEntryStarts(queryFn, serviceRequestId) {
  const res = await queryFn(
    `SELECT start_time FROM service_request_time_entries
     WHERE service_request_id = $1 AND is_manual ORDER BY start_time`,
    [serviceRequestId]
  );
  return res.rows.map(r => new Date(r.start_time).toISOString());
}
