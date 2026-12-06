/**
 * Guard for endpoints that must only act on a client (users table) session.
 * Relies on req.user.userType set by authMiddleware; fails closed when absent.
 */
export const requireClientSession = (req, res, next) => {
  if (req.user?.userType !== 'client') {
    return res.status(403).json({
      success: false,
      message: 'This endpoint is for client sessions only.',
      code: 'CLIENT_SESSION_REQUIRED'
    });
  }
  return next();
};

export default requireClientSession;
