/**
 * Form State Persistence Utility
 * Preserves form data when app loses focus (for MFA checks, etc.)
 */

const STORAGE_PREFIX = 'rts_form_';
const STORAGE_DURATION = 5 * 60 * 1000; // 5 minutes

/**
 * SECURITY: credentials must never be written to web storage (readable by any
 * script on the origin, persists on shared devices). Any key that looks like a
 * password / secret / token is dropped, at any nesting depth, on save AND on
 * restore. Restore also rewrites the stored blob so values stored by older
 * versions are deleted on the user's next visit.
 */
export const SENSITIVE_FIELD_PATTERN = /pass(word)?|pwd|secret|token/i;

export function stripSensitiveFields<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((v) => stripSensitiveFields(v)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_FIELD_PATTERN.test(k)) continue;
      out[k] = stripSensitiveFields(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Rewrite every persisted rts_form_* blob in local/sessionStorage without
 * sensitive fields (one-time cleanup of values stored by earlier versions).
 */
export function purgeSensitiveFormData() {
  for (const storage of [safeStorage('localStorage'), safeStorage('sessionStorage')]) {
    if (!storage) continue;
    try {
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith(STORAGE_PREFIX)) keys.push(k);
      }
      for (const k of keys) {
        const raw = storage.getItem(k);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && 'data' in parsed) {
            parsed.data = stripSensitiveFields(parsed.data);
            storage.setItem(k, JSON.stringify(parsed));
          } else {
            storage.removeItem(k);
          }
        } catch {
          storage.removeItem(k); // unparseable blob: delete rather than keep
        }
      }
    } catch {
      // storage unavailable
    }
  }
}

function safeStorage(name: 'localStorage' | 'sessionStorage'): Storage | null {
  try {
    return typeof window !== 'undefined' ? window[name] : null;
  } catch {
    return null;
  }
}

interface StoredFormData {
  data: Record<string, any>;
  timestamp: number;
  path: string;
}

class FormStatePersistence {
  private storageKey: string;

  constructor(formId: string) {
    this.storageKey = `${STORAGE_PREFIX}${formId}`;
  }

  /**
   * Save form data to localStorage (survives iOS refreshes)
   */
  saveFormData(data: Record<string, any>) {
    try {
      const storedData: StoredFormData = {
        data: stripSensitiveFields(data),
        timestamp: Date.now(),
        path: window.location.pathname
      };

      // Use localStorage for iOS PWA persistence
      localStorage.setItem(this.storageKey, JSON.stringify(storedData));

      // Also save to sessionStorage as backup
      try {
        sessionStorage.setItem(this.storageKey, JSON.stringify(storedData));
      } catch (e) {
        // SessionStorage might fail in some cases
      }

      console.log('💾 Saved form data to persistent storage');
    } catch (error) {
      console.error('Failed to save form data:', error);
    }
  }

  /**
   * Restore form data from localStorage (survives iOS refreshes)
   */
  restoreFormData(): Record<string, any> | null {
    try {
      // Try localStorage first (survives refreshes)
      let stored = localStorage.getItem(this.storageKey);

      // Fallback to sessionStorage if not in localStorage
      if (!stored) {
        stored = sessionStorage.getItem(this.storageKey);
      }

      if (!stored) return null;

      // Delete any credentials stored by older versions before using the blob
      purgeSensitiveFormData();

      const parsed: StoredFormData = JSON.parse(stored);

      // Check if data is expired
      if (Date.now() - parsed.timestamp > STORAGE_DURATION) {
        this.clearFormData();
        return null;
      }

      // Check if we're on the same path
      if (parsed.path !== window.location.pathname) {
        return null;
      }

      return stripSensitiveFields(parsed.data);
    } catch (error) {
      console.error('Failed to restore form data:', error);
      return null;
    }
  }

