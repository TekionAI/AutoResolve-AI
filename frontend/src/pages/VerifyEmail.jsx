import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import api from '../services/api';
import {
  BrainCircuit,
  Loader2,
  CheckCircle2,
  XCircle,
  Mail,
  ArrowRight
} from 'lucide-react';

export default function VerifyEmail() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');

  const [status, setStatus] = useState(token ? 'verifying' : 'error');
  const [message, setMessage] = useState(
    token ? '' : 'This verification link is incomplete.'
  );
  const [email, setEmail] = useState('');
  const [resending, setResending] = useState(false);
  const [resendMessage, setResendMessage] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(5);
  const navigate = useNavigate();

  // React StrictMode runs effects twice in development; the second call
  // would fail because the token is already used. Run it once only.
  const hasRun = useRef(false);

  useEffect(() => {
    if (!token || hasRun.current) return;
    hasRun.current = true;

    api.post('/auth/verify-email', { token })
      .then(res => {
        setStatus('success');
        setMessage(res?.data?.message || 'Email verified.');
      })
      .catch(error => {
        setStatus('error');
        setMessage(
          error.response?.data?.message ||
          'This link is invalid or has expired.'
        );
      });
  }, [token]);

  // After a successful verification, go to Sign In automatically
  useEffect(() => {
    if (status !== 'success') return;

    if (secondsLeft <= 0) {
      navigate('/login', { replace: true });
      return;
    }

    const timer = setTimeout(() => setSecondsLeft(s => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [status, secondsLeft, navigate]);

  const handleResend = async (event) => {
    event.preventDefault();
    if (!email.trim()) return;

    try {
      setResending(true);
      const res = await api.post('/auth/resend-verification', {
        email: email.trim().toLowerCase()
      });
      setResendMessage(res?.data?.message || 'If that email is registered, a new link is on its way.');
    } catch (error) {
      setResendMessage(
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

        <div className="pt-7 text-center">
          {status === 'verifying' && (
            <>
              <Loader2 size={36} className="mx-auto animate-spin text-[#00C3B4]" />
              <p className="mt-4 text-slate-300">Verifying your email...</p>
            </>
          )}

          {status === 'success' && (
            <>
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#00C3B4]/15">
                <CheckCircle2 size={30} className="text-[#00C3B4]" />
              </div>
              <h2 className="mt-5 text-xl font-semibold text-white">
                Email verified
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-400">
                {message}
              </p>
              <p className="mt-4 text-xs text-slate-500">
                Taking you to Sign In in {secondsLeft} second{secondsLeft === 1 ? '' : 's'}...
              </p>
            </>
          )}

          {status === 'error' && (
            <>
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-red-500/15">
                <XCircle size={30} className="text-red-400" />
              </div>
              <h2 className="mt-5 text-xl font-semibold text-white">
                Link not valid
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-400">
                {message}
              </p>

              <form onSubmit={handleResend} className="mt-6 space-y-3 text-left">
                <label className="block text-sm font-medium text-slate-300">
                  Send me a new link
                </label>
                <div className="relative">
                  <Mail
                    size={18}
                    className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500"
                  />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="Enter your work email"
                    className="w-full bg-[#111827] border border-white/10 text-white placeholder-slate-600 rounded-xl py-3 pl-11 pr-4 focus:ring-2 focus:ring-[#00C3B4]/40 focus:border-[#00C3B4] outline-none transition-all"
                  />
                </div>
                <button
                  type="submit"
                  disabled={resending}
                  className="w-full rounded-xl border border-[#00C3B4]/40 py-2.5 text-sm font-semibold text-[#00C3B4] hover:bg-[#00C3B4]/10 disabled:opacity-50"
                >
                  {resending ? 'Sending...' : 'Resend link'}
                </button>
                {resendMessage && (
                  <p className="text-center text-xs text-slate-400">{resendMessage}</p>
                )}
              </form>
            </>
          )}

          {status !== 'verifying' && (
            <Link
              to="/login"
              className="mt-8 flex w-full items-center justify-center gap-2 rounded-xl bg-[#00A99D] hover:bg-[#00C3B4] py-3 font-bold text-[#071A19] shadow-lg shadow-[#00C3B4]/10 transition-all duration-200"
            >
              Go to Sign In
              <ArrowRight size={18} />
            </Link>
          )}
        </div>
      </div>

      <p className="text-xs text-slate-600 mt-6 relative z-10">
        AutoResolveAI · Service Management Platform
      </p>
    </div>
  );
}