import '@testing-library/jest-dom';

// Mock environment variables
process.env.MODE = 'test'; // read by utils/logger (import.meta.env.MODE) to quiet routine logs
process.env.VITE_API_BASE_URL = 'http://localhost:3001/api';
process.env.VITE_AWS_REGION = 'us-east-1';
process.env.VITE_AWS_USER_POOL_ID = 'test-pool-id';
process.env.VITE_AWS_USER_POOL_CLIENT_ID = 'test-client-id';

// jsdom has no fetch; ApiService's constructor calls it. A plain function (not
// jest.fn) so restoreMocks/clearMocks cannot reset it. Tests that set
// global.fetch themselves simply replace it.
if (typeof globalThis.fetch === 'undefined') {
  globalThis.fetch = (() =>
    Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true, csrfToken: 'test-csrf-token' }) })) as unknown as typeof fetch;
}

// Mock window.matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: jest.fn().mockImplementation(query => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })),
});

// Mock ResizeObserver
global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// jsdom has no Element.scrollTo; components call it inside timers that can
// fire after a test file's own mocks tear down, so stub it globally.
Element.prototype.scrollTo = function () {};

// Mock IntersectionObserver
global.IntersectionObserver = class IntersectionObserver {
  root = null;
  rootMargin = '';
  thresholds = [];

  constructor() {}
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() { return []; }
} as unknown as typeof IntersectionObserver;

// Mock scrollTo
global.scrollTo = jest.fn();

// Mock console methods in tests to reduce noise
const originalError = console.error;
const originalWarn = console.warn;

beforeAll(() => {
  console.error = (...args: unknown[]) => {
    // Only suppress specific React warnings we expect in tests
    if (
      typeof args[0] === 'string' &&
      (args[0].includes('Warning: ReactDOM.render is no longer supported') ||
       args[0].includes('Warning: An invalid form control'))
    ) {
      return;
    }
    originalError.call(console, ...args);
  };

  console.warn = (...args: unknown[]) => {
    // Suppress specific warnings
    if (
      typeof args[0] === 'string' &&
      args[0].includes('componentWillReceiveProps has been renamed')
    ) {
      return;
    }
    originalWarn.call(console, ...args);
  };
});

afterAll(() => {
  console.error = originalError;
  console.warn = originalWarn;
});