import { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  CalendarClock,
  CheckCircle2,
  Eye,
  EyeOff,
  FileEdit,
  Info,
  KeyRound,
  Lock,
  Save,
  UserCircle,
  Warehouse,
  X
} from 'lucide-react';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { FormField } from '../components/common/FormField.jsx';
import { StatusBadge } from '../components/common/StatusBadge.jsx';
import { ScheduleEditor } from '../components/common/ScheduleEditor.jsx';
import { apiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import {
  formatDateTime,
  formatOperatingSchedule,
  normalizeOperatingDays,
  parseTimeRangeTo12h,
  parseTimeToMinutes,
  ROLE_LABELS
} from '../utils/constants.js';

export function ProfilePage() {
  const { user, setUser, refreshUser, updateSession } = useAuth();
  const { addToast } = useToast();

  const isVolunteer = user?.role === 'volunteer';
  const isCpManager = user?.role === 'collection_point';
  const isShelterManager = user?.role === 'shelter';
  const isOrgManager = isCpManager || isShelterManager;
  const isOrgApproved = isOrgManager && user?.status === 'Active' && user?.organizationApprovalStatus === 'Approved';

  // 1. Personal Information
  const [personalForm, setPersonalForm] = useState({ name: '', phone: '', city: '' });
  const [personalError, setPersonalError] = useState('');
  const [personalSuccess, setPersonalSuccess] = useState('');
  const [savingPersonal, setSavingPersonal] = useState(false);

  // 2. Volunteer Availability
  const [availForm, setAvailForm] = useState({
    vehicleType: '',
    availabilityNote: '',
    days: [],
    startTime: '9:00 AM',
    endTime: '5:00 PM',
    perDayEnabled: false,
    perDaySchedule: {}
  });
  const [availError, setAvailError] = useState('');
  const [availSuccess, setAvailSuccess] = useState('');
  const [savingAvail, setSavingAvail] = useState(false);

  // 3. Collection Point / Shelter Operating Schedule & Settings
  const [orgForm, setOrgForm] = useState({
    contactPhone: '',
    days: [],
    startTime: '9:00 AM',
    endTime: '6:00 PM',
    perDayEnabled: false,
    perDaySchedule: {},
    capacity: 50,
    currentOccupancy: 0
  });
  const [orgError, setOrgError] = useState('');
  const [orgSuccess, setOrgSuccess] = useState('');
  const [savingOrg, setSavingOrg] = useState(false);

  // 4. Organization Detail-Change Requests (Name / Address / City)
  const [changeForm, setChangeForm] = useState({
    requestedName: '',
    requestedAddress: '',
    requestedCity: '',
    reason: ''
  });
  const [changeRequests, setChangeRequests] = useState([]);
  const [changeError, setChangeError] = useState('');
  const [changeSuccess, setChangeSuccess] = useState('');
  const [submittingChange, setSubmittingChange] = useState(false);

  // 5. Password Rotation
  const [pwForm, setPwForm] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: ''
  });
  const [showPw, setShowPw] = useState({ current: false, next: false, confirm: false });
  const [pwError, setPwError] = useState('');
  const [pwSuccess, setPwSuccess] = useState('');
  const [rotatingPw, setRotatingPw] = useState(false);
  const [dismissedTip, setDismissedTip] = useState(false);

  const loadChangeRequests = useCallback(async () => {
    if (!isOrgApproved) {
      setChangeRequests([]);
      return;
    }
    try {
      const res = await apiService.listOrgChangeRequests({ pageSize: 20 });
      setChangeRequests(res.items || []);
    } catch {
      setChangeRequests([]);
    }
  }, [isOrgApproved]);

  useEffect(() => {
    if (!user) return;
    setPersonalForm({
      name: user.name || '',
      phone: user.phone || '',
      city: user.city || ''
    });

    if (user.role === 'volunteer') {
      const parsedAvail = parseTimeRangeTo12h(user.availabilityHours, '9:00 AM', '5:00 PM');
      const customSched = user.availabilitySchedule && typeof user.availabilitySchedule === 'object'
        ? user.availabilitySchedule
        : {};
      setAvailForm({
        vehicleType: user.vehicleType || '',
        availabilityNote: user.availabilityNote || '',
        days: Array.isArray(user.availabilityDays) ? (normalizeOperatingDays(user.availabilityDays) || []) : [],
        startTime: user.availabilityStartTime || parsedAvail.startTime,
        endTime: user.availabilityEndTime || parsedAvail.endTime,
        perDayEnabled: Object.keys(customSched).length > 0,
        perDaySchedule: customSched
      });
    }

    if (['collection_point', 'shelter'].includes(user.role)) {
      const parsedOrg = parseTimeRangeTo12h(user.organizationOperatingHours, '9:00 AM', '6:00 PM');
      const customOrgSched = user.organizationOperatingSchedule && typeof user.organizationOperatingSchedule === 'object'
        ? user.organizationOperatingSchedule
        : {};
      setOrgForm({
        contactPhone: user.organizationContactPhone || '',
        days: Array.isArray(user.organizationOperatingDays)
          ? (normalizeOperatingDays(user.organizationOperatingDays) || [])
          : [],
        startTime: user.organizationOpeningTime || parsedOrg.startTime,
        endTime: user.organizationClosingTime || parsedOrg.endTime,
        perDayEnabled: Object.keys(customOrgSched).length > 0,
        perDaySchedule: customOrgSched,
        capacity: Number(user.organizationCapacity || 50),
        currentOccupancy: Number(user.organizationCurrentOccupancy || 0)
      });
      setChangeForm((prev) => ({
        ...prev,
        requestedName: user.organizationName || '',
        requestedAddress: user.organizationAddress || '',
        requestedCity: user.organizationCity || ''
      }));
    }
  }, [user]);

  useEffect(() => {
    loadChangeRequests();
  }, [loadChangeRequests]);

  const handleSavePersonal = async (e) => {
    e.preventDefault();
    if (savingPersonal) return;
    setPersonalError('');
    setPersonalSuccess('');

    if (personalForm.name.trim().length < 2) {
      setPersonalError('Full name must be at least 2 characters.');
      return;
    }

    setSavingPersonal(true);
    try {
      const res = await apiService.updateMe({
        name: personalForm.name.trim(),
        phone: personalForm.phone.trim(),
        city: personalForm.city.trim()
      });
      setUser(res.user);
      setPersonalSuccess('Personal details saved securely.');
      addToast({ type: 'success', title: 'Personal info updated', message: 'Your contact details were saved.' });
    } catch (err) {
      setPersonalError(err.message || 'Could not update personal details.');
      addToast({ type: 'error', title: 'Update failed', message: err.message });
    } finally {
      setSavingPersonal(false);
    }
  };

  const buildPerDayPayload = (days, startTime, endTime, perDayEnabled, perDaySchedule) => {
    if (!perDayEnabled) return undefined;
    const out = {};
    for (const day of days) {
      const slot = perDaySchedule?.[day] || { startTime, endTime };
      const s = slot.startTime || startTime;
      const e = slot.endTime || endTime;
      if (parseTimeToMinutes(s) === parseTimeToMinutes(e)) {
        return { error: `Start and end times cannot be identical for ${day}.`, schedule: null };
      }
      out[day] = { startTime: s, endTime: e };
    }
    return { error: null, schedule: out };
  };

  const handleSaveAvailability = async (e) => {
    e.preventDefault();
    if (savingAvail) return;
    setAvailError('');
    setAvailSuccess('');

    const normalizedDays = normalizeOperatingDays(availForm.days) || [];
    if (normalizedDays.length === 0) {
      setAvailError('Select at least one availability day.');
      return;
    }
    if (parseTimeToMinutes(availForm.startTime) === parseTimeToMinutes(availForm.endTime)) {
      setAvailError('Availability start time and end time cannot be identical.');
      return;
    }

    const perDay = buildPerDayPayload(
      normalizedDays,
      availForm.startTime,
      availForm.endTime,
      availForm.perDayEnabled,
      availForm.perDaySchedule
    );
    if (perDay?.error) {
      setAvailError(perDay.error);
      return;
    }

    setSavingAvail(true);
    try {
      const payload = {
        vehicleType: availForm.vehicleType.trim(),
        availabilityNote: availForm.availabilityNote.trim(),
        availabilityDays: normalizedDays,
        availabilityStartTime: availForm.startTime,
        availabilityEndTime: availForm.endTime,
        ...(perDay ? { availabilitySchedule: perDay.schedule } : {})
      };
      const res = await apiService.updateMe(payload);
      setUser(res.user);
      setAvailSuccess('Your availability schedule and transport details were saved.');
      addToast({ type: 'success', title: 'Availability saved', message: 'Updated volunteer availability.' });
    } catch (err) {
      setAvailError(err.message || 'Could not save availability.');
      addToast({ type: 'error', title: 'Save failed', message: err.message });
    } finally {
      setSavingAvail(false);
    }
  };

  const handleSaveOrgSettings = async (e) => {
    e.preventDefault();
    if (savingOrg || !user?.organizationId) return;
    setOrgError('');
    setOrgSuccess('');

    const normalizedDays = normalizeOperatingDays(orgForm.days) || [];
    if (normalizedDays.length === 0) {
      setOrgError('Select at least one operating day.');
      return;
    }
    if (parseTimeToMinutes(orgForm.startTime) === parseTimeToMinutes(orgForm.endTime)) {
      setOrgError('Opening time and closing time cannot be identical.');
      return;
    }
    if (orgForm.contactPhone.trim().length < 5) {
      setOrgError('Organization contact phone must be at least 5 characters.');
      return;
    }

    const perDay = buildPerDayPayload(
      normalizedDays,
      orgForm.startTime,
      orgForm.endTime,
      orgForm.perDayEnabled,
      orgForm.perDaySchedule
    );
    if (perDay?.error) {
      setOrgError(perDay.error);
      return;
    }

    if (isShelterManager) {
      const cap = Number(orgForm.capacity);
      const occ = Number(orgForm.currentOccupancy);
      const alloc = Number(user?.organizationActiveAllocations || 0);
      if (!Number.isInteger(cap) || cap < 1) {
        setOrgError('Bed capacity must be a positive whole number.');
        return;
      }
      if (!Number.isInteger(occ) || occ < 0) {
        setOrgError('Current occupancy must be zero or a positive whole number.');
        return;
      }
      if (cap < occ) {
        setOrgError(`Bed capacity (${cap}) cannot be less than current occupancy (${occ}).`);
        return;
      }
      if (cap < occ + alloc) {
        setOrgError(`Bed capacity (${cap}) cannot be below current occupancy + active allocations (${occ + alloc}).`);
        return;
      }
    }

    setSavingOrg(true);
    try {
      const payload = {
        contactPhone: orgForm.contactPhone.trim(),
        operatingDays: normalizedDays,
        openingTime: orgForm.startTime,
        closingTime: orgForm.endTime,
        ...(perDay ? { operatingSchedule: perDay.schedule } : {}),
        ...(isShelterManager
          ? {
              capacity: Number(orgForm.capacity),
              currentOccupancy: Number(orgForm.currentOccupancy)
            }
          : {})
      };

      if (isCpManager) {
        await apiService.updateCollectionPoint(user.organizationId, payload);
      } else {
        await apiService.updateShelter(user.organizationId, payload);
      }
      await refreshUser();
      setOrgSuccess('Operating schedule and settings saved securely.');
      addToast({ type: 'success', title: 'Schedule updated', message: 'Organization settings saved.' });
    } catch (err) {
      setOrgError(err.message || 'Could not update organization settings.');
      addToast({ type: 'error', title: 'Update failed', message: err.message });
    } finally {
      setSavingOrg(false);
    }
  };

  const handleSubmitOrgChangeRequest = async (e) => {
    e.preventDefault();
    if (submittingChange) return;
    setChangeError('');
    setChangeSuccess('');

    const payload = {
      organizationId: user.organizationId,
      reason: changeForm.reason.trim()
    };
    if (changeForm.requestedName.trim() && changeForm.requestedName.trim() !== user.organizationName) {
      payload.requestedName = changeForm.requestedName.trim();
    }
    if (changeForm.requestedAddress.trim() && changeForm.requestedAddress.trim() !== user.organizationAddress) {
      payload.requestedAddress = changeForm.requestedAddress.trim();
    }
    if (changeForm.requestedCity.trim() && changeForm.requestedCity.trim() !== user.organizationCity) {
      payload.requestedCity = changeForm.requestedCity.trim();
    }

    if (!payload.requestedName && !payload.requestedAddress && !payload.requestedCity) {
      setChangeError('Modify at least one field (name, address, or city) before submitting a change request.');
      return;
    }
    if (payload.reason.length < 4) {
      setChangeError('Please provide a reason (at least 4 characters).');
      return;
    }

    setSubmittingChange(true);
    try {
      await apiService.createOrgChangeRequest(payload);
      setChangeForm((prev) => ({ ...prev, reason: '' }));
      setChangeSuccess('Detail-change request submitted for Administrator review.');
      addToast({ type: 'success', title: 'Change request submitted', message: 'An administrator will review your request.' });
      loadChangeRequests();
    } catch (err) {
      setChangeError(err.message || 'Could not submit detail-change request.');
      addToast({ type: 'error', title: 'Submission failed', message: err.message });
    } finally {
      setSubmittingChange(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    if (rotatingPw) return;

    setPwError('');
    setPwSuccess('');

    if (!pwForm.currentPassword) {
      setPwError('Please enter your current password.');
      return;
    }
    if (pwForm.newPassword.length < 8 || pwForm.newPassword.trim().length !== pwForm.newPassword.length) {
      setPwError('New password must be at least 8 characters and cannot start or end with spaces.');
      return;
    }
    if (!/[A-Za-z]/.test(pwForm.newPassword) || !/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(pwForm.newPassword)) {
      setPwError('New password must include at least one letter and one number or symbol.');
      return;
    }
    if (pwForm.newPassword === pwForm.currentPassword) {
      setPwError('New password must be different from your current password.');
      return;
    }
    if (pwForm.newPassword !== pwForm.confirmPassword) {
      setPwError('New password and confirmation password do not match.');
      return;
    }

    setRotatingPw(true);
    try {
      const res = await apiService.changePassword({
        currentPassword: pwForm.currentPassword,
        newPassword: pwForm.newPassword,
        confirmPassword: pwForm.confirmPassword
      });
      if (res?.token && res?.user) {
        updateSession(res.token, res.user);
      } else {
        await refreshUser();
      }
      setPwForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setShowPw({ current: false, next: false, confirm: false });
      setPwSuccess('Your password has been updated securely. Any other active sessions must sign in again with your new password.');
      addToast({ type: 'success', title: 'Password updated', message: 'Your password was changed cleanly.' });
    } catch (err) {
      const msg = err.message || 'Password update failed.';
      setPwError(msg);
      addToast({ type: 'error', title: 'Password update failed', message: msg });
    } finally {
      setRotatingPw(false);
    }
  };

  const volunteerSchedSummary = formatOperatingSchedule(user?.availabilityDays, user?.availabilityHours);
  const minValidCapacity = Number(orgForm.currentOccupancy || 0) + Number(user?.organizationActiveAllocations || 0);

  return (
    <DashboardLayout
      title="My Profile & Settings"
      subtitle="Manage your personal information, role schedule, and password while keeping verified identity records protected."
    >
      {user?.passwordChangeRecommended && !dismissedTip && (
        <div
          role="status"
          className="flex max-w-3xl items-start justify-between gap-3 rounded-xl border border-ice-300 bg-ice-50 p-4 text-sm text-navy-900"
        >
          <div className="flex items-start gap-3">
            <Info className="mt-0.5 h-5 w-5 shrink-0 text-ice-500" />
            <div>
              <p className="font-semibold">Optional Security Reminder</p>
              <p className="mt-0.5 text-xs text-navy-600">
                Your account was provisioned with an administrator-issued initial password. You already have full access to your dashboard, and you can optionally change your password below whenever convenient.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setDismissedTip(true)}
            aria-label="Dismiss reminder"
            className="rounded-lg p-1 text-navy-400 hover:bg-white hover:text-navy-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* 1. Personal Information (All roles) */}
      <div className="card max-w-3xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-navy-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-navy-900 text-ice-300">
              <UserCircle className="h-7 w-7" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-navy-950">Personal Information</h2>
              <p className="text-xs text-navy-500">
                {ROLE_LABELS[user?.role] || user?.role} • Account ID: {user?.userId}
              </p>
            </div>
          </div>
          <StatusBadge status={user?.status || 'Active'} />
        </div>

        <div className="mt-4 rounded-xl border border-navy-100 bg-cream-50 px-4 py-3 text-xs text-navy-600">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-semibold text-navy-800">Verified Email:</span> {user?.email}
            </div>
            <span className="inline-flex items-center gap-1 font-medium text-navy-500">
              <Lock className="h-3.5 w-3.5" /> Read-only (email changes require verified review)
            </span>
          </div>
        </div>

        {personalError && (
          <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
            {personalError}
          </div>
        )}
        {personalSuccess && (
          <div role="status" className="mt-4 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
            <span>{personalSuccess}</span>
          </div>
        )}

        <form onSubmit={handleSavePersonal} className="mt-5 space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField label="Full Name" htmlFor="prof-name" required>
              <input
                id="prof-name"
                required
                value={personalForm.name}
                onChange={(e) => setPersonalForm({ ...personalForm, name: e.target.value })}
                className="input-field"
              />
            </FormField>

            <FormField label="Phone Number" htmlFor="prof-phone">
              <input
                id="prof-phone"
                value={personalForm.phone}
                onChange={(e) => setPersonalForm({ ...personalForm, phone: e.target.value })}
                className="input-field"
              />
            </FormField>

            <FormField label="City" htmlFor="prof-city">
              <input
                id="prof-city"
                value={personalForm.city}
                onChange={(e) => setPersonalForm({ ...personalForm, city: e.target.value })}
                className="input-field"
              />
            </FormField>
          </div>

          <button type="submit" disabled={savingPersonal} className="btn-primary">
            <Save className="h-4 w-4" />
            {savingPersonal ? 'Saving Personal Info...' : 'Save Personal Information'}
          </button>
        </form>
      </div>

      {/* 2. My Availability (Volunteers Only) */}
      {isVolunteer && (
        <div className="card max-w-3xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-navy-100 pb-3">
            <div className="flex items-center gap-2">
              <CalendarClock className="h-5 w-5 text-ice-500" />
              <h2 className="text-base font-bold text-navy-950">My Availability</h2>
            </div>
            <span className="text-xs text-navy-500">
              {user?.availabilityDays?.length > 0 ? volunteerSchedSummary.summary : 'Availability not set yet'}
            </span>
          </div>

          <div className="mt-3 rounded-lg border border-ice-200 bg-ice-50/60 px-3.5 py-2.5 text-xs text-navy-700">
            Informational schedule only — updating availability helps coordinators understand your hours and does not alter account approval, claims, or deliveries.
          </div>

          {availError && (
            <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
              {availError}
            </div>
          )}
          {availSuccess && (
            <div role="status" className="mt-4 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>{availSuccess}</span>
            </div>
          )}

          <form onSubmit={handleSaveAvailability} className="mt-4 space-y-4">
            <ScheduleEditor
              idPrefix="vol-avail"
              daysLabel="Available Days"
              activeTileLabel="Available"
              closedTileLabel="Unavailable"
              emptySummaryText="Unavailable all 7 days — select at least one availability day."
              startLabel="Available From (AM/PM)"
              endLabel="Available Until (AM/PM)"
              days={availForm.days}
              startTime={availForm.startTime}
              endTime={availForm.endTime}
              perDayEnabled={availForm.perDayEnabled}
              perDaySchedule={availForm.perDaySchedule}
              onDaysChange={(days) => setAvailForm((prev) => ({ ...prev, days }))}
              onStartTimeChange={(startTime) => setAvailForm((prev) => ({ ...prev, startTime }))}
              onEndTimeChange={(endTime) => setAvailForm((prev) => ({ ...prev, endTime }))}
              onPerDayToggle={(perDayEnabled) => setAvailForm((prev) => ({ ...prev, perDayEnabled }))}
              onPerDaySlotChange={(day, field, val) =>
                setAvailForm((prev) => ({
                  ...prev,
                  perDaySchedule: {
                    ...prev.perDaySchedule,
                    [day]: {
                      startTime: prev.perDaySchedule?.[day]?.startTime || prev.startTime,
                      endTime: prev.perDaySchedule?.[day]?.endTime || prev.endTime,
                      [field]: val
                    }
                  }
                }))
              }
            />

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Transport / Vehicle Type" htmlFor="prof-vehicle">
                <input
                  id="prof-vehicle"
                  value={availForm.vehicleType}
                  onChange={(e) => setAvailForm({ ...availForm, vehicleType: e.target.value })}
                  placeholder="Hatchback, SUV, Cargo Van, Bike..."
                  className="input-field"
                />
              </FormField>

              <FormField label="Availability Notes" htmlFor="prof-notes">
                <input
                  id="prof-notes"
                  value={availForm.availabilityNote}
                  onChange={(e) => setAvailForm({ ...availForm, availabilityNote: e.target.value })}
                  placeholder="Preferred zones or pickup instructions"
                  className="input-field"
                />
              </FormField>
            </div>

            <button type="submit" disabled={savingAvail} className="btn-accent">
              <Save className="h-4 w-4" />
              {savingAvail ? 'Saving Availability...' : 'Save My Availability'}
            </button>
          </form>
        </div>
      )}

      {/* 3. Operating Schedule & Settings (Collection Point & Shelter Managers) */}
      {isOrgManager && (
        <div className="card max-w-3xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-navy-100 pb-3">
            <div className="flex items-center gap-2">
              {isCpManager ? <Warehouse className="h-5 w-5 text-ice-500" /> : <Building2 className="h-5 w-5 text-ember-600" />}
              <h2 className="text-base font-bold text-navy-950">Operating Schedule & Organization Settings</h2>
            </div>
            <StatusBadge status={user?.organizationApprovalStatus || 'Pending'} />
          </div>

          {!isOrgApproved ? (
            <div role="alert" className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
              {user?.organizationApprovalStatus === 'Deactivated'
                ? 'This organization is currently deactivated by an administrator. Operational schedule and setting changes are locked until reactivation.'
                : 'Your organization must be approved and active before modifying operating schedules or operational settings.'}
            </div>
          ) : (
            <>
              {orgError && (
                <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
                  {orgError}
                </div>
              )}
              {orgSuccess && (
                <div role="status" className="mt-4 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>{orgSuccess}</span>
                </div>
              )}

              <form onSubmit={handleSaveOrgSettings} className="mt-4 space-y-4">
                <ScheduleEditor
                  idPrefix="org-sched"
                  daysLabel="Operating Days"
                  activeTileLabel="Open"
                  closedTileLabel="Closed"
                  emptySummaryText="Closed all 7 days — select at least one operating day."
                  startLabel="Opening Time (AM/PM)"
                  endLabel="Closing Time (AM/PM)"
                  days={orgForm.days}
                  startTime={orgForm.startTime}
                  endTime={orgForm.endTime}
                  perDayEnabled={orgForm.perDayEnabled}
                  perDaySchedule={orgForm.perDaySchedule}
                  onDaysChange={(days) => setOrgForm((prev) => ({ ...prev, days }))}
                  onStartTimeChange={(startTime) => setOrgForm((prev) => ({ ...prev, startTime }))}
                  onEndTimeChange={(endTime) => setOrgForm((prev) => ({ ...prev, endTime }))}
                  onPerDayToggle={(perDayEnabled) => setOrgForm((prev) => ({ ...prev, perDayEnabled }))}
                  onPerDaySlotChange={(day, field, val) =>
                    setOrgForm((prev) => ({
                      ...prev,
                      perDaySchedule: {
                        ...prev.perDaySchedule,
                        [day]: {
                          startTime: prev.perDaySchedule?.[day]?.startTime || prev.startTime,
                          endTime: prev.perDaySchedule?.[day]?.endTime || prev.endTime,
                          [field]: val
                        }
                      }
                    }))
                  }
                />

                <div className={`grid gap-4 ${isShelterManager ? 'sm:grid-cols-3' : 'sm:grid-cols-1'}`}>
                  <FormField
                    label={isCpManager ? 'Collection Point Contact Phone' : 'Shelter Contact Phone'}
                    htmlFor="org-contact-phone"
                    required
                  >
                    <input
                      id="org-contact-phone"
                      required
                      value={orgForm.contactPhone}
                      onChange={(e) => setOrgForm({ ...orgForm, contactPhone: e.target.value })}
                      className="input-field"
                    />
                  </FormField>

                  {isShelterManager && (
                    <>
                      <FormField
                        label="Bed Capacity"
                        htmlFor="org-capacity"
                        required
                        hint={`Min permitted: ${minValidCapacity} (occupied + active allocations)`}
                      >
                        <input
                          id="org-capacity"
                          type="number"
                          min={Math.max(1, minValidCapacity)}
                          required
                          value={orgForm.capacity}
                          onChange={(e) => setOrgForm({ ...orgForm, capacity: e.target.value })}
                          className="input-field"
                        />
                      </FormField>

                      <FormField
                        label="Current Occupancy"
                        htmlFor="org-occupancy"
                        hint={`Active allocations: ${user?.organizationActiveAllocations || 0}`}
                      >
                        <input
                          id="org-occupancy"
                          type="number"
                          min={0}
                          value={orgForm.currentOccupancy}
                          onChange={(e) => setOrgForm({ ...orgForm, currentOccupancy: e.target.value })}
                          className="input-field"
                        />
                      </FormField>
                    </>
                  )}
                </div>

                <button type="submit" disabled={savingOrg} className="btn-accent">
                  <Save className="h-4 w-4" />
                  {savingOrg ? 'Saving Schedule...' : 'Save Operating Schedule & Settings'}
                </button>
              </form>
            </>
          )}
        </div>
      )}

      {/* 4. Protected Organization Details & Admin Review Requests */}
      {isOrgManager && (
        <div className="card max-w-3xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-navy-100 pb-3">
            <div className="flex items-center gap-2">
              <FileEdit className="h-5 w-5 text-navy-900" />
              <h2 className="text-base font-bold text-navy-950">Organization Identity & Detail-Change Requests</h2>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-navy-500">
              <Lock className="h-3.5 w-3.5" /> Protected fields require Admin review
            </span>
          </div>

          <div className="mt-4 grid gap-3 rounded-xl border border-navy-100 bg-cream-50 p-4 text-xs sm:grid-cols-3">
            <div>
              <p className="text-navy-500">Organization Name</p>
              <p className="font-semibold text-navy-950">{user?.organizationName || '—'}</p>
            </div>
            <div>
              <p className="text-navy-500">Street Address</p>
              <p className="font-semibold text-navy-950">{user?.organizationAddress || '—'}</p>
            </div>
            <div>
              <p className="text-navy-500">City</p>
              <p className="font-semibold text-navy-950">{user?.organizationCity || '—'}</p>
            </div>
          </div>

          {isOrgApproved && (
            <>
              {changeError && (
                <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
                  {changeError}
                </div>
              )}
              {changeSuccess && (
                <div role="status" className="mt-4 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>{changeSuccess}</span>
                </div>
              )}

              <form onSubmit={handleSubmitOrgChangeRequest} className="mt-4 space-y-4">
                <div className="grid gap-4 sm:grid-cols-3">
                  <FormField label="Requested Name" htmlFor="req-org-name">
                    <input
                      id="req-org-name"
                      value={changeForm.requestedName}
                      onChange={(e) => setChangeForm({ ...changeForm, requestedName: e.target.value })}
                      className="input-field"
                    />
                  </FormField>
                  <FormField label="Requested Address" htmlFor="req-org-address">
                    <input
                      id="req-org-address"
                      value={changeForm.requestedAddress}
                      onChange={(e) => setChangeForm({ ...changeForm, requestedAddress: e.target.value })}
                      className="input-field"
                    />
                  </FormField>
                  <FormField label="Requested City" htmlFor="req-org-city">
                    <input
                      id="req-org-city"
                      value={changeForm.requestedCity}
                      onChange={(e) => setChangeForm({ ...changeForm, requestedCity: e.target.value })}
                      className="input-field"
                    />
                  </FormField>
                </div>

                <FormField label="Reason for Detail Change" htmlFor="req-org-reason" required>
                  <input
                    id="req-org-reason"
                    required
                    value={changeForm.reason}
                    onChange={(e) => setChangeForm({ ...changeForm, reason: e.target.value })}
                    placeholder="e.g., Hub relocated to larger ground-floor intake unit"
                    className="input-field"
                  />
                </FormField>

                <button type="submit" disabled={submittingChange} className="btn-secondary">
                  <FileEdit className="h-4 w-4" />
                  {submittingChange ? 'Submitting Request...' : 'Request Organization Detail Change'}
                </button>
              </form>

              {changeRequests.length > 0 && (
                <div className="mt-5 space-y-2 border-t border-navy-100 pt-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-navy-500">Submitted Change Requests</h3>
                  {changeRequests.map((cr) => (
                    <div key={cr.requestId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-navy-100 px-3 py-2 text-xs">
                      <div>
                        <p className="font-semibold text-navy-900">
                          {[
                            cr.requestedName && `Name → ${cr.requestedName}`,
                            cr.requestedAddress && `Address → ${cr.requestedAddress}`,
                            cr.requestedCity && `City → ${cr.requestedCity}`
                          ].filter(Boolean).join(' • ')}
                        </p>
                        <p className="text-navy-500">
                          Submitted {formatDateTime(cr.createdAt)} • Reason: {cr.reason}
                          {cr.reviewNote ? ` • Admin note: ${cr.reviewNote}` : ''}
                        </p>
                      </div>
                      <StatusBadge status={cr.status} />
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* 5. Change Password (All roles) */}
      <div className="card max-w-3xl p-6">
        <div className="flex items-center gap-2 border-b border-navy-100 pb-3">
          <KeyRound className="h-5 w-5 text-ember-600" />
          <h2 className="text-base font-bold text-navy-950">Change Password</h2>
        </div>

        {pwError && (
          <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
            {pwError}
          </div>
        )}
        {pwSuccess && (
          <div role="status" className="mt-4 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
            <span>{pwSuccess}</span>
          </div>
        )}

        <form onSubmit={handleChangePassword} className="mt-4 space-y-4">
          <FormField label="Current Password" htmlFor="pw-current" required>
            <div className="relative">
              <input
                id="pw-current"
                type={showPw.current ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={pwForm.currentPassword}
                onChange={(e) => setPwForm({ ...pwForm, currentPassword: e.target.value })}
                className="input-field pr-10"
              />
              <button
                type="button"
                onClick={() => setShowPw((s) => ({ ...s, current: !s.current }))}
                aria-label={showPw.current ? 'Hide current password' : 'Show current password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-navy-400 hover:text-navy-700"
              >
                {showPw.current ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </FormField>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              label="New Password"
              htmlFor="pw-new"
              required
              hint="Min 8 chars, include a letter and number/symbol"
            >
              <div className="relative">
                <input
                  id="pw-new"
                  type={showPw.next ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={pwForm.newPassword}
                  onChange={(e) => setPwForm({ ...pwForm, newPassword: e.target.value })}
                  className="input-field pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPw((s) => ({ ...s, next: !s.next }))}
                  aria-label={showPw.next ? 'Hide new password' : 'Show new password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-navy-400 hover:text-navy-700"
                >
                  {showPw.next ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </FormField>

            <FormField label="Confirm New Password" htmlFor="pw-confirm" required>
              <div className="relative">
                <input
                  id="pw-confirm"
                  type={showPw.confirm ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={pwForm.confirmPassword}
                  onChange={(e) => setPwForm({ ...pwForm, confirmPassword: e.target.value })}
                  className="input-field pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPw((s) => ({ ...s, confirm: !s.confirm }))}
                  aria-label={showPw.confirm ? 'Hide confirm password' : 'Show confirm password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-navy-400 hover:text-navy-700"
                >
                  {showPw.confirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </FormField>
          </div>

          <button type="submit" disabled={rotatingPw} className="btn-secondary">
            <KeyRound className="h-4 w-4" />
            {rotatingPw ? 'Updating Password...' : 'Update Password'}
          </button>
        </form>
      </div>
    </DashboardLayout>
  );
}
