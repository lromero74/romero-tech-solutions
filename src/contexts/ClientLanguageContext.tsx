import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api';

// 2nd arg is either interpolation variables or (legacy call sites) the fallback string.
type TFunction = (key: string, variables?: { [key: string]: string } | string, fallback?: string) => string;

// Normalize the (variables | fallback-string, fallback) argument forms.
const normalizeTArgs = (
  variables?: { [key: string]: string } | string,
  fallback?: string
): { vars?: { [key: string]: string }; fb?: string } =>
  typeof variables === 'string' ? { vars: undefined, fb: variables } : { vars: variables, fb: fallback };

interface LanguageContextType {
  language: string;
  setLanguage: (lang: string) => void;
  t: TFunction;
  loading: boolean;
  availableLanguages: Array<{ code: string; name: string; nativeName: string }>;
  clearTranslationCache: () => void;
}

export const ClientLanguageContext = createContext<LanguageContextType | undefined>(undefined);

interface ClientLanguageProviderProps {
  children: React.ReactNode;
}

// In-memory cache for translations
const translationCache: { [languageCode: string]: { [key: string]: string } } = {};

// interpolate substitutes named placeholders in `template`. Two
// placeholder formats are supported because the codebase grew up with
// `{{name}}` (handlebars-style, used in older fallback strings) but
// the DB-backed translations were authored with `{name}` (single
// curlies). Substitute both so neither set leaks the literal token to
// the user. The double-curly pass runs first so a `{{name}}` is
// consumed in one go and we don't end up trying to interpret the
// remaining `{name}` boundary characters.
const interpolate = (template: string, variables: { [key: string]: string }): string => {
  if (!variables || typeof variables !== 'object') return template;
  let out = template;
  for (const k of Object.keys(variables)) {
    const v = variables[k];
    out = out
      .replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), v)
      .replace(new RegExp(`\\{${k}\\}`, 'g'), v);
  }
  return out;
};

// Helper function to flatten nested translation objects to dot notation keys
const flattenTranslations = (obj: any, prefix = ''): { [key: string]: string } => {
  const result: { [key: string]: string } = {};

  for (const key in obj) {
    if (obj.hasOwnProperty(key)) {
      const newKey = prefix ? `${prefix}.${key}` : key;

      if (typeof obj[key] === 'object' && obj[key] !== null && !Array.isArray(obj[key])) {
        Object.assign(result, flattenTranslations(obj[key], newKey));
      } else {
        result[newKey] = obj[key];
      }
    }
  }

  return result;
};


// Load cached translations from localStorage
const loadCachedTranslations = (languageCode: string): { [key: string]: string } => {
  try {
    const cached = localStorage.getItem(`translations_${languageCode}`);
    if (cached) {
      const translations = JSON.parse(cached);
      translationCache[languageCode] = translations;
      return translations;
    }
  } catch (error) {
    console.warn('Failed to load cached translations:', error);
  }
  return {};
};

// Save translations to localStorage
const saveCachedTranslations = (languageCode: string, translations: { [key: string]: string }) => {
  try {
    localStorage.setItem(`translations_${languageCode}`, JSON.stringify(translations));
  } catch (error) {
    console.warn('Failed to save translations to cache:', error);
  }
};

