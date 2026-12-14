import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Flag,
  HardDrive,
  Info,
  Mail,
  Scale,
  Server,
  Shield,
} from 'lucide-react';
import {
  fetchStorageCapabilities,
  type StorageProviderCapabilities,
} from '../../services/storageAdapter';

interface PublicPageProps {
  onNavigate: (path: string) => void;
}

export const AboutPage: React.FC<PublicPageProps> = ({ onNavigate }) => {
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-10 sm:px-6">
      <div className="border-b border-gray-200 pb-6">
        <p className="text-xs font-semibold tracking-wider text-gray-500 uppercase">About HuggingMind</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-gray-900">
          An open, unified workspace for AI models, datasets, Spaces, and local inference
        </h1>
        <p className="mt-3 text-base leading-relaxed text-gray-600">
          HuggingMind combines native repository hosting with federated discovery across external AI
          ecosystems and client-first model execution.
        </p>
      </div>

      <div className="mt-8 space-y-8 text-sm leading-relaxed text-gray-700">
        <section className="space-y-2">
          <h2 className="text-lg font-bold text-gray-900">Core Architecture</h2>
          <p>
            HuggingMind is built around three independent execution runtimes—Browser AI (WebGPU &amp;
            WASM via Transformers.js), Local Ollama connectivity, and an OpenAI-compatible Server
            Inference Gateway (<code className="font-mono text-gray-900">/api/v1</code>). External
            hubs remain optional integrations rather than mandatory platform dependencies.
          </p>
        </section>

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <Server className="h-5 w-5 text-indigo-700" />
            <h3 className="mt-2.5 text-sm font-bold text-gray-900">Native Repositories</h3>
            <p className="mt-1 text-xs text-gray-600">
              Create versioned Models, Datasets, and Spaces with Markdown cards, SHA-256 verified
              downloads, likes, bookmarks, collections, and nested community discussions.
            </p>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <Shield className="h-5 w-5 text-emerald-700" />
            <h3 className="mt-2.5 text-sm font-bold text-gray-900">Security &amp; Privacy First</h3>
            <p className="mt-1 text-xs text-gray-600">
              API tokens use 256-bit entropy with server-side HMAC-SHA-256 verification and strict
              Row-Level Security across Supabase PostgreSQL tables.
            </p>
          </div>
        </section>

        <div className="flex flex-wrap gap-3 pt-2">
          <button
            type="button"
            onClick={() => onNavigate('/docs')}
            className="min-h-[40px] rounded-lg bg-gray-900 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-800"
          >
            Read Developer Documentation
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/limits')}
            className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-xs font-semibold text-gray-800 hover:bg-gray-50"
          >
            Platform Limits &amp; Storage
          </button>
        </div>
      </div>
    </main>
  );
};

