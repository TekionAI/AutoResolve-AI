import React, { useEffect, useState } from 'react';
import ThemeMenu from '../components/layout/ThemeMenu';
import { Link } from 'react-router-dom';
import { toast } from 'react-toastify';
import api from '../services/api';
import {
  BrainCircuit,
  User,
  Mail,
  Lock,
  Building2,
  Briefcase,
  ArrowRight,
  MailCheck
} from 'lucide-react';
import PasswordInput from '../components/common/PasswordInput';

const initialForm = {
  name: '',
  email: '',
  password: '',
  confirmPassword: '',
  role: 'Service Advisor',
  dealership: ''
};

const inputClass =
  'rounded-lg border border-rule-2 bg-paper w-full text-ink placeholder-muted-2 py-3 pl-11 pr-4 focus:ring-2 focus:ring-brand-500/40 focus:border-brand-500 outline-none transition-colors';

const selectClass =
  'rounded-lg border border-rule-2 bg-paper w-full appearance-none text-ink py-3 pl-11 pr-4 focus:ring-2 focus:ring-brand-500/40 focus:border-brand-500 outline-none transition-colors disabled:opacity-60';

function Field({ label, icon: Icon, children }) {
  return (
    <div>
      <label className="block text-sm font-medium text-ink-2 mb-2">
        {label}
      </label>
      <div className="relative">
        <Icon
          size={18}
          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted"
        />
        {children}
      </div>
    </div>
  );
}

