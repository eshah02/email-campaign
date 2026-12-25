import { BrandLogo } from '../brand';
import { LEGAL_FACTS } from '../../lib/legal';
import { MkIcon } from './icons';
import { SiteHeader } from './site-header';
import { COMPARISON, FAQS, FEATURES, LOGIN_HREF, PLANS, SIGNUP_HREF, SITE_THEME_KEY, SOLUTIONS, STEPS, type Plan } from './site-content';

// Runs before first paint: the saved site theme, else the operating system's preference. Public site only.
const THEME_SCRIPT = `(function(){try{var r=document.currentScript&&document.currentScript.parentElement;if(!r)return;var s=null;try{s=localStorage.getItem(${JSON.stringify(SITE_THEME_KEY)})}catch(e){}var t=s==='light'||s==='dark'?s:(window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark');r.setAttribute('data-mk-theme',t)}catch(e){}})();`;

function Soon({ label = 'Coming soon' }: { label?: string }) {
  return <span className="mk-badge mk-badge-soon">{label}</span>;
}

/** Product preview. Every figure is illustrative sample data; nothing here is loaded from the platform. */
function DashboardMockup() {
  const bars = [42, 58, 51, 66, 72, 61, 80, 74, 88, 79, 92, 86];
  return <figure className="mk-mockup" aria-label="Illustration of the EmailGenZ dashboard with sample data">
    <div className="mk-mockup-chrome" aria-hidden="true"><span /><span /><span /><em>app.emailgenz · Overview</em></div>
    <div className="mk-mockup-body" aria-hidden="true">
      <aside className="mk-mockup-side">
        <i className="is-active" /><i /><i /><i /><i /><i />
      </aside>
      <div className="mk-mockup-main">
        <div className="mk-mockup-kpis">
          <div className="mk-kpi"><small>Emails sent</small><strong>48,215</strong><span className="up">+12.4%</span></div>
          <div className="mk-kpi"><small>Delivered</small><strong>98.6%</strong><span className="up">+0.8%</span></div>
          <div className="mk-kpi"><small>Opens</small><strong>41.2%</strong><span className="up">+3.1%</span></div>
          <div className="mk-kpi"><small>Clicks</small><strong>6.8%</strong><span className="up">+1.2%</span></div>
        </div>
        <div className="mk-mockup-grid">
          <div className="mk-panel mk-panel-chart">
            <div className="mk-panel-head"><b>Campaign performance</b><span>Last 30 days</span></div>
            <svg viewBox="0 0 320 120" className="mk-area" preserveAspectRatio="none">
              <defs>
                <linearGradient id="mkArea" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="var(--mk-chart-a)" stopOpacity=".45" /><stop offset="1" stopColor="var(--mk-chart-a)" stopOpacity="0" /></linearGradient>
                <linearGradient id="mkLine" x1="0" x2="1"><stop offset="0" stopColor="var(--mk-chart-c)" /><stop offset=".5" stopColor="var(--mk-chart-a)" /><stop offset="1" stopColor="var(--mk-chart-b)" /></linearGradient>
              </defs>
              <path d="M0 92 C30 84 45 70 70 74 S110 52 140 56 S190 34 220 40 S275 18 320 22 V120 H0Z" fill="url(#mkArea)" />
              <path d="M0 92 C30 84 45 70 70 74 S110 52 140 56 S190 34 220 40 S275 18 320 22" fill="none" stroke="url(#mkLine)" strokeWidth="3" strokeLinecap="round" />
              <path d="M0 104 C40 100 60 94 90 96 S150 84 180 86 S250 72 320 70" fill="none" stroke="var(--mk-chart-b)" strokeOpacity=".55" strokeWidth="2" strokeDasharray="4 5" />
            </svg>
          </div>
          <div className="mk-panel mk-panel-infra">
            <div className="mk-panel-head"><b>Sending infrastructure</b></div>
            <ul>
              <li><span className="dot ok" />Domain verified<em>example.com</em></li>
              <li><span className="dot ok" />SPF · DKIM · DMARC<em>Passing</em></li>
              <li><span className="dot ok" />Unsubscribe links<em>Active</em></li>
              <li><span className="dot warn" />Daily limit<em>62% used</em></li>
            </ul>
          </div>
          <div className="mk-panel mk-panel-activity">
            <div className="mk-panel-head"><b>Campaign activity</b><span>This week</span></div>
            <div className="mk-bars">{bars.map((h, i) => <i key={i} style={{ height: `${h}%`, animationDelay: `${i * 45}ms` }} />)}</div>
          </div>
          <div className="mk-panel mk-panel-list">
            <div className="mk-panel-head"><b>Recent campaigns</b></div>
            <ul>
              <li><span>Spring product launch</span><em className="s-sent">Sent</em></li>
              <li><span>Customer newsletter #14</span><em className="s-sending">Sending</em></li>
              <li><span>Webinar reminder</span><em className="s-sched">Scheduled</em></li>
            </ul>
          </div>
        </div>
      </div>
    </div>
    <figcaption>Illustration with sample data</figcaption>
  </figure>;
}