export const PricingPage: React.FC<PublicPageProps> = ({ onNavigate }) => {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-10 sm:px-6">
      <div className="border-b border-gray-200 pb-6">
        <p className="text-xs font-semibold tracking-wider text-gray-500 uppercase">
          Pricing &amp; Deployment Tiers
        </p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-gray-900">
          Transparent tiers with zero hidden fees
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-gray-600">
          HuggingMind is currently in pre-launch open access. Core hosting, local execution, and
          community collaboration are free; external cloud inference providers or object storage
          depend only on your configured credentials.
        </p>
      </div>

      <div className="mt-8 grid grid-cols-1 gap-5 md:grid-cols-3">
        <div className="flex flex-col justify-between rounded-2xl border border-gray-200 bg-white p-6">
          <div>
            <p className="text-xs font-semibold tracking-wider text-gray-500 uppercase">Community</p>
            <h2 className="mt-1 text-2xl font-bold text-gray-900">$0</h2>
            <p className="mt-2 text-xs text-gray-600">
              Public &amp; private repositories, collections, Browser AI (WebGPU/WASM), and Local
              Ollama connectivity.
            </p>
            <ul className="mt-4 space-y-2 text-xs text-gray-700">
              <li>• Unlimited public model/dataset/Space cards</li>
              <li>• Up to 50 MiB per file on default Supabase storage</li>
              <li>• Local WebGPU/WASM &amp; Ollama execution at zero cost</li>
              <li>• Scoped API keys for configured gateway routes</li>
            </ul>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/signup')}
            className="mt-6 min-h-[40px] w-full rounded-lg bg-gray-900 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-800"
          >
            Get Started Free
          </button>
        </div>

        <div className="flex flex-col justify-between rounded-2xl border border-gray-900 bg-white p-6">
          <div>
            <p className="text-xs font-semibold tracking-wider text-indigo-700 uppercase">
              Bring Your Own Storage &amp; Inference
            </p>
            <h2 className="mt-1 text-2xl font-bold text-gray-900">Pass-through</h2>
            <p className="mt-2 text-xs text-gray-600">
              Connect your own Cloudflare R2 bucket and upstream AI provider keys (Groq, OpenRouter,
              Hugging Face) directly in server environment variables.
            </p>
            <ul className="mt-4 space-y-2 text-xs text-gray-700">
              <li>• Presigned multi-gigabyte uploads (configurable R2 limit)</li>
              <li>• Automatic failover &amp; rate-limit protection</li>
              <li>• OpenAI-compatible <code className="font-mono">/api/v1</code> endpoint</li>
              <li>• Direct upstream billing—no platform markup</li>
            </ul>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/docs')}
            className="mt-6 min-h-[40px] w-full rounded-lg border border-gray-300 bg-white px-4 py-2 text-xs font-semibold text-gray-900 hover:bg-gray-50"
          >
            Configure R2 &amp; Providers
          </button>
        </div>

        <div className="flex flex-col justify-between rounded-2xl border border-gray-200 bg-gray-50 p-6">
          <div>
            <p className="text-xs font-semibold tracking-wider text-gray-500 uppercase">
              Self-Hosted / Organization
            </p>
            <h2 className="mt-1 text-2xl font-bold text-gray-900">Pre-Launch</h2>
            <p className="mt-2 text-xs text-gray-600">
              Managed organization billing and custom SLAs are not yet active during the pre-launch
              release. Deploy your own instance with Supabase + Vercel/Node anytime.
            </p>
            <ul className="mt-4 space-y-2 text-xs text-gray-700">
              <li>• Full PostgreSQL RLS isolation</li>
              <li>• Role-based community moderation console</li>
              <li>• Configurable CORS &amp; origin headers</li>
            </ul>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/contact')}
            className="mt-6 min-h-[40px] w-full rounded-lg border border-gray-300 bg-white px-4 py-2 text-xs font-semibold text-gray-800 hover:bg-gray-100"
          >
            Contact Operator
          </button>
        </div>
      </div>
    </main>
  );
};

