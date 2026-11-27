import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaV3Provider, CustomProvider } from 'firebase/app-check';

const env = import.meta.env;
const config = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  appId: env.VITE_FIREBASE_APP_ID,
};

export const cloudConfigured = Boolean(config.apiKey && config.projectId && config.appId);

// shortcut: placeholder config lets ONLY_ON_DEVICE inference run with no Firebase project
// (the SDK requires an apiKey but never calls the cloud in that mode); fill .env to enable cloud.
export const app = initializeApp(
  cloudConfigured ? config : { apiKey: 'on-device-only', projectId: 'on-device-only', appId: 'on-device-only' },
);

export let appCheckStatus = 'off (on-device only)';

if (cloudConfigured) {
  const debugToken = env.VITE_APPCHECK_DEBUG_TOKEN || (env.VITE_APPCHECK_DEBUG === 'true' ? true : undefined);
  if (debugToken) {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken;
    // In debug mode the SDK uses the debug token and never asks this provider, so no remote reCAPTCHA
    // script is loaded (MV3 forbids remote scripts in extension pages).
    initializeAppCheck(app, {
      provider: new CustomProvider({ getToken: () => Promise.reject(new Error('debug mode only')) }),
      isTokenAutoRefreshEnabled: true,
    });
    appCheckStatus = 'debug token';
  } else if (env.VITE_RECAPTCHA_V3_SITE_KEY) {
    initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(env.VITE_RECAPTCHA_V3_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    });
    appCheckStatus = 'reCAPTCHA v3';
  } else {
    appCheckStatus = 'NOT configured — cloud calls will fail if App Check is enforced';
    console.warn('[Sensei] App Check not initialized: set VITE_APPCHECK_DEBUG or VITE_RECAPTCHA_V3_SITE_KEY.');
  }
}
