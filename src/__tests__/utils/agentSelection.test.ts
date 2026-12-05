import { describe, expect, it } from '@jest/globals';
import { resolveSelectedAgentId } from '../../utils/agentSelection';

describe('resolveSelectedAgentId', () => {
  const agents = [{ id: 'a1' }, { id: 'a2' }];

  it('keeps a saved id that belongs to the user', () => {
    expect(resolveSelectedAgentId('a2', agents)).toBe('a2');
  });

  it('drops a stale saved id the user does not own and falls back to their first agent', () => {
    expect(resolveSelectedAgentId('someone-elses-agent', agents)).toBe('a1');
  });

  it('selects nothing when the user has no agents, even with a stale saved id', () => {
    expect(resolveSelectedAgentId('someone-elses-agent', [])).toBe('');
  });

  it('picks the first agent when nothing was saved', () => {
    expect(resolveSelectedAgentId('', agents)).toBe('a1');
  });
});
