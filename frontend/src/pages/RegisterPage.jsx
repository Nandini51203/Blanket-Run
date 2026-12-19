import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Building2, Eye, EyeOff, HeartHandshake, UserPlus, Warehouse } from 'lucide-react';
import { Navbar } from '../components/layout/Navbar.jsx';
import { FormField } from '../components/common/FormField.jsx';
import { OperatingDaysPicker } from '../components/common/OperatingDaysPicker.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { validateAndBuildRegistrationPayload } from '../utils/payloads.js';
import { DAYS_OF_WEEK, ROLE_HOME_ROUTES } from '../utils/constants.js';

const ROLES_CONFIG = [
  {
    id: 'volunteer',
    label: 'Volunteer',
    desc: 'Browse available bundles, claim pickups, and deliver to shelters.',
    icon: HeartHandshake
  },
  {
    id: 'collection_point',
    label: 'Collection Point',
    desc: 'Log incoming donations, manage hub stock, and pack bundles.',
    icon: Warehouse
  },
  {
    id: 'shelter',
    label: 'Shelter Manager',
    desc: 'Submit winter item requirements and verify incoming deliveries.',
    icon: Building2
  }
];

export function RegisterPage() {
  const [searchParams] = useSearchParams();
  const initialRole = ['volunteer', 'collection_point', 'shelter'].includes(searchParams.get('role'))
    ? searchParams.get('role')
    : 'volunteer';

  const { register } = useAuth();
  const { addToast } = useToast();
  const navigate = useNavigate();

  const [form, setForm] = useState({
    role: initialRole,
    name: '',
    email: '',
    password: '',
    confirmPassword: '',
    phone: '',
    city: '',
    vehicleType: '',
    organizationName: '',
    address: '',
    operatingHours: '09:00 - 18:00',
    operatingDays: [...DAYS_OF_WEEK],
    capacity: 60
  });
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const passwordsMismatch = Boolean(form.confirmPassword) && form.password !== form.confirmPassword;

  const update = (key, val) => {
    setForm((prev) => ({ ...prev, [key]: val }));
    if (error) setError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    const { error: validationError, payload } = validateAndBuildRegistrationPayload(form);
    if (validationError) {
      setError(validationError);
      return;
    }

    setSubmitting(true);
    try {
      const res = await register(payload);
      addToast({
        type: 'success',
        title: res.user?.status === 'Pending' ? 'Account created — awaiting Admin approval' : 'Account created',
        message:
          res.user?.status === 'Pending'
            ? form.role === 'volunteer'
              ? 'Your volunteer account is registered and awaiting Admin approval before claiming deliveries.'
              : 'Your manager account and organization registration are awaiting Admin approval before operational access.'
            : 'Welcome to Blanket Run!'
      });
      navigate(ROLE_HOME_ROUTES[res.user.role] || '/');
    } catch (err) {
      setError(err.message || 'Registration failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-cream-50">
      <Navbar />
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
        <div className="card p-6 sm:p-8">
          <h1 className="text-2xl font-bold text-navy-950">Create Your Blanket Run Account</h1>
          <p className="mt-1 text-sm text-navy-600">
            Select your role and complete onboarding details. Administrator accounts cannot be self-registered.
          </p>

          {/* Role Selector */}
          <div className="mt-6 grid gap-3 sm:grid-cols-3">
            {ROLES_CONFIG.map((r) => {
              const Icon = r.icon;
              const active = form.role === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => update('role', r.id)}
                  className={`rounded-xl border p-4 text-left transition ${
                    active
                      ? 'border-navy-900 bg-navy-900 text-white shadow-sm'
                      : 'border-navy-200 bg-white text-navy-800 hover:bg-ice-50'
                  }`}
                >
                  <Icon className={`h-5 w-5 ${active ? 'text-ice-300' : 'text-ember-600'}`} />
                  <p className="mt-2.5 text-sm font-bold">{r.label}</p>
                  <p className={`mt-1 text-xs leading-relaxed ${active ? 'text-navy-200' : 'text-navy-500'}`}>
                    {r.desc}
                  </p>
                </button>
              );
            })}
          </div>

          {error && (
            <div role="alert" className="mt-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Full name" htmlFor="reg-name" required>
                <input
                  id="reg-name"
                  required
                  value={form.name}
                  onChange={(e) => update('name', e.target.value)}
                  placeholder="Jordan Taylor"
                  className="input-field"
                />
              </FormField>

              <FormField label="Email address" htmlFor="reg-email" required>
                <input
                  id="reg-email"
                  type="email"
                  required
                  value={form.email}
                  onChange={(e) => update('email', e.target.value)}
                  placeholder="jordan@example.org"
                  className="input-field"
                />
              </FormField>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Password" htmlFor="reg-password" required hint="Min 8 chars, letter + number/symbol, no outer spaces">
                <div className="relative">
                  <input
                    id="reg-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={form.password}
                    onChange={(e) => update('password', e.target.value)}
                    placeholder="••••••••"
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

              <FormField
                label="Confirm password"
                htmlFor="reg-confirm-password"
                required
                error={passwordsMismatch ? 'Passwords do not match.' : ''}
              >
                <div className="relative">
                  <input
                    id="reg-confirm-password"
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={form.confirmPassword}
                    onChange={(e) => update('confirmPassword', e.target.value)}
                    placeholder="••••••••"
                    className={`input-field pr-10 ${passwordsMismatch ? 'border-red-400 focus:border-red-500' : ''}`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((v) => !v)}
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-navy-400 hover:text-navy-700"
                  >
                    {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </FormField>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Phone" htmlFor="reg-phone" required>
                <input
                  id="reg-phone"
                  required
                  value={form.phone}
                  onChange={(e) => update('phone', e.target.value)}
                  placeholder="+1-555-0199"
                  className="input-field"
                />
              </FormField>

              <FormField label="City" htmlFor="reg-city" required>
                <input
                  id="reg-city"
                  required
                  value={form.city}
                  onChange={(e) => update('city', e.target.value)}
                  placeholder="Chicago"
                  className="input-field"
                />
              </FormField>
            </div>

            {form.role === 'volunteer' && (
              <FormField label="Vehicle / transport mode" htmlFor="reg-vehicle" hint="Helps hubs match bundle sizes">
                <input
                  id="reg-vehicle"
                  value={form.vehicleType}
                  onChange={(e) => update('vehicleType', e.target.value)}
                  placeholder="Hatchback, SUV, Cargo Van, Bike..."
                  className="input-field"
                />
              </FormField>
            )}

            {form.role !== 'volunteer' && (
              <div className="space-y-4 rounded-xl border border-navy-100 bg-cream-50 p-4">
                <h2 className="text-sm font-bold text-navy-900">
                  {form.role === 'collection_point' ? 'Collection Point Onboarding' : 'Shelter Onboarding'}
                </h2>
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField
                    label={form.role === 'collection_point' ? 'Collection point name' : 'Shelter name'}
                    htmlFor="reg-org"
                    required
                  >
                    <input
                      id="reg-org"
                      required
                      value={form.organizationName}
                      onChange={(e) => update('organizationName', e.target.value)}
                      placeholder={form.role === 'collection_point' ? 'Southside Warming Hub' : 'Harbor Light Shelter'}
                      className="input-field"
                    />
                  </FormField>

                  <FormField label="Street address" htmlFor="reg-address" required>
                    <input
                      id="reg-address"
                      required
                      value={form.address}
                      onChange={(e) => update('address', e.target.value)}
                      placeholder="410 S Main St"
                      className="input-field"
                    />
                  </FormField>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label="Operating hours" htmlFor="reg-hours" required>
                    <input
                      id="reg-hours"
                      required
                      value={form.operatingHours}
                      onChange={(e) => update('operatingHours', e.target.value)}
                      placeholder="09:00 - 18:00"
                      className="input-field"
                    />
                  </FormField>

                  {form.role === 'shelter' && (
                    <FormField label="Overnight guest capacity" htmlFor="reg-capacity" required>
                      <input
                        id="reg-capacity"
                        type="number"
                        min={1}
                        required
                        value={form.capacity}
                        onChange={(e) => update('capacity', e.target.value)}
                        className="input-field"
                      />
                    </FormField>
                  )}
                </div>

                <OperatingDaysPicker
                  idPrefix="reg-days"
                  value={form.operatingDays}
                  onChange={(days) => update('operatingDays', days)}
                  error={form.operatingDays.length === 0 ? 'Select at least one operating day.' : ''}
                />
              </div>
            )}

            <button type="submit" disabled={submitting} className="btn-accent w-full py-3">
              <UserPlus className="h-4 w-4" />
              {submitting ? 'Creating Account...' : 'Complete Registration'}
            </button>
          </form>

          <p className="mt-5 text-center text-sm text-navy-600">
            Already registered?{' '}
            <Link to="/login" className="font-semibold text-navy-900 hover:underline">
              Sign in here
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
