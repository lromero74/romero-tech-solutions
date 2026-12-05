import { authService } from '../../services/authService';

describe('authService.claimSetupInvite', () => {
  afterEach(() => jest.restoreAllMocks());

  it('attaches the server feedback array to the thrown error', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      json: async () => ({
        success: false,
        message: 'Password does not meet complexity requirements',
        feedback: ['Password is too common. Please choose a more unique password', 42],
      }),
    }) as unknown as typeof fetch;

    await expect(authService.claimSetupInvite('tok', 'abcdef12')).rejects.toMatchObject({
      message: 'Password does not meet complexity requirements',
      feedback: ['Password is too common. Please choose a more unique password'],
    });
  });
});