export const PlatformLimitsPage: React.FC<PublicPageProps> = ({ onNavigate }) => {
  const [storageCaps, setStorageCaps] = useState<StorageProviderCapabilities | null>(null);

  useEffect(() => {
    void fetchStorageCapabilities().then((data) => {
      setStorageCaps(data);
    });
  }, []);

  const r2Configured = Boolean(storageCaps?.externalStorageConfigured);
  const maxMb = storageCaps
    ? Math.round(storageCaps.maxFileSizeBytes / (1024 * 1024))
    : 50;

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-10 sm:px-6">
      <div className="border-b border-gray-200 pb-6">
        <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-gray-500 uppercase">
          <HardDrive className="h-4 w-4" />
          <span>Limits &amp; Storage</span>
        </div>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-gray-900">
          Platform Storage, Inference &amp; Rate Limits
        </h1>
        <p className="mt-2 text-sm text-gray-600">
          Accurate technical boundaries reflecting the currently active server configuration.
        </p>
      </div>

      <div className="mt-8 space-y-6">
        <section className="rounded-2xl border border-gray-200 bg-white p-6">
          <h2 className="text-base font-bold text-gray-900">Repository File Storage</h2>
          <dl className="mt-4 space-y-3 text-sm tabular-nums">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-2.5">
              <dt className="text-gray-600">Active Storage Backend</dt>
              <dd className="font-mono font-semibold text-gray-900">
                {r2Configured ? 'Cloudflare R2 + Supabase' : 'Supabase Storage (Free Tier)'}
              </dd>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-2.5">
              <dt className="text-gray-600">Active Max File Size Limit</dt>
              <dd className="font-mono font-semibold text-gray-900">{maxMb} MiB per file</dd>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <dt className="text-gray-600">SHA-256 Integrity Check</dt>
              <dd className="font-mono text-gray-900">Computed client-side &amp; verified in Download Manager</dd>
            </div>
          </dl>
          {!r2Configured && (
            <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              External Cloudflare R2 / S3 storage is not currently connected on this deployment, so
              uploads are capped at <strong>50 MiB per file</strong> (Supabase Free Tier boundary).
              Set <code className="font-mono">R2_ACCOUNT_ID</code>,{' '}
              <code className="font-mono">R2_ACCESS_KEY_ID</code>,{' '}
              <code className="font-mono">R2_SECRET_ACCESS_KEY</code>, and{' '}
              <code className="font-mono">R2_BUCKET_NAME</code> on the server to unlock multi-GB presigned uploads.
            </p>
          )}
        </section>

        <section className="rounded-2xl border border-gray-200 bg-white p-6">
          <h2 className="text-base font-bold text-gray-900">API &amp; Runtime Boundaries</h2>
          <dl className="mt-4 space-y-3 text-sm tabular-nums">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-2.5">
              <dt className="text-gray-600">Gateway Chat Completions (<code className="font-mono">/api/v1/chat/completions</code>)</dt>
              <dd className="font-mono text-gray-900">30 req / min per key/IP</dd>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-2.5">
              <dt className="text-gray-600">Gateway Models Catalog (<code className="font-mono">/api/v1/models</code>)</dt>
              <dd className="font-mono text-gray-900">60 req / min</dd>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-2.5">
              <dt className="text-gray-600">JSON Request Body Size Limit</dt>
              <dd className="font-mono text-gray-900">256 KB</dd>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <dt className="text-gray-600">Browser AI Runtime (WebGPU / WASM)</dt>
              <dd className="font-mono text-gray-900">Bounded by device GPU VRAM / browser tab memory</dd>
            </div>
          </dl>
        </section>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => onNavigate('/docs')}
            className="min-h-[40px] rounded-lg bg-gray-900 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-800"
          >
            Read Runtime &amp; Storage Docs
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/settings/account')}
            className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-xs font-semibold text-gray-800 hover:bg-gray-50"
          >
            Account &amp; Runtime Preferences
          </button>
        </div>
      </div>
    </main>
  );
};

export const PrivacyPage: React.FC<PublicPageProps> = ({ onNavigate }) => {
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-10 sm:px-6">
      <div className="border-b border-gray-200 pb-6">
        <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-gray-500 uppercase">
          <Shield className="h-4 w-4" />
          <span>Privacy Policy</span>
        </div>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-gray-900">
          HuggingMind Privacy Policy
        </h1>
        <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          Pre-launch Beta Policy Draft: Update operator contact details and complete jurisdictional legal
          review prior to public commercial rollout.
        </p>
      </div>

      <div className="mt-8 space-y-6 text-sm leading-relaxed text-gray-700">
        <section>
          <h2 className="text-base font-bold text-gray-900">1. Account &amp; Profile Data</h2>
          <p className="mt-1.5">
            When you create an account, HuggingMind stores your authentication email in Supabase Auth
            and public profile metadata (username, display name, bio, avatar, and links) in PostgreSQL
            protected by Row-Level Security.
          </p>
        </section>

        <section>
          <h2 className="text-base font-bold text-gray-900">2. Local &amp; Browser Inference</h2>
          <p className="mt-1.5">
            Prompts executed via Browser AI (WebGPU/WASM) or your Local Ollama daemon stay between your
            browser and your device. Server-routed chat requests sent to external AI providers (such as
            Groq, OpenRouter, or Hugging Face) are subject to the upstream provider&apos;s API data
            handling policy.
          </p>
        </section>

        <section>
          <h2 className="text-base font-bold text-gray-900">3. API Keys &amp; Security</h2>
          <p className="mt-1.5">
            Raw <code className="font-mono text-gray-900">hm_live_</code> tokens are shown once upon
            creation and are never persisted in plaintext—only an HMAC-SHA-256 digest and short prefix
            are stored.
          </p>
        </section>

        <section>
          <h2 className="text-base font-bold text-gray-900">4. Account Deletion</h2>
          <p className="mt-1.5">
            You can delete your account from{' '}
            <button
              type="button"
              onClick={() => onNavigate('/settings/account')}
              className="font-semibold text-indigo-700 underline"
            >
              Account Settings
            </button>{' '}
            when server admin deletion is configured.
          </p>
        </section>
      </div>
    </main>
  );
};

export const TermsPage: React.FC<PublicPageProps> = ({ onNavigate }) => {
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-10 sm:px-6">
      <div className="border-b border-gray-200 pb-6">
        <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-gray-500 uppercase">
          <Scale className="h-4 w-4" />
          <span>Terms of Service</span>
        </div>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-gray-900">
          HuggingMind Terms of Service
        </h1>
        <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          Pre-launch Beta Terms Draft: Customize governing law, entity name, and abuse escalation
          contacts before commercial launch.
        </p>
      </div>

      <div className="mt-8 space-y-6 text-sm leading-relaxed text-gray-700">
        <section>
          <h2 className="text-base font-bold text-gray-900">1. Acceptable Use &amp; Safety</h2>
          <p className="mt-1.5">
            Do not upload malware, malicious serialized weight payloads, unauthorized copyrighted works,
            or abusive harassment. Community members can flag unsafe repositories, comments, or
            profiles for moderation review.
          </p>
        </section>

        <section>
          <h2 className="text-base font-bold text-gray-900">2. Repository Licenses</h2>
          <p className="mt-1.5">
            You retain ownership of repositories you publish and are responsible for declaring an
            accurate open-source or custom license in repository metadata.
          </p>
        </section>

        <section>
          <h2 className="text-base font-bold text-gray-900">3. Third-Party Providers</h2>
          <p className="mt-1.5">
            Optional external catalogs and inference backends operate under their respective terms and
            rate limits. HuggingMind makes no uptime SLA guarantees during pre-launch beta.
          </p>
        </section>

        <div className="pt-2">
          <button
            type="button"
            onClick={() => onNavigate('/contact')}
            className="min-h-[38px] rounded-lg border border-gray-300 bg-white px-4 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50"
          >
            Report Abuse or Legal Inquiry
          </button>
        </div>
      </div>
    </main>
  );
};

export const ContactPage: React.FC<PublicPageProps> = ({ onNavigate }) => {
  const [copiedEmail, setCopiedEmail] = useState(false);
  const supportAddress = 'support@huggingmind.app';

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(supportAddress);
      setCopiedEmail(true);
      window.setTimeout(() => setCopiedEmail(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-10 sm:px-6">
      <div className="border-b border-gray-200 pb-6">
        <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-gray-500 uppercase">
          <Mail className="h-4 w-4" />
          <span>Contact &amp; Trust</span>
        </div>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-gray-900">
          Contact HuggingMind &amp; Report Safety Issues
        </h1>
        <p className="mt-2 text-sm text-gray-600">
          Choose the appropriate channel below depending on whether you need technical help or want
          to flag unsafe content.
        </p>
      </div>

      <div className="mt-8 grid grid-cols-1 gap-5 md:grid-cols-2">
        <section className="rounded-2xl border border-gray-200 bg-white p-6">
          <Flag className="h-5 w-5 text-red-600" />
          <h2 className="mt-3 text-base font-bold text-gray-900">In-App Content Reporting</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-gray-600">
            For the fastest review of spam, malware weights, copyright issues, or abusive comments, use
            the <strong>Report</strong> button directly on any Repository, Comment, or User Profile.
            Moderators review queued items with server-side audit logging.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onNavigate('/models')}
              className="min-h-[36px] rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50"
            >
              Browse Repositories
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/moderation')}
              className="min-h-[36px] rounded-lg border border-gray-200 bg-gray-50 px-3.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-100"
            >
              Moderator Console
            </button>
          </div>
        </section>

        <section className="rounded-2xl border border-gray-200 bg-white p-6">
          <Info className="h-5 w-5 text-indigo-700" />
          <h2 className="mt-3 text-base font-bold text-gray-900">Platform Operator Support</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-gray-600">
            For deployment questions, security disclosures, or account assistance, contact the
            platform administrator configured for this instance:
          </p>
          <div className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
            <code className="font-mono text-xs text-gray-900">{supportAddress}</code>
            <button
              type="button"
              onClick={() => void copyAddress()}
              className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-100"
            >
              {copiedEmail ? (
                <>
                  <Check className="h-3 w-3 text-emerald-700" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
          <p className="mt-3 text-[11px] text-gray-500">
            Note: Replace this default address with your live operator email when self-hosting.
          </p>
        </section>
      </div>
    </main>
  );
};