export const ClientLanguageProvider: React.FC<ClientLanguageProviderProps> = ({ children }) => {
  // Initialize language synchronously from localStorage to prevent flash of wrong language
  const getInitialLanguage = () => {
    const clientLanguage = localStorage.getItem('clientLanguage');
    const homePageLanguage = localStorage.getItem('homePageLanguage');
    let selectedLanguage = clientLanguage || homePageLanguage;

    if (!selectedLanguage) {
      const browserLang = navigator.language.split('-')[0];
      const availableLanguages = [
        { code: 'en', name: 'English', nativeName: 'English' },
        { code: 'es', name: 'Spanish', nativeName: 'Español' }
      ];
      selectedLanguage = availableLanguages.find(lang => lang.code === browserLang)?.code || 'en';
    }

    return selectedLanguage;
  };

  const initialLanguage = getInitialLanguage();
  const initialTranslations = loadCachedTranslations(initialLanguage) || {};
  const [language, setLanguageState] = useState<string>(initialLanguage);
  const [loading, setLoading] = useState<boolean>(Object.keys(initialTranslations).length === 0);
  const [translations, setTranslations] = useState<{ [key: string]: string }>(initialTranslations);

  const availableLanguages = [
    { code: 'en', name: 'English', nativeName: 'English' },
    { code: 'es', name: 'Spanish', nativeName: 'Español' }
  ];

  // Load translations from API
  const loadTranslations = useCallback(async (languageCode: string, force: boolean = false) => {
    // Check cache first (unless forced)
    if (!force) {
      if (translationCache[languageCode]) {
        setTranslations(translationCache[languageCode]);
        setLoading(false);
        return;
      }

      // Check localStorage cache
      const localCached = loadCachedTranslations(languageCode);
      if (localCached && Object.keys(localCached).length > 0) {
        translationCache[languageCode] = localCached;
        setTranslations(localCached);
        setLoading(false);
        return;
      }
    } else {
      delete translationCache[languageCode];
      localStorage.removeItem(`translations_${languageCode}`);
    }

    // If we don't have initial translations, show we're loading
    if (Object.keys(translations).length === 0) {
      setLoading(true);
    }

    try {
      // Load translations from database API
      const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api';
      const response = await fetch(`${API_BASE_URL}/translations/client/${languageCode}`, {
        method: 'GET',
        credentials: 'include'
      });

      if (response.ok) {
        const apiResponse = await response.json();
        const translationMap: { [key: string]: string } = {};

        // Convert API response to flat key-value map
        if (apiResponse.success && apiResponse.data && apiResponse.data.translations) {
          apiResponse.data.translations.forEach((item: { key_path: string; value: string; default_value: string }) => {
            translationMap[item.key_path] = item.value || item.default_value;
          });
        }

        // Cache the translations
        translationCache[languageCode] = translationMap;
        saveCachedTranslations(languageCode, translationMap);
        setTranslations(translationMap);
      } else {
        console.error('Failed to load translations:', response.statusText);
        // Fallback to empty translations - component will use fallback text
        setTranslations({});
      }
    } catch (error) {
      console.error('Error loading translations:', error);
      // Fallback to empty translations - component will use fallback text
      setTranslations({});
    } finally {
      setLoading(false);
    }
  }, []);

  // Load translations for the initial language
  useEffect(() => {
    loadTranslations(language);
  }, [loadTranslations, language]);


  // Translation function with variable interpolation
  const t = useCallback<TFunction>((key, variablesArg, fallbackArg) => {
    const { vars: variables, fb: fallback } = normalizeTArgs(variablesArg, fallbackArg);
    let translation = translations[key];

    if (translation) {
      if (variables) {
        translation = interpolate(translation, variables);
      }
      return translation;
    }

    // If no translation found, return fallback or key
    if (fallback) {
      let interpolatedFallback = fallback;
      if (variables) {
        interpolatedFallback = interpolate(interpolatedFallback, variables);
      }
      return interpolatedFallback;
    }

    // Return a readable version of the key as last resort
    return key.split('.').pop()?.replace(/([A-Z])/g, ' $1').trim() || key;
  }, [translations]);

  // Set language with persistence and API call
  const setLanguage = useCallback(async (languageCode: string) => {
    if (languageCode === language) return;

    // Save to localStorage
    localStorage.setItem('clientLanguage', languageCode);

    // Update state
    setLanguageState(languageCode);

    // Load new translations
    await loadTranslations(languageCode);

    // Optionally save user preference to database if authenticated. The
    // HttpOnly session cookie authenticates (bug-sweep H1); the CSRF header
    // is required for this POST.
    try {
      const authUser = localStorage.getItem('authUser');
      if (authUser) {
        const { apiService } = await import('../services/apiService');
        const csrfToken = await apiService.getToken();
        const response = await fetch(`${API_BASE_URL}/client/profile/language-preference`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(csrfToken ? { 'x-csrf-token': csrfToken } : {})
          },
          credentials: 'include',
          body: JSON.stringify({
            language: languageCode,
            context: 'client'
          })
        });

        if (!response.ok) {
          console.warn('Failed to save language preference to database');
        }
      }
    } catch (error) {
      console.warn('Error saving language preference:', error);
    }
  }, [language, loadTranslations]);

  // Clear translation cache function
  const clearTranslationCache = useCallback(() => {
    delete translationCache[language];
    localStorage.removeItem(`translations_${language}`);
    loadTranslations(language, true); // Force reload
  }, [language, loadTranslations]);

  const contextValue: LanguageContextType = {
    language,
    setLanguage,
    t,
    loading,
    availableLanguages,
    clearTranslationCache
  };

  return (
    <ClientLanguageContext.Provider value={contextValue}>
      {children}
    </ClientLanguageContext.Provider>
  );
};

export const useClientLanguage = (): LanguageContextType => {
  const context = useContext(ClientLanguageContext);
  if (context === undefined) {
    throw new Error('useClientLanguage must be used within a ClientLanguageProvider');
  }
  return context;
};

// Optional version that returns fallback behavior when provider is missing
// Use this in components that are shared between client and admin contexts
export const useOptionalClientLanguage = (): LanguageContextType => {
  const context = useContext(ClientLanguageContext);

  // If no provider, return a fallback implementation
  if (context === undefined) {
    return {
      language: 'en',
      setLanguage: () => {},
      t: (key: string, variablesArg?: { [key: string]: string } | string, fallbackArg?: string): string => {
        const { vars: variables, fb: fallback } = normalizeTArgs(variablesArg, fallbackArg);
        if (fallback) {
          return variables ? interpolate(fallback, variables) : fallback;
        }
        return key.split('.').pop()?.replace(/([A-Z])/g, ' $1').trim() || key;
      },
      loading: false,
      availableLanguages: [
        { code: 'en', name: 'English', nativeName: 'English' },
        { code: 'es', name: 'Spanish', nativeName: 'Español' }
      ],
      clearTranslationCache: () => {}
    };
  }

  return context;
};

export default ClientLanguageProvider;