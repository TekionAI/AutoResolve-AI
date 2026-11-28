import React, { useEffect, useState } from 'react';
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

const initialForm = {
  name: '',
  email: '',
  password: '',
  confirmPassword: '',
  role: 'Service Advisor',
  dealership: ''
};

const inputClass =
  'w-full bg-[#111827] border border-white/10 text-white placeholder-slate-600 rounded-xl py-3 pl-11 pr-4 focus:ring-2 focus:ring-[#00C3B4]/40 focus:border-[#00C3B4] outline-none transition-all';

const selectClass =
  'w-full appearance-none bg-[#111827] border border-white/10 text-white rounded-xl py-3 pl-11 pr-4 focus:ring-2 focus:ring-[#00C3B4]/40 focus:border-[#00C3B4] outline-none transition-all disabled:opacity-60';

function Field({ label, icon: Icon, children }) {
  return (
    <div>
      <label className="block text-sm font-medium text-slate-300 mb-2">
        {label}
      </label>
      <div className="relative">
        <Icon
          size={18}
          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500"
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
    <div className="min-h-screen bg-[#111827] flex flex-col justify-center items-center p-4 py-6 relative overflow-x-hidden">

      <div className="absolute -top-32 -right-32 w-96 h-96 bg-[#00C3B4]/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -left-32 w-96 h-96 bg-[#007468]/10 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-md bg-[#1F2937] rounded-2xl border border-white/10 shadow-2xl p-8 relative z-10">

        {/* BRAND */}
        <div className="flex flex-col items-center border-b border-white/10 pb-5">
          <div className="inline-flex items-center justify-center w-14 h-14 bg-[#00C3B4]/10 rounded-2xl border border-[#00C3B4]/20">
            <BrainCircuit size={30} className="text-[#00C3B4]" />
          </div>
          <h1 className="mt-4 text-2xl font-bold text-white tracking-tight">
            AutoResolve<span className="text-[#00C3B4]">AI</span>
          </h1>
          <p className="text-xs text-slate-500 uppercase tracking-[0.18em] mt-2">
            Service Intelligence
          </p>
        </div>

        {submitted ? (
          /* SUCCESS: CHECK EMAIL, THEN MANAGER APPROVAL */
          <div className="pt-8 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#00C3B4]/15">
              <MailCheck size={28} className="text-[#00C3B4]" />
            </div>
            <h2 className="mt-5 text-xl font-semibold text-white">
              Check your inbox
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-400">
              {emailSent ? (
                <>
                  We sent a verification link to{' '}
                  <span className="font-medium text-white">{submittedEmail}</span>.
                  Click it to confirm your email.
                </>
              ) : (
                <>
                  Your account was created, but the verification email
                  couldn&apos;t be sent. Use the button below to try again.
                </>
              )}
            </p>
            <p className="mt-3 text-sm leading-relaxed text-slate-400">
              After that, your service manager approves your account and
              you can sign in.
            </p>
            <p className="mt-4 text-xs text-slate-500">
              Can&apos;t find it? Check your spam folder, or{' '}
              <button
                type="button"
                onClick={handleResend}
                disabled={resending}
                className="font-semibold text-[#00C3B4] hover:text-[#00A99D] disabled:opacity-50"
              >
                {resending ? 'sending...' : 'resend the link'}
              </button>
              .
            </p>
            <Link
              to="/login"
              className="mt-8 flex w-full items-center justify-center gap-2 rounded-xl bg-[#00A99D] hover:bg-[#00C3B4] py-3 font-bold text-[#071A19] shadow-lg shadow-[#00C3B4]/10 transition-all duration-200"
            >
              Back to Sign In
              <ArrowRight size={18} />
            </Link>
          </div>
        ) : (
          /* SIGN-UP FORM */
          <>
            <div className="pt-5 text-center">
              <h2 className="text-xl font-semibold text-white">
                Create your account
              </h2>
              <p className="mt-2 text-sm text-slate-400">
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
                  <input
                    type="password"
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
                  <input
                    type="password"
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
                        ? 'Loading dealerships...'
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
                className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-[#00A99D] hover:bg-[#00C3B4] py-3 font-bold text-[#071A19] shadow-lg shadow-[#00C3B4]/10 transition-all duration-200 disabled:opacity-50"
              >
                {saving ? 'Sending request...' : 'Request Account'}
                {!saving && <ArrowRight size={18} />}
              </button>
            </form>

            <p className="mt-6 pt-5 border-t border-white/10 text-center text-sm text-slate-400">
              Already have an account?{' '}
              <Link to="/login" className="font-semibold text-[#00C3B4] hover:text-[#00A99D]">
                Sign in
              </Link>
            </p>
          </>
        )}
      </div>

      <p className="text-xs text-slate-600 mt-6 relative z-10">
        AutoResolveAI · Service Management Platform
      </p>
    </div>
  );
}