  /**
   * Clear saved form data from both storage types
   */
  clearFormData() {
    try {
      localStorage.removeItem(this.storageKey);
      sessionStorage.removeItem(this.storageKey);
      console.log('🧹 Cleared form data from storage');
    } catch (error) {
      console.error('Failed to clear form data:', error);
    }
  }

  /**
   * Setup auto-save on page visibility change
   */
  setupAutoSave(getFormData: () => Record<string, any>) {
    // Save when page loses visibility (switching apps, tabs, etc.)
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        const data = getFormData();
        if (data && Object.keys(data).length > 0) {
          this.saveFormData(data);
        }
      }
    });

    // Save before page unload
    window.addEventListener('beforeunload', () => {
      const data = getFormData();
      if (data && Object.keys(data).length > 0) {
        this.saveFormData(data);
      }
    });

    // Also save on blur events (when focus leaves the window)
    window.addEventListener('blur', () => {
      const data = getFormData();
      if (data && Object.keys(data).length > 0) {
        this.saveFormData(data);
      }
    });

    // Save periodically while typing
    let saveTimeout: NodeJS.Timeout;
    const autoSaveOnInput = () => {
      clearTimeout(saveTimeout);
      saveTimeout = setTimeout(() => {
        const data = getFormData();
        if (data && Object.keys(data).length > 0) {
          this.saveFormData(data);
        }
      }, 1000); // Save 1 second after stopping typing
    };

    // Listen for input events on the document
    document.addEventListener('input', autoSaveOnInput);
    document.addEventListener('change', autoSaveOnInput);

    // Return cleanup function
    return () => {
      document.removeEventListener('visibilitychange', () => {});
      window.removeEventListener('beforeunload', () => {});
      window.removeEventListener('blur', () => {});
      document.removeEventListener('input', autoSaveOnInput);
      document.removeEventListener('change', autoSaveOnInput);
      clearTimeout(saveTimeout);
    };
  }
}

/**
 * Hook for React components to use form persistence
 */
export function useFormPersistence(formId: string) {
  const persistence = new FormStatePersistence(formId);

  return {
    saveFormData: (data: Record<string, any>) => persistence.saveFormData(data),
    restoreFormData: () => persistence.restoreFormData(),
    clearFormData: () => persistence.clearFormData(),
    setupAutoSave: (getFormData: () => Record<string, any>) => persistence.setupAutoSave(getFormData)
  };
}

/**
 * Preserve scroll position when switching apps
 */
export function preserveScrollPosition() {
  const SCROLL_KEY = 'rts_scroll_position';

  // Save scroll position when leaving
  const saveScroll = () => {
    const scrollData = {
      x: window.scrollX,
      y: window.scrollY,
      timestamp: Date.now(),
      path: window.location.pathname
    };
    // Use localStorage for iOS persistence
    localStorage.setItem(SCROLL_KEY, JSON.stringify(scrollData));
  };

  // Restore scroll position when returning
  const restoreScroll = () => {
    try {
      const stored = localStorage.getItem(SCROLL_KEY) || sessionStorage.getItem(SCROLL_KEY);
      if (!stored) return;

      const scrollData = JSON.parse(stored);

      // Only restore if same path and within 5 minutes
      if (scrollData.path === window.location.pathname &&
          Date.now() - scrollData.timestamp < STORAGE_DURATION) {
        window.scrollTo(scrollData.x, scrollData.y);
      }
    } catch (error) {
      console.error('Failed to restore scroll position:', error);
    }
  };

  // Set up listeners
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      saveScroll();
    } else {
      setTimeout(restoreScroll, 100); // Small delay to ensure page is ready
    }
  });

  window.addEventListener('beforeunload', saveScroll);
  window.addEventListener('load', restoreScroll);
}

// Auto-initialize scroll preservation
if (typeof window !== 'undefined') {
  purgeSensitiveFormData(); // runs at app start (imported by main.tsx)
  preserveScrollPosition();
}

export default FormStatePersistence;