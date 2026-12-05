/**
 * The last-selected device id is remembered in localStorage, which is shared by
 * every account used in this browser. Only trust it if it is one of the
 * signed-in user's own agents; otherwise fall back to their first agent, or to
 * nothing when they have none.
 */
export const resolveSelectedAgentId = (
  savedId: string,
  agents: ReadonlyArray<{ id: string }>
): string => {
  if (savedId && agents.some(a => a.id === savedId)) return savedId;
  return agents.length > 0 ? agents[0].id : '';
};
