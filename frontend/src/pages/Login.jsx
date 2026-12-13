import React, { useState } from 'react';
import ThemeMenu from '../components/layout/ThemeMenu';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  BrainCircuit,
  Lock,
  Mail,
  Loader2,
  ArrowRight
} from 'lucide-react';
import PasswordInput from '../components/common/PasswordInput';

export default function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);

  const { login } = useAuth();
  const navigate = useNavigate();

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);

    try {
      const success = await login(email, password);
      if (success) navigate('/');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="app-canvas min-h-screen flex flex-col justify-center items-center p-4 relative overflow-hidden">
      {/* appearance menu, also before signing in */}
      <div className="absolute right-4 top-4 z-20">
        <ThemeMenu compact />
      </div>


      <div className="page-enter w-full max-w-md bg-dark-800 rounded-2xl border border-dark-700 shadow-pop p-8 relative z-10">

        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 bg-brand-500/10 rounded-2xl border border-brand-500/20 mb-5">
            <BrainCircuit size={34} className="text-brand-500" />
          </div>

          <h1 className="page-title">
            AutoResolve<span className="text-brand-500">AI</span>
          </h1>

          <p className="text-xs text-muted mt-2">
            Service Intelligence
          </p>

          <div className="h-px bg-ink/10 my-6" />

          <h2 className="section-title">
            Welcome Back
          </h2>

          <p className="text-muted text-sm mt-2">
            Sign in to your Service Operations Platform
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">

          <div>
            <label className="block text-sm font-medium text-ink-2 mb-2">
              Work Email
            </label>

            <div className="relative">
              <Mail
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted"
                size={18}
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
          </div>

          <div>
            <label className="block text-sm font-medium text-ink-2 mb-2">
              Password
            </label>

            <div className="relative">
              <Lock
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted"
                size={18}
              />

              <PasswordInput
                required
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="rounded-lg border border-rule-2 bg-paper w-full text-ink placeholder-muted-2 py-3 pl-11 pr-4 focus:ring-2 focus:ring-brand-500/40 focus:border-brand-500 outline-none transition-colors"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-brand-600 hover:bg-brand-500 disabled:opacity-60 disabled:cursor-not-allowed text-brand-ink font-bold py-3 rounded-xl transition-colors duration-200 flex items-center justify-center gap-2 shadow-lg shadow-brand-500/10 mt-6"
          >
            {loading ? (
              <>
                <Loader2 className="animate-spin" size={20} />
                Signing in…
              </>
            ) : (
              <>
                Sign In
                <ArrowRight size={18} />
              </>
            )}
          </button>

        </form>

        <p className="mt-6 text-center text-sm text-muted">
          Don&apos;t have an account?{' '}
          <Link
            to="/register"
            className="font-semibold text-brand-500 hover:text-brand-600"
          >
            Sign up
          </Link>
        </p>

        <div className="mt-8 pt-5 border-t border-dark-700 text-center">
          <p className="text-xs text-muted">
            Intelligent solutions for modern automotive service operations
          </p>
        </div>

      </div>

      <p className="text-xs text-muted-2 mt-6 relative z-10">
        AutoResolveAI · Service Management Platform
      </p>

    </div>
  );
}