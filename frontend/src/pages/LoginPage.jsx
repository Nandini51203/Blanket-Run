import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Eye, EyeOff, LogIn, ShieldAlert, Snowflake } from 'lucide-react';
import { Navbar } from '../components/layout/Navbar.jsx';
import { FormField } from '../components/common/FormField.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useAppMode } from '../context/AppModeContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { ROLE_HOME_ROUTES } from '../utils/constants.js';

const DEMO_ACCOUNTS = [
  { label: 'Volunteer A (Alex)', email: 'volunteer1@blanketrun.demo', role: 'Volunteer' },
  { label: 'Volunteer B (Jordan)', email: 'volunteer2@blanketrun.demo', role: 'Volunteer' },
  { label: 'Northside Hub (Marcus)', email: 'hub@blanketrun.demo', role: 'Collection Point' },
  { label: 'West Loop Hub (Elena)', email: 'westsidehub@blanketrun.demo', role: 'Collection Point' },
  { label: 'Hope Haven Shelter (Priya)', email: 'shelter@blanketrun.demo', role: 'Shelter' },
  { label: 'Lakeview Shelter (Samuel)', email: 'lakeview@blanketrun.demo', role: 'Shelter' },
  { label: 'Admin (Maya)', email: 'admin@blanketrun.demo', role: 'Administrator' }
];

export function LoginPage() {
  const { login, demoLogin } = useAuth();
  const { isDemoMode } = useAppMode();
  const { addToast } = useToast();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const user = await login(email, password);
      addToast({
        type: 'success',
        title: `Welcome back, ${user.name}`,
        message: 'Signed in securely.'
      });
      navigate(ROLE_HOME_ROUTES[user.role] || '/');
    } catch (err) {
      setError(err.message || 'Sign in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDemoShortcut = async (demoEmail) => {
    if (!isDemoMode) return;
    setError('');
    setSubmitting(true);
    try {
      const user = await demoLogin(demoEmail);
      addToast({
        type: 'info',
        title: `Demo session: ${user.name}`,
        message: 'Signed into sample demonstration account.'
      });
      navigate(ROLE_HOME_ROUTES[user.role] || '/');
    } catch (err) {
      setError(err.message || 'Demo sign in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-cream-50">
      <Navbar />
      <div
        className={`mx-auto px-4 py-12 sm:px-6 ${
          isDemoMode ? 'grid max-w-5xl gap-8 lg:grid-cols-12' : 'max-w-lg'
        }`}
      >
        <div className={`card p-6 sm:p-8 ${isDemoMode ? 'lg:col-span-7' : ''}`}>
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-navy-900 text-ice-300">
              <Snowflake className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-navy-950">Sign in to Blanket Run</h1>
              <p className="text-xs text-navy-500">
                {isDemoMode
                  ? 'Demo environment — sample accounts and demonstration records'
                  : 'Access your role workspace and live coordination tools'}
              </p>
            </div>
          </div>

          {error && (
            <div role="alert" className="mt-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <FormField label="Email address" htmlFor="login-email" required>
              <input
                id="login-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@organization.org"
                className="input-field"
              />
            </FormField>

            <FormField label="Password" htmlFor="login-password" required>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="input-field pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-navy-400 hover:text-navy-700"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </FormField>

            <button type="submit" disabled={submitting} className="btn-primary w-full py-2.5">
              <LogIn className="h-4 w-4" />
              {submitting ? 'Signing in...' : 'Sign In'}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-navy-600">
            New to Blanket Run?{' '}
            <Link to="/register" className="font-semibold text-ember-600 hover:underline">
              Create an account
            </Link>
          </p>
        </div>

        {/* Demo Mode Only: Sample Accounts & One-Click Shortcuts */}
        {isDemoMode && (
          <div className="card border-amber-200 bg-amber-50/40 p-6 lg:col-span-5">
            <div className="flex items-center gap-2 text-amber-900">
              <ShieldAlert className="h-5 w-5 text-amber-600" />
              <h2 className="text-base font-bold">DEMO MODE — Sample Accounts</h2>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-navy-600">
              Sample accounts and demonstration data for hackathon evaluation only. Disabled automatically in
              production mode. Click any role below to sign in:
            </p>

            <div className="mt-4 space-y-2">
              {DEMO_ACCOUNTS.map((acc) => (
                <button
                  key={acc.email}
                  type="button"
                  disabled={submitting}
                  onClick={() => handleDemoShortcut(acc.email)}
                  className="flex w-full items-center justify-between rounded-lg border border-navy-200 bg-white px-3.5 py-2.5 text-left transition hover:border-ice-400 hover:bg-ice-50"
                >
                  <div>
                    <p className="text-sm font-semibold text-navy-900">{acc.label}</p>
                    <p className="text-xs text-navy-500">{acc.email}</p>
                  </div>
                  <span className="rounded-full bg-navy-100 px-2.5 py-0.5 text-[11px] font-semibold text-navy-800">
                    {acc.role}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
