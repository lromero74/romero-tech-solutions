/**
 * Test-only: routes/pushRoutes.js calls webpush.setVapidDetails at import time and throws without VAPID keys
 * (they normally come from the git-ignored backend/.env, absent on a fresh clone/CI). Import this module BEFORE
 * anything that pulls in routes/client/payments.js so those tests do not depend on a developer's .env.
 */
import webpush from 'web-push';

if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
  const keys = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = keys.publicKey;
  process.env.VAPID_PRIVATE_KEY = keys.privateKey;
}