function PlanCard({ plan }: { plan: Plan }) {
  return <article className={`mk-plan${plan.featured ? ' is-featured' : ''}${plan.available ? '' : ' is-soon'}`} aria-labelledby={`plan-${plan.key}`}>
    {plan.featured && <span className="mk-plan-flag">Most popular</span>}
    <div className="mk-plan-top">
      <h3 id={`plan-${plan.key}`}>{plan.name}</h3>
      {!plan.available && <Soon />}
    </div>
    <p className="mk-plan-price"><strong>${plan.price}</strong><span>/month</span></p>
    <p className="mk-plan-summary">{plan.summary}</p>
    <ul className="mk-checks">{plan.points.map(point => <li key={point}><MkIcon name="check" />{point}</li>)}</ul>
    {plan.available
      ? <a className={`mk-btn ${plan.featured ? 'mk-btn-primary' : 'mk-btn-outline'} mk-btn-block`} href={SIGNUP_HREF}>Get started</a>
      : <span className="mk-btn mk-btn-disabled mk-btn-block" aria-disabled="true">Coming soon</span>}
  </article>;
}

export function Landing() {
  const year = new Date().getFullYear();
  return <div className="mk" data-mk-theme="dark" suppressHydrationWarning>
    <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
    <a className="mk-skip" href="#main">Skip to content</a>
    <SiteHeader />
    <main id="main">
      {/* Hero */}
      <section className="mk-hero" id="top" aria-labelledby="mk-hero-title">
        <div className="mk-hero-glow" aria-hidden="true" />
        <div className="mk-container mk-hero-grid">
          <div className="mk-hero-copy">
            <p className="mk-eyebrow"><span className="mk-pulse" aria-hidden="true" />The next generation of email marketing</p>
            <h1 id="mk-hero-title">Email Marketing. <span className="mk-grad-text">Simplified. Smarter.</span> More Powerful.</h1>
            <p className="mk-lead">Create, manage and send professional email campaigns from one platform. Send from your own verified domain or your own Gmail account, with managed sending on the way.</p>
            <div className="mk-hero-actions">
              <a className="mk-btn mk-btn-primary mk-btn-lg" href={SIGNUP_HREF}>Get Started Free</a>
              <a className="mk-btn mk-btn-outline mk-btn-lg" href="#features">Explore Features</a>
            </div>
            <p className="mk-hero-note"><MkIcon name="check" />Free to create an account. Choose a plan when you are ready to send.</p>
          </div>
          <div className="mk-hero-visual"><DashboardMockup /></div>
        </div>
        <div className="mk-container">
          <ul className="mk-trust" aria-label="Built in">
            <li><MkIcon name="shield" />Consent and unsubscribe checks on every send</li>
            <li><MkIcon name="lock" />Encrypted sending credentials</li>
            <li><MkIcon name="team" />Roles and approvals for teams</li>
            <li><MkIcon name="globe" />Your own verified domain</li>
          </ul>
        </div>
      </section>

      {/* Features */}
      <section className="mk-section mk-section-tint" id="features" aria-labelledby="mk-features-title">
        <div className="mk-container">
          <header className="mk-section-head">
            <p className="mk-kicker">Features</p>
            <h2 id="mk-features-title">Everything you need to run email campaigns</h2>
            <p>From your first contact list to a team sending on behalf of a company, EmailGenZ keeps campaigns, audiences and sending in one place.</p>
          </header>
          <div className="mk-feature-grid">
            {FEATURES.map(feature => <article key={feature.title} className={`mk-feature tone-${feature.tone}`}>
              <span className="mk-feature-icon"><MkIcon name={feature.icon} /></span>
              <h3>{feature.title}</h3>
              <p>{feature.text}</p>
              <ul className="mk-checks">{feature.points.map(point => <li key={point}><MkIcon name="check" />{point}</li>)}</ul>
            </article>)}
          </div>
        </div>
      </section>

      {/* How it works */}
      <section className="mk-section" id="how-it-works" aria-labelledby="mk-how-title">
        <div className="mk-container">
          <header className="mk-section-head">
            <p className="mk-kicker">How it works</p>
            <h2 id="mk-how-title">From sign-up to your first campaign in three steps</h2>
          </header>
          <ol className="mk-steps">
            {STEPS.map((step, index) => <li key={step.title} className="mk-step">
              <span className="mk-step-number" aria-hidden="true">{index + 1}</span>
              <span className="mk-step-icon"><MkIcon name={step.icon} /></span>
              <h3><span className="mk-sr">Step {index + 1}: </span>{step.title}</h3>
              <p>{step.text}</p>
            </li>)}
          </ol>
        </div>
      </section>

      {/* Sending solutions */}
      <section className="mk-section mk-section-tint" id="solutions" aria-labelledby="mk-solutions-title">
        <div className="mk-container">
          <header className="mk-section-head">
            <p className="mk-kicker">Sending solutions</p>
            <h2 id="mk-solutions-title">Choose how your email is sent</h2>
            <p>Every option uses the same campaign, audience and compliance tools. Pick the one that matches how you want your emails to appear.</p>
          </header>
          <div className="mk-solution-grid">
            {SOLUTIONS.map(solution => <article key={solution.key} className={`mk-solution tone-${solution.tone}`} aria-labelledby={`solution-${solution.key}`}>
              <div className="mk-solution-top">
                <span className="mk-feature-icon"><MkIcon name={solution.icon} /></span>
                {solution.available ? <span className="mk-badge mk-badge-live">Available now</span> : <Soon />}
              </div>
              <h3 id={`solution-${solution.key}`}>{solution.name}</h3>
              <p className="mk-solution-tagline">{solution.tagline}</p>
              <ul className="mk-checks">{solution.points.map(point => <li key={point}><MkIcon name="check" />{point}</li>)}</ul>
              <p className="mk-solution-fit"><strong>Best for:</strong> {solution.bestFor}</p>
            </article>)}
          </div>
          <div className="mk-table-wrap" role="region" aria-labelledby="mk-compare-title" tabIndex={0}>
            <table className="mk-compare">
              <caption id="mk-compare-title">Compare sending solutions</caption>
              <thead><tr><th scope="col"><span className="mk-sr">Feature</span></th>{SOLUTIONS.map(s => <th key={s.key} scope="col">{s.name}</th>)}</tr></thead>
              <tbody>{COMPARISON.map(row => <tr key={row.label}><th scope="row">{row.label}</th>{row.values.map((value, i) => <td key={i} className={value === 'Coming soon' ? 'is-soon' : value === 'Available now' ? 'is-live' : undefined}>{value}</td>)}</tr>)}</tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section className="mk-section mk-pricing" id="pricing" aria-labelledby="mk-pricing-title">
        <div className="mk-container">
          <header className="mk-section-head">
            <p className="mk-kicker">Pricing</p>
            <h2 id="mk-pricing-title">Simple monthly plans</h2>
            <p>Create your account for free, then choose a plan in Billing when you are ready to send. Payments are processed securely by Paddle.</p>
          </header>
          <h3 className="mk-plan-group">For individuals and small businesses</h3>
          <div className="mk-plan-grid">{PLANS.filter(p => p.group === 'individual').map(plan => <PlanCard key={plan.key} plan={plan} />)}</div>
          <h3 className="mk-plan-group">For companies and teams</h3>
          <div className="mk-plan-grid mk-plan-grid-2">{PLANS.filter(p => p.group === 'company').map(plan => <PlanCard key={plan.key} plan={plan} />)}</div>
          <p className="mk-pricing-note">Prices are per month. Every plan has sending limits, shown in Billing before you subscribe. Already have an account? <a href={LOGIN_HREF}>Log in</a> and open Billing to choose or change your plan.</p>
        </div>
      </section>

      {/* FAQ */}
      <section className="mk-section mk-section-tint" id="faq" aria-labelledby="mk-faq-title">
        <div className="mk-container mk-faq-wrap">
          <header className="mk-section-head">
            <p className="mk-kicker">FAQ</p>
            <h2 id="mk-faq-title">Frequently asked questions</h2>
          </header>
          <div className="mk-faq">
            {FAQS.map(item => <details key={item.q} className="mk-faq-item">
              <summary><span>{item.q}</span><i aria-hidden="true" /></summary>
              <p>{item.a}</p>
            </details>)}
          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="mk-section mk-final" aria-labelledby="mk-final-title">
        <div className="mk-container">
          <div className="mk-final-card">
            <h2 id="mk-final-title">Ready to Make Your Email Campaigns More Powerful?</h2>
            <p>Everything you need to manage your email campaigns and sending infrastructure in one place.</p>
            <a className="mk-btn mk-btn-light mk-btn-lg" href={SIGNUP_HREF}>Get Started Today</a>
          </div>
        </div>
      </section>
    </main>

    <footer className="mk-footer">
      <div className="mk-container mk-footer-grid">
        <div className="mk-footer-brand">
          <BrandLogo variant="horizontal" label="EmailGenZ" />
          <p>EmailGenZ is an email marketing platform for creating, approving and sending campaigns, with the sending method and team controls that fit your business.</p>
        </div>
        <nav aria-label="Product">
          <h3>Product</h3>
          <a href="#features">Features</a>
          <a href="#solutions">Sending Solutions</a>
          <a href="#pricing">Pricing</a>
          <a href="#faq">FAQ</a>
        </nav>
        <nav aria-label="Account">
          <h3>Account</h3>
          <a href={LOGIN_HREF}>Login</a>
          <a href={SIGNUP_HREF}>Get Started</a>
          {LEGAL_FACTS.contactEmail && <a href={`mailto:${LEGAL_FACTS.contactEmail}`}>Contact</a>}
        </nav>
        <nav aria-label="Legal">
          <h3>Legal</h3>
          <a href="/legal/privacy">Privacy Policy</a>
          <a href="/legal/terms">Terms &amp; Conditions</a>
          <a href="/legal/refunds">Refunds &amp; Cancellation</a>
          <a href="/legal/acceptable-use">Acceptable Use</a>
          <a href="/legal/cookies">Cookies</a>
        </nav>
      </div>
      <div className="mk-container mk-footer-bottom"><p>© {year} EmailGenZ. All rights reserved.</p></div>
    </footer>
  </div>;
}