export default function Register() {
  const [form, setForm] = useState(initialForm);
  const [dealerships, setDealerships] = useState([]);
  const [loadingDealerships, setLoadingDealerships] = useState(true);
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submittedEmail, setSubmittedEmail] = useState('');
  const [emailSent, setEmailSent] = useState(true);
  const [resending, setResending] = useState(false);

  useEffect(() => {
    const loadDealerships = async () => {
      try {
        const res = await api.get('/auth/dealerships');
        setDealerships(res?.data?.data || []);
      } catch (error) {
        toast.error('Unable to load dealerships. Please try again later.');
      } finally {
        setLoadingDealerships(false);
      }
    };

    loadDealerships();
  }, []);

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm(previous => ({ ...previous, [name]: value }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();

    if (
      !form.name.trim() ||
      !form.email.trim() ||
      !form.password ||
      !form.dealership
    ) {
      toast.error('Please complete all fields.');
      return;
    }

    if (form.password.length < 6) {
      toast.error('Password must be at least 6 characters.');
      return;
    }

    if (form.password !== form.confirmPassword) {
      toast.error('Passwords do not match.');
      return;
    }

    try {
      setSaving(true);

      const res = await api.post('/auth/register', {
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        password: form.password,
        role: form.role,
        dealership: form.dealership
      });

      setSubmittedEmail(form.email.trim().toLowerCase());
      setEmailSent(res?.data?.emailSent !== false);
      setSubmitted(true);
    } catch (error) {
      toast.error(
        error.response?.data?.message ||
        'Sign-up failed. Please try again.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleResend = async () => {
    try {
      setResending(true);
      const res = await api.post('/auth/resend-verification', {
        email: submittedEmail
      });
      setEmailSent(true);
      toast.success(res?.data?.message || 'A new link is on its way.');
    } catch (error) {
      toast.error(
        error.response?.data?.message ||
        'Could not send a new link. Please try again.'
      );
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="app-canvas min-h-screen flex flex-col justify-center items-center p-4 py-6 relative overflow-x-hidden">
      {/* appearance menu, also before signing in */}
      <div className="absolute right-4 top-4 z-20">
        <ThemeMenu compact />
      </div>


      <div className="w-full max-w-md bg-dark-800 rounded-2xl border border-dark-700 p-8 relative z-10">

        {/* BRAND */}
        <div className="flex flex-col items-center border-b border-dark-700 pb-5">
          <div className="inline-flex items-center justify-center w-14 h-14 bg-brand-500/10 rounded-2xl border border-brand-500/20">
            <BrainCircuit size={30} className="text-brand-500" />
          </div>
          <h1 className="page-title mt-4">
            AutoResolve<span className="text-brand-500">AI</span>
          </h1>
          <p className="text-xs text-muted mt-2">
            Service Intelligence
          </p>
        </div>

        {submitted ? (
          /* SUCCESS: CHECK EMAIL, THEN MANAGER APPROVAL */
          <div className="pt-8 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-brand-500/15">
              <MailCheck size={28} className="text-brand-500" />
            </div>
            <h2 className="section-title mt-5">
              Check your inbox
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-muted">
              {emailSent ? (
                <>
                  We sent a verification link to{' '}
                  <span className="font-medium text-ink">{submittedEmail}</span>.
                  Click it to confirm your email.
                </>
              ) : (
                <>
                  Your account was created, but the verification email
                  couldn&apos;t be sent. Use the button below to try again.
                </>
              )}
            </p>
            <p className="mt-3 text-sm leading-relaxed text-muted">
              After that, your service manager approves your account and
              you can sign in.
            </p>
            <p className="mt-4 text-xs text-muted">
              Can&apos;t find it? Check your spam folder, or{' '}
              <button
                type="button"
                onClick={handleResend}
                disabled={resending}
                className="font-semibold text-brand-500 hover:text-brand-600 disabled:opacity-50"
              >
                {resending ? 'sending…' : 'resend the link'}
              </button>
              .
            </p>
            <Link
              to="/login"
              className="mt-8 flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 hover:bg-brand-500 py-3 font-bold text-brand-ink shadow-lg shadow-brand-500/10 transition-colors duration-200"
            >
              Back to Sign In
              <ArrowRight size={18} />
            </Link>
          </div>
        ) : (
          /* SIGN-UP FORM */
          <>
            <div className="pt-5 text-center">
              <h2 className="section-title">
                Create your account
              </h2>
              <p className="mt-2 text-sm text-muted">
                A manager will approve it before you can sign in
              </p>
            </div>

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              <Field label="Full Name" icon={User}>
                <input
                  name="name"
                  value={form.name}
                  onChange={handleChange}
                  placeholder="Enter your full name"
                  autoComplete="name"
                  required
                  className={inputClass}
                />
              </Field>

              <Field label="Work Email" icon={Mail}>
                <input
                  type="email"
                  name="email"
                  value={form.email}
                  onChange={handleChange}
                  placeholder="Enter your work email"
                  autoComplete="email"
                  required
                  className={inputClass}
                />
              </Field>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Password" icon={Lock}>
                  <PasswordInput
                    name="password"
                    value={form.password}
                    onChange={handleChange}
                    placeholder="Min. 6 characters"
                    autoComplete="new-password"
                    minLength={6}
                    required
                    className={inputClass}
                  />
                </Field>

                <Field label="Confirm" icon={Lock}>
                  <PasswordInput
                    name="confirmPassword"
                    value={form.confirmPassword}
                    onChange={handleChange}
                    placeholder="Re-enter password"
                    autoComplete="new-password"
                    required
                    className={inputClass}
                  />
                </Field>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Role" icon={Briefcase}>
                  <select
                    name="role"
                    value={form.role}
                    onChange={handleChange}
                    className={selectClass}
                  >
                    <option value="Service Advisor">Service Advisor</option>
                    <option value="Technician">Technician</option>
                  </select>
                </Field>

                <Field label="Dealership" icon={Building2}>
                  <select
                    name="dealership"
                    value={form.dealership}
                    onChange={handleChange}
                    required
                    disabled={loadingDealerships}
                    className={selectClass}
                  >
                    <option value="">
                      {loadingDealerships
                        ? 'Loading dealerships…'
                        : 'Select dealership'}
                    </option>
                    {dealerships.map(dealership => (
                      <option key={dealership._id} value={dealership._id}>
                        {dealership.name}
                        {dealership.dealershipCode
                          ? ` (${dealership.dealershipCode})`
                          : ''}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <button
                type="submit"
                disabled={saving}
                className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 hover:bg-brand-500 py-3 font-bold text-brand-ink shadow-lg shadow-brand-500/10 transition-colors duration-200 disabled:opacity-50"
              >
                {saving ? 'Sending request…' : 'Request Account'}
                {!saving && <ArrowRight size={18} />}
              </button>
            </form>

            <p className="mt-6 pt-5 border-t border-dark-700 text-center text-sm text-muted">
              Already have an account?{' '}
              <Link to="/login" className="font-semibold text-brand-500 hover:text-brand-600">
                Sign in
              </Link>
            </p>
          </>
        )}
      </div>

      <p className="text-xs text-muted-2 mt-6 relative z-10">
        AutoResolveAI · Service Management Platform
      </p>
    </div>
  );
}