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
    <div className="min-h-screen bg-dark-900 flex flex-col justify-center items-center p-4 py-6 relative overflow-x-hidden">

      <div className="w-full max-w-md bg-dark-800 rounded-2xl border border-dark-700 p-8 relative z-10">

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

        <div className="pt-7 text-center">
          {status === 'verifying' && (
            <>
              <Loader2 size={36} className="mx-auto animate-spin text-brand-500" />
              <p className="mt-4 text-ink-2">Verifying your email…</p>
            </>
          )}

          {status === 'success' && (
            <>
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-brand-500/15">
                <CheckCircle2 size={30} className="text-brand-500" />
              </div>
              <h2 className="section-title mt-5">
                Email verified
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-muted">
                {message}
              </p>
              <p className="mt-4 text-xs text-muted">
                Taking you to Sign In in {secondsLeft} second{secondsLeft === 1 ? '' : 's'}…
              </p>
            </>
          )}

          {status === 'error' && (
            <>
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-error/15">
                <XCircle size={30} className="text-error" />
              </div>
              <h2 className="section-title mt-5">
                Link not valid
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-muted">
                {message}
              </p>

              <form onSubmit={handleResend} className="mt-6 space-y-3 text-left">
                <label className="block text-sm font-medium text-ink-2">
                  Send me a new link
                </label>
                <div className="relative">
                  <Mail
                    size={18}
                    className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted"
                  />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="Enter your work email"
                    className="rounded-lg border border-rule-2 bg-paper w-full text-ink placeholder-muted-2 py-3 pl-11 pr-4 focus:ring-2 focus:ring-brand-500/40 focus:border-brand-500 outline-none transition-colors"
                  />
                </div>
                <button
                  type="submit"
                  disabled={resending}
                  className="w-full rounded-xl border border-brand-500/40 py-2.5 text-sm font-semibold text-brand-500 hover:bg-brand-500/10 disabled:opacity-50"
                >
                  {resending ? 'Sending…' : 'Resend link'}
                </button>
                {resendMessage && (
                  <p className="text-center text-xs text-muted">{resendMessage}</p>
                )}
              </form>
            </>
          )}

          {status !== 'verifying' && (
            <Link
              to="/login"
              className="mt-8 flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 hover:bg-brand-500 py-3 font-bold text-brand-ink shadow-lg shadow-brand-500/10 transition-colors duration-200"
            >
              Go to Sign In
              <ArrowRight size={18} />
            </Link>
          )}
        </div>
      </div>

      <p className="text-xs text-muted-2 mt-6 relative z-10">
        AutoResolveAI · Service Management Platform
      </p>
    </div>
  );
}