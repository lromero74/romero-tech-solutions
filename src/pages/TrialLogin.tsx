import React, { useState, useEffect } from 'react';
import { useEnhancedAuth } from '../contexts/EnhancedAuthContext';
import { CheckCircle, AlertCircle, ArrowRight } from 'lucide-react';
import { consumeSingleUseToken } from '../utils/singleUseToken';

interface TrialLoginProps {
  onSuccess: () => void;
}

const TrialLogin: React.FC<TrialLoginProps> = ({ onSuccess }) => {
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading');
  const [message, setMessage] = useState('');
  const { setUserFromTrustedDevice } = useEnhancedAuth();

  useEffect(() => {
    // Pending redirect timers must not fire after unmount (pass-2 sweep, Low).
    const timers: ReturnType<typeof setTimeout>[] = [];
    const later = (fn: () => void, ms: number) => {
      timers.push(setTimeout(fn, ms));
    };

    const performMagicLinkLogin = async () => {
      try {
        // Read once and strip from the URL immediately: the live credential
        // must not linger in the address bar, history, or Referer headers.
        const token = consumeSingleUseToken();

        if (!token) {
          setStatus('error');
          setMessage('Invalid magic link. No token provided.');
          return;
        }

        // Call the trial magic-link login endpoint
        const apiBaseUrl = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api';
        const response = await fetch(`${apiBaseUrl}/auth/trial-magic-login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          credentials: 'include', // Include cookies
          body: JSON.stringify({ token }),
        });

        const result = await response.json();

        if (result.success && result.user) {
          // Store user info in auth context (session cookie set by server)
          await setUserFromTrustedDevice(result.user);

          setStatus('success');
          setMessage('Welcome to your trial dashboard!');

          // Automatically redirect to dashboard after 2 seconds
          later(() => {
            onSuccess();
          }, 2000);
        } else {
          setStatus('error');
          setMessage(result.message || 'Login failed. Please try again.');
        }
      } catch (error: unknown) {
        console.error('Error during trial magic-link login:', error);
        setStatus('error');
        setMessage(error instanceof Error ? error.message : 'An unexpected error occurred');
      }
    };

    performMagicLinkLogin();

    return () => {
      timers.forEach(clearTimeout);
    };
  }, [setUserFromTrustedDevice, onSuccess]);

  const renderLoadingState = () => (
    <div className="text-center">
      <div className="mx-auto h-16 w-16 bg-blue-100 rounded-full flex items-center justify-center mb-6">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
      </div>
      <h2 className="text-2xl font-bold text-white mb-4">Logging You In</h2>
      <p className="text-blue-200">
        Please wait while we set up your trial dashboard...
      </p>
    </div>
  );

  const renderSuccessState = () => (
    <div className="text-center">
      <div className="mx-auto h-16 w-16 bg-green-100 rounded-full flex items-center justify-center mb-6">
        <CheckCircle className="h-8 w-8 text-green-600" />
      </div>
      <h2 className="text-2xl font-bold text-white mb-4">Welcome!</h2>
      <p className="text-blue-200 mb-6">
        {message}
      </p>
      <div className="bg-green-500/20 backdrop-blur-sm border border-green-300/30 rounded-lg p-6">
        <div className="flex items-start space-x-3">
          <CheckCircle className="h-5 w-5 text-green-300 mt-0.5" />
          <div className="text-sm text-green-200">
            <p className="font-medium mb-2">Your Trial Includes:</p>
            <ul className="list-disc list-inside space-y-1 text-left">
              <li>Real-time device monitoring</li>
              <li>Performance metrics tracking</li>
              <li>System health alerts</li>
              <li>30-day full access</li>
            </ul>
          </div>
        </div>
      </div>
      <div className="mt-6 text-center">
        <p className="text-sm text-blue-200 mb-4">
          Redirecting to your dashboard...
        </p>
        <button
          onClick={onSuccess}
          className="inline-flex items-center space-x-2 px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg transition-colors duration-200"
        >
          <span>View Dashboard</span>
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );

  const renderErrorState = () => (
    <div className="text-center">
      <div className="mx-auto h-16 w-16 bg-red-100 rounded-full flex items-center justify-center mb-6">
        <AlertCircle className="h-8 w-8 text-red-600" />
      </div>
      <h2 className="text-2xl font-bold text-white mb-4">Login Failed</h2>
      <p className="text-blue-200 mb-6">
        {message}
      </p>

      <div className="bg-red-500/20 backdrop-blur-sm border border-red-300/30 rounded-lg p-6 mb-6">
        <div className="flex items-start space-x-3">
          <AlertCircle className="h-5 w-5 text-red-300 mt-0.5" />
          <div className="text-sm text-red-200 text-left">
            <p className="font-medium mb-2">Possible reasons:</p>
            <ul className="list-disc list-inside space-y-1">
              <li>The magic link has expired (links expire after 10 minutes)</li>
              <li>The link has already been used</li>
              <li>Invalid or corrupted link</li>
            </ul>
          </div>
        </div>
      </div>

      <div className="space-y-4">
        <p className="text-blue-200 text-sm">
          Please return to your RTS Agent and generate a new login link.
        </p>
        <button
          onClick={() => window.location.href = '/download'}
          className="w-full px-6 py-3 border border-white/30 text-white hover:bg-white/10 rounded-lg transition-colors duration-200"
        >
          Download RTS Agent
        </button>
      </div>

      <div className="mt-6 text-center">
        <p className="text-sm text-blue-200 mb-2">
          Need help?
        </p>
        <div className="space-y-1">
          <p className="text-sm">
            📞 Call us: <a href="tel:+17342557060" className="text-white hover:text-blue-200">(734) 255-7060</a>
          </p>
          <p className="text-sm">
            ✉️ Email: <a href="mailto:info@romerotechsolutions.com" className="text-white hover:text-blue-200">info@romerotechsolutions.com</a>
          </p>
        </div>
      </div>
    </div>
  );

  const renderCurrentState = () => {
    switch (status) {
      case 'loading':
        return renderLoadingState();
      case 'success':
        return renderSuccessState();
      case 'error':
        return renderErrorState();
      default:
        return renderLoadingState();
    }
  };

  return (
    <div className="min-h-screen">
      <section
        className="relative bg-gradient-to-br from-slate-900 via-blue-900 to-slate-800 text-white min-h-screen flex items-center justify-center overflow-hidden cursor-crosshair"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const clickX = e.clientX - rect.left;
          const clickY = e.clientY - rect.top;

          const particleEvent = new CustomEvent('generateParticles', {
            detail: { x: clickX, y: clickY }
          });
          window.dispatchEvent(particleEvent);
        }}
      >
        {/* Background elements */}
        <div className="absolute inset-0 opacity-40">
          <div className="w-full h-full" style={{
            backgroundImage: `url("data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%23ffffff' fill-opacity='0.05'%3E%3Ccircle cx='30' cy='30' r='2'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E")`,
            backgroundSize: '60px 60px'
          }}></div>
        </div>

        <div
          className="absolute inset-0 bg-cover bg-center bg-no-repeat opacity-20"
          style={{
            backgroundImage: 'url("https://images.unsplash.com/photo-1451187580459-43490279c0fa?ixlib=rb-4.0.3&ixid=M3wxMjA3fDB8MHxwaG90by1wYWdlfHx8fGVufDB8fHx8fA%3D%3D&auto=format&fit=crop&w=2344&q=80")'
          }}
        />

        <div className="relative z-10 max-w-2xl w-full mx-auto px-4 sm:px-6 lg:px-8">
          <div className="bg-white/10 backdrop-blur-sm rounded-2xl p-8 shadow-2xl">
            {renderCurrentState()}
          </div>
        </div>
      </section>
    </div>
  );
};

export default TrialLogin;
