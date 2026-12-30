'use client';

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useFocusTrap } from '../hooks/use-focus-trap';
import { api } from '../lib/api';
import { AuthPortal } from './auth/auth-portal';
import { AccountSecurity } from './auth/account-security';
import { Dialog } from './ui/dialog';
import { BRAND, BrandLogo } from './brand';
import { Icon, Badge, EmptyState } from './ui/primitives';
import { SectionTabs, type SectionTab } from './ui/section-tabs';
import { VerificationDashboard, VerificationEvidence } from './verification/verification-dashboard';
import { ImportWizard } from './contacts/import-wizard';
import { CampaignsDashboard } from './campaigns/campaigns-dashboard';
import { GoogleOnboarding } from './google/google-onboarding';
import dynamic from 'next/dynamic';
const AudienceStudio=dynamic(()=>import('./experiments/audience-studio').then(m=>m.AudienceStudio),{ssr:false});
const ExperimentStudio=dynamic(()=>import('./experiments/experiment-studio').then(m=>m.ExperimentStudio),{ssr:false});
const OptimizationCenter=dynamic(()=>import('./experiments/optimization-center').then(m=>m.OptimizationCenter),{ssr:false});
const AutomationDashboard=dynamic(()=>import('./automation/automation-dashboard').then(m=>m.AutomationDashboard),{ssr:false,loading:()=> <div className="panel automation-skeleton" role="status">Loading your journey studio…</div>});
import { AnalyticsDashboard } from './analytics/analytics-dashboard';
import { SendingDashboard } from './sending/sending-dashboard';
import { MemberAdmin } from './members/member-admin';
import { CompanyModule } from './company/company-module';
import { BillingPage } from './billing/billing-page';
import { LegalAcceptanceBanner, type LegalState } from './legal/legal-banner';
import { LegalLinks } from './legal/legal-layout';
import { copy as companyCopy } from './company/copy';
import { marketingHomeHref } from '../lib/site-hosts';

type User = { id: string; email: string; displayName: string | null; legal?: LegalState };
type Membership = { role: string; workspace: { id: string; name: string; slug: string; kind?: 'INDIVIDUAL' | 'COMPANY' } };
type Member = { id: string; role: string; status: string; user: User };
type ContactTag = { tag: { id: string; name: string; color: string } };
type Contact = {
  verificationStatus?:string; verifiedAt?:string|null; verificationEvidence?:any;
  id: string; email: string; firstName: string | null; lastName: string | null; company: string | null;
  phone: string | null; country?: string | null; source?: string | null; consentEvents?: {id:string;status:string;source:string;proof?:string;occurredAt:string}[]; status: string; createdAt: string; tags: ContactTag[]; customFields?: Record<string, unknown>;
};
type Tag = { id: string; name: string; color: string; _count?: { contacts: number } };
type Summary = {
  members: number; contacts: number; subscribed: number; unsubscribed: number; segments: number;
  recentImports: number; recentContacts: Contact[];
  recentImportJobs: Pick<ImportJob, 'id' | 'filename' | 'state' | 'total' | 'createdAt'>[];
};
type Segment = { id: string; name: string; description: string | null; filterJson: SegmentFilter | null; estimatedContacts: number; updatedAt: string };
type SegmentFilter = { logic: 'AND' | 'OR'; conditions: { field: string; operator: string; value: string }[] };
type ImportJob = {
  id: string; filename: string; state: string; total: number; accepted: number; duplicates: number;
  invalid: number; skipped: number; updated: number; createdAt: string; processed?:number;
  errors?: { rowNumber: number; email: string | null; message: string }[];
};


const API_PREFIX = '/api';
const PAGE_SIZE = 10;

// Page ids are unchanged (they are the URL hashes and the targets child components navigate to).
// The sidebar shows parent sections; a section with several pages shows them as horizontal tabs.
const pageTitles: Record<string, string> = {
  overview: 'Overview', onboarding: 'Getting started', sending: 'Sending infrastructure',
  contacts: 'Contacts', segments: 'Audience segments', 'advanced-audiences': 'Audience intelligence', tags: 'Tags', verification: 'Email verification', imports: 'Import history',
  campaigns: 'Campaigns', experiments: 'Experiments', optimization: 'Optimization', automations: 'Automations',
  analytics: 'Analytics', deliverability: 'Deliverability center', alerts: 'Health alerts', reputation: 'Sender reputation', suppressions: 'Suppression list',
  contributors: 'Contributors', settings: 'Workspace settings', company: 'Company Campaigns', billing: 'Plans & billing',
};
// One-line description under each page title.
const pageSubtitles: Record<string, string> = {
  overview: 'A clear view of your audience and workspace activity.',
  onboarding: 'Connect your email, confirm your sender, and prepare your first campaign.',
  sending: 'Manage domains, sender identities, sending methods, and delivery health.',
  contacts: 'Manage your audience, contact details, and subscription status.',
  segments: 'Build dynamic audiences from rules that update as your contacts change.',
  'advanced-audiences': 'Understand your audience and build groups from engagement evidence.',
  tags: 'Label contacts so you can find, filter and target them quickly.',
  verification: 'Check contact addresses before you send to protect your sender reputation.',
  imports: 'Review your contact imports and their results.',
  campaigns: 'Create, review, approve and schedule your campaigns.',
  experiments: 'Test campaign variants and compare the results.',
  optimization: 'Recommendations to improve your campaigns and audience.',
  automations: 'Design thoughtful customer journeys, one meaningful step at a time.',
  analytics: 'See how your campaigns are performing.',
  deliverability: 'Monitor domain health and delivery signals.',
  alerts: 'Warnings about your sending health that need attention.',
  reputation: 'Track your sender reputation, bounces and complaints.',
  suppressions: 'Addresses that will not receive your campaigns.',
  contributors: 'Invite people and manage their roles in this workspace.',
  settings: 'Workspace details, your role and appearance preferences.',
  billing: 'Choose a plan, see what is included, and manage your subscriptions.',
};
const sections: { id: string; label: string; icon: string; tabs: SectionTab[] }[] = [
  { id: 'overview', label: 'Overview', icon: 'grid', tabs: [{ id: 'overview', label: 'Overview' }] },
  { id: 'getting-started', label: 'Getting started', icon: 'shield', tabs: [{ id: 'onboarding', label: 'Setup guide' }, { id: 'sending', label: 'Sending infrastructure' }] },
  { id: 'audience', label: 'Audience', icon: 'users', tabs: [{ id: 'contacts', label: 'Contacts' }, { id: 'segments', label: 'Segments' }, { id: 'advanced-audiences', label: 'Intelligence' }, { id: 'tags', label: 'Tags' }, { id: 'verification', label: 'Email verification' }, { id: 'imports', label: 'Import history' }] },
  { id: 'campaigns', label: 'Campaigns', icon: 'upload', tabs: [{ id: 'campaigns', label: 'All campaigns' }, { id: 'experiments', label: 'Experiments / A/B' }, { id: 'optimization', label: 'Optimization' }] },
  { id: 'automations', label: 'Automations', icon: 'workflow', tabs: [{ id: 'automations', label: 'Automations' }] },
  { id: 'analytics', label: 'Analytics', icon: 'chart', tabs: [{ id: 'analytics', label: 'Overview' }, { id: 'deliverability', label: 'Deliverability center' }, { id: 'alerts', label: 'Health alerts' }] },
  { id: 'reputation', label: 'Sender reputation', icon: 'layers', tabs: [{ id: 'reputation', label: 'Reputation overview' }, { id: 'suppressions', label: 'Suppression list' }] },
];
// The EmailGenZ logo opens the public website in a new tab, so the dashboard session stays open here.
// /home always shows the website; / would show signed-in users this dashboard again.
function SiteLogoLink({ children }: { children: ReactNode }) {
  return <a className="brand-home-link" href={marketingHomeHref()} target="_blank" rel="noopener noreferrer" aria-label={`${BRAND.name} website (opens in a new tab)`} title={`Open the ${BRAND.name} website in a new tab`}>{children}</a>;
}
const sectionFor = (page: string) => sections.find(section => section.tabs.some(tab => tab.id === page));
// Every page id is deep-linkable; '#audience' is a friendly alias for its default tab.
const routes = new Set([...sections.flatMap(section => section.tabs.map(tab => tab.id)), 'contributors', 'settings', 'company', 'billing']);
const routeAliases: Record<string, string> = { audience: 'contacts' };

export default function CampaignDashboard() {
  const [user, setUser] = useState<User | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [workspaces, setWorkspaces] = useState<Membership[]>([]);
  const [active, setActive] = useState('');
  const [googleReturn,setGoogleReturn]=useState<{result:string;workspace:string}|null>(null);
  const [postmasterWorkspace,setPostmasterWorkspace]=useState('');
  const [onboardingCampaign,setOnboardingCampaign]=useState<{workspace:string;id:string}|null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [page, setPage] = useState('overview');
  const [unsavedCampaign,setUnsavedCampaign]=useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const sidebarRef=useRef<HTMLElement>(null);
  useFocusTrap(mobileNav,sidebarRef,()=>setMobileNav(false));
  const [theme, setTheme] = useState('dark');
  const [search, setSearch] = useState('');
  // The input holds a draft; the applied search changes only on Enter or the Search button.
  const [searchDraft, setSearchDraft] = useState('');
  const applySearch = (value: string) => { const next = value.trim(); if (next === search) return; setSearch(next); setContactPage(1); };
  const [verificationFilter,setVerificationFilter]=useState('');
  const [verificationJobId,setVerificationJobId]=useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [contactSort, setContactSort] = useState('createdAt');
  const [sortDirection, setSortDirection] = useState('desc');
  const [contactPage, setContactPage] = useState(1);
  const [contactsLoading, setContactsLoading] = useState(false);
  const currentWorkspace=useRef(active); currentWorkspace.current=active;
  const contactRequest=useRef(0);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [contactTotal, setContactTotal] = useState(0);
  const [tags, setTags] = useState<Tag[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [imports, setImports] = useState<ImportJob[]>([]);
  const [suppressionPage,setSuppressionPage]=useState(1);
  const [suppressionTotal,setSuppressionTotal]=useState(0);
  const [suppressions, setSuppressions] = useState<any[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [modal, setModal] = useState<'contact' | 'tag' | 'segment' | 'suppression' | ''>('');
  const [editing, setEditing] = useState<Contact | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('EDITOR');
  const [inviteToken, setInviteToken] = useState('');
  const [membersVersion, setMembersVersion] = useState(0);
  const [acceptToken, setAcceptToken] = useState('');
  const [tagName, setTagName] = useState('');
  const [tagColor, setTagColor] = useState('#3B82F6');
  const [editingTag, setEditingTag] = useState<Tag | null>(null);
  const [bulkTag, setBulkTag] = useState('');
  const [segmentName, setSegmentName] = useState('');
  const [segmentDescription, setSegmentDescription] = useState('');
  const [editingSegment, setEditingSegment] = useState<Segment | null>(null);
  const [customFieldKey, setCustomFieldKey] = useState('');
  const [segmentField, setSegmentField] = useState('status');
  const [segmentValue, setSegmentValue] = useState('SUBSCRIBED');
  const [segmentLogic, setSegmentLogic] = useState<'AND' | 'OR'>('AND');
  const [segmentConditions, setSegmentConditions] = useState<SegmentFilter['conditions']>([]);
  const [previewCount, setPreviewCount] = useState<number | null>(null);





  const [suppressionEmail, setSuppressionEmail] = useState('');
  const [suppressionReason, setSuppressionReason] = useState('manual');
  const [workspaceRole, setWorkspaceRole] = useState('');
  const [accountMenu, setAccountMenu] = useState(false);
  // After a checkout the app moves to '#billing?checkout=success|cancelled' (or '#company?...'); the query is kept here because the hash is rewritten to the bare page id.
  const [checkout, setCheckout] = useState('');
  // '#company?plan=COMPANY_STANDARD|COMPANY_UNLIMITED' (Subscribe on a Company plan card) opens the company purchase
  // wizard with that plan chosen. A new object per navigation, so the same plan can be requested again.
  const [companyPlan, setCompanyPlan] = useState<{ product: string } | null>(null);
  const clearCompanyPlan = useCallback(() => setCompanyPlan(null), []);

  const workspace = useMemo(() => workspaces.find(item => item.workspace.id === active), [workspaces, active]);
  const canImport = ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER'].includes(workspace?.role || '');
  const canEdit = ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER', 'EDITOR'].includes(workspace?.role || '');

  useEffect(() => { setModal(''); setEditing(null); setSelectedIds([]); setSuppressionPage(1); setSuppressionTotal(0); setVerificationFilter(''); setVerificationJobId(''); setContactPage(1); setContacts([]); setContactTotal(0); setSummary(null); setTags([]); setSegments([]); setImports([]); setSuppressions([]); setError(''); setNotice(''); }, [active]);

  useEffect(() => {
    const params=new URLSearchParams(window.location.search);if(params.has('postmaster_workspace'))setPostmasterWorkspace(params.get('postmaster_workspace')||'');if(params.has('google_result')){setGoogleReturn({result:params.get('google_result')||'',workspace:params.get('google_workspace')||''});window.history.replaceState(null,'',window.location.pathname+window.location.hash);}
    const sync = () => { const [name, query = ''] = window.location.hash.slice(1).split('?'), route = routeAliases[name] || name; const result = new URLSearchParams(query).get('checkout'), plan = new URLSearchParams(query).get('plan'); if (routes.has(route)) { setCheckout(result === 'success' || result === 'cancelled' ? result : ''); if (route === 'company' && (plan === 'COMPANY_STANDARD' || plan === 'COMPANY_UNLIMITED')) setCompanyPlan({ product: plan }); setPage(route); } };
    sync(); window.addEventListener('hashchange', sync); return () => window.removeEventListener('hashchange',sync);
  }, []);
  useEffect(() => { if (page !== 'overview' || window.location.hash) window.history.replaceState(null,'',`#${page}`); }, [page]);

  useEffect(()=>{if(googleReturn?.workspace&&workspaces.some(m=>m.workspace.id===googleReturn.workspace))setActive(googleReturn.workspace);},[googleReturn,workspaces]);
  useEffect(()=>{if(postmasterWorkspace&&workspaces.some(m=>m.workspace.id===postmasterWorkspace))setActive(postmasterWorkspace);},[postmasterWorkspace,workspaces]);
  const refreshWorkspaces = useCallback(async () => {
    // Company workspaces are operated only from the Company Campaigns tab.
    const result = (await api<Membership[]>('/workspaces')).filter(item => item.workspace.kind !== 'COMPANY');
    setWorkspaces(result);
    setActive(current => result.some(item => item.workspace.id === current) ? current : (result[0]?.workspace.id || ''));
  }, []);

  const loadWorkspace = useCallback(async () => {
    if (!active) return;
    const [stats, contributorList] = await Promise.all([
      api<Summary>(`/workspaces/${active}/summary`),
      api<Member[]>(`/workspaces/${active}/members`),
    ]);
    if(currentWorkspace.current!==active)return;
    setSummary(stats);
    setMembers(contributorList);
    setWorkspaceRole(workspaces.find(item => item.workspace.id === active)?.role || '');
  }, [active, workspaces]);

  const loadContacts = useCallback(async () => {
    if (!active) return;
    const params = new URLSearchParams({ page: String(contactPage), pageSize: String(PAGE_SIZE) });
    if (search.trim()) params.set('search', search.trim());
    if (verificationFilter) params.set('verificationStatus',verificationFilter);
    if (statusFilter) params.set('status', statusFilter);
    if (tagFilter) params.set('tagId', tagFilter);
    params.set('sort', contactSort);
    params.set('direction', sortDirection);
    const request=++contactRequest.current; setContactsLoading(true);
    let result: {items:Contact[];total:number};
    try { result = await api<{ items: Contact[]; total: number }>(`/workspaces/${active}/contacts?${params}`);
    } finally { if(request===contactRequest.current)setContactsLoading(false); }
    if(currentWorkspace.current!==active || request!==contactRequest.current)return;
    setContacts(result.items);
    setContactTotal(result.total);
  }, [active, contactPage, search, statusFilter, tagFilter, contactSort, sortDirection, verificationFilter]);

  const loadTags = useCallback(async () => { if (active) { const result=await api<Tag[]>(`/workspaces/${active}/tags`); if(currentWorkspace.current===active)setTags(result); }; }, [active]);
  const loadSegments = useCallback(async () => { if (active) { const result=await api<Segment[]>(`/workspaces/${active}/segments`); if(currentWorkspace.current===active)setSegments(result); }; }, [active]);
  const loadImports = useCallback(async () => { if (active) { const result=await api<ImportJob[]>(`/workspaces/${active}/contacts/imports`); if(currentWorkspace.current===active)setImports(result); }; }, [active]);
  const refreshImports=useCallback(async()=>{await Promise.all([loadImports(),loadWorkspace()]);},[loadImports,loadWorkspace]);
  const loadSuppressions = useCallback(async () => {
    if (active) {
      const result = await api<{ items: any[];total:number }>(`/workspaces/${active}/suppressions?page=${suppressionPage}`);
      if(currentWorkspace.current===active){setSuppressions(result.items);setSuppressionTotal(result.total);}
    }
  }, [active,suppressionPage]);

  useEffect(() => {
    const savedTheme = window.localStorage.getItem('campaignos-theme') || 'dark';
    const savedCollapse = window.localStorage.getItem('campaignos-sidebar') === 'collapsed';
    setTheme(savedTheme);
    setCollapsed(savedCollapse);
    document.documentElement.dataset.theme = savedTheme;
    api<{ user: User }>('/auth/me').then(async result => { setUser(result.user); await refreshWorkspaces(); }).catch(() => {}).finally(() => setLoaded(true));
  }, [refreshWorkspaces]);

  useEffect(() => {
    if (!active) return;
    loadWorkspace().catch(reason => setError(reason instanceof Error ? reason.message : 'Unable to load workspace'));
  }, [active, loadWorkspace]);

  useEffect(() => {
    if (page === 'contacts' && active) loadContacts().catch(reason => setError(reason instanceof Error ? reason.message : 'Unable to load contacts'));
  }, [page, active, loadContacts]);
  useEffect(() => { if (page === 'tags' || page === 'contacts') loadTags().catch(reason => setError(reason instanceof Error ? reason.message : 'Unable to load tags')); }, [page, loadTags]);
  useEffect(() => { if (page === 'segments') loadSegments().catch(reason => setError(reason instanceof Error ? reason.message : 'Unable to load segments')); }, [page, loadSegments]);
  useEffect(() => { if (page === 'imports') loadImports().catch(reason => setError(reason instanceof Error ? reason.message : 'Unable to load imports')); }, [page, loadImports]);
  useEffect(() => { if (page === 'suppressions') loadSuppressions().catch(reason => setError(reason instanceof Error ? reason.message : 'Unable to load suppressions')); }, [page, loadSuppressions]);
  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPage('contacts');
        window.setTimeout(() => document.getElementById('contact-search')?.focus(), 0);
      }
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, []);

  const [previewContacts, setPreviewContacts] = useState<{id:string;email:string;status:string}[]>([]);
  useEffect(() => {
    if (modal !== 'segment' || !active || !segmentConditions.length) { setPreviewCount(null); setPreviewContacts([]); return; }
    let cancelled=false;
    setPreviewCount(null);
    const timer=window.setTimeout(() => { api<{estimatedContacts:number;sample:{id:string;email:string;status:string}[]}>(`/workspaces/${active}/segments/preview`,{method:'POST',body:JSON.stringify({filter:{logic:segmentLogic,conditions:segmentConditions}})})
      .then(result=>{if(!cancelled){setPreviewCount(result.estimatedContacts);setPreviewContacts(result.sample);}})
      .catch(reason=>{if(!cancelled)setError(reason.message);}); },200);
    return()=>{cancelled=true;window.clearTimeout(timer);};
  },[active,modal,segmentConditions,segmentLogic]);

  async function runAction(action: () => Promise<void>) {
    setFormBusy(true); setError(''); setNotice('');
    try { await action(); } catch (reason) { setError(reason instanceof Error ? reason.message : 'Something went wrong'); }
    finally { setFormBusy(false); }
  }

  async function createWorkspace(event: FormEvent) {
    event.preventDefault();
    await runAction(async () => {
      const result = await api<{ workspace: { id: string } }>('/workspaces', { method: 'POST', body: JSON.stringify({ name: workspaceName }) });
      setWorkspaceName(''); await refreshWorkspaces(); setActive(result.workspace.id); setNotice('Workspace created');
    });
  }

  async function inviteContributor(event: FormEvent) {
    event.preventDefault();
    await runAction(async () => {
      const result = await api<{ developmentInviteToken?: string; delivery?: 'queued' }>(`/workspaces/${active}/invitations`, { method: 'POST', body: JSON.stringify({ email: inviteEmail, role: inviteRole }) });
      setInviteToken(result.developmentInviteToken || ''); setMembersVersion(v => v + 1); setNotice(result.delivery === 'queued' ? 'Invitation email queued for the recipient. They can sign in and paste the emailed code in Workspaces.' : 'Development invitation token created. Share it privately.');
    });
  }

  async function acceptInvitation(event: FormEvent) {
    event.preventDefault();
    await runAction(async () => {
      await api('/invitations/accept', { method: 'POST', body: JSON.stringify({ token: acceptToken }) });
      setAcceptToken(''); await refreshWorkspaces(); setNotice('Invitation accepted');
    });
  }

  async function logout() {
    await runAction(async () => {
      await api('/auth/logout', { method: 'POST' });
      setUser(null); setWorkspaces([]); setActive('');
    });
  }

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next); document.documentElement.dataset.theme = next; window.localStorage.setItem('campaignos-theme', next);
  }

  function toggleSidebar() {
    const next = !collapsed;
    setCollapsed(next); window.localStorage.setItem('campaignos-sidebar', next ? 'collapsed' : 'expanded');
  }

  function changePage(next: string) { if(next!==page&&unsavedCampaign&&!window.confirm('This editor has unsaved changes. Leave and discard those changes?'))return; window.location.hash=next; setCheckout(''); setPage(next); setMobileNav(false); setError(''); setNotice(''); }

  async function saveContact(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    const selectedTagIds = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>('input[name="tagIds"]:checked')).map(item => item.value);
    let customFields: unknown = undefined;
    if (values.customFields && String(values.customFields).trim()) {
      try { customFields = JSON.parse(String(values.customFields)); }
      catch { setError('Custom fields must be valid JSON'); return; }
    }
    const payload: Record<string, unknown> = {
      email: String(values.email || ''), firstName: values.firstName || null, lastName: values.lastName || null,
      country: values.country || null, source: values.source || 'manual', company: values.company || null, phone: values.phone || null, status: values.status,
      tagIds: selectedTagIds,
      ...(customFields ? { customFields } : {}),
    };
    if (values.status === 'SUBSCRIBED' && values.consentSource && values.consentAt) payload.consent = {
      source: String(values.consentSource), occurredAt: new Date(String(values.consentAt)).toISOString(), proof: values.consentProof ? String(values.consentProof) : undefined,
    };
    await runAction(async () => {
      await api(`/workspaces/${active}/contacts${editing ? `/${editing.id}` : ''}`, {
        method: editing ? 'PATCH' : 'POST', body: JSON.stringify(payload),
      });
      setModal(''); setEditing(null); await Promise.all([loadContacts(), loadWorkspace()]); setNotice(editing ? 'Contact updated' : 'Contact added');
    });
  }

  async function deleteContact(contact: Contact) {
    if (!window.confirm(`Permanently delete ${contact.email}? This cannot be undone.`)) return;
    await runAction(async () => {
      await api(`/workspaces/${active}/contacts/${contact.id}`, { method: 'DELETE' });
      setSelectedIds(ids => ids.filter(id => id !== contact.id));
      await Promise.all([loadContacts(), loadWorkspace()]); setNotice('Contact deleted');
    });
  }

  async function verifyAudience(payload:{contactIds?:string[];segmentId?:string}) {
    await runAction(async()=>{
      const job=await api<{id:string}>(`/workspaces/${active}/verification/contacts`,{method:'POST',body:JSON.stringify({...payload,depth:'basic'})});
      if(currentWorkspace.current!==active)return;
      setVerificationJobId(job.id);changePage('verification');
    });
  }

  async function applyBulkTags(operation: 'add' | 'remove') {
    if (!selectedIds.length || !bulkTag) return;
    await runAction(async () => {
      await api(`/workspaces/${active}/contacts/bulk-tags`, { method: 'POST', body: JSON.stringify({ contactIds: selectedIds, tagIds: [bulkTag], operation }) });
      setSelectedIds([]); await loadContacts(); setNotice(operation === 'add' ? 'Tag added to selected contacts' : 'Tag removed from selected contacts');
    });
  }

  async function saveTag(event: FormEvent) {
    event.preventDefault();
    await runAction(async () => {
      await api(`/workspaces/${active}/tags${editingTag ? `/${editingTag.id}` : ''}`, { method: editingTag ? 'PATCH' : 'POST', body: JSON.stringify({ name: tagName, color: tagColor }) });
      setTagName(''); setTagColor('#3B82F6'); setEditingTag(null); setModal(''); await loadTags(); setNotice(editingTag ? 'Tag updated' : 'Tag created');
    });
  }

  async function deleteTag(tag: Tag) {
    if (!window.confirm(`Delete tag "${tag.name}"? Contacts will remain; only the tag assignment is removed.`)) return;
    await runAction(async () => { await api(`/workspaces/${active}/tags/${tag.id}`, { method: 'DELETE' }); await loadTags(); setNotice('Tag deleted'); });
  }

  async function addSegmentCondition() {
    if (!segmentValue.trim()) return;
    const operator = segmentField === 'createdAt' ? 'after' : segmentField === 'company' || segmentField === 'country' ? 'contains' : 'equals';
    const next = [...segmentConditions, { field: segmentField === 'custom' ? `custom.${customFieldKey}` : segmentField, operator, value: segmentValue.trim() }];
    setSegmentConditions(next);
    try {
      const result = await api<{ estimatedContacts: number }>(`/workspaces/${active}/segments/preview`, {
        method: 'POST', body: JSON.stringify({ filter: { logic: segmentLogic, conditions: next } }),
      });
      setPreviewCount(result.estimatedContacts);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Unable to preview segment'); }
  }

  async function saveSegment(event: FormEvent) {
    event.preventDefault();
    await runAction(async () => {
      await api(`/workspaces/${active}/segments${editingSegment ? `/${editingSegment.id}` : ''}`, { method: editingSegment ? 'PATCH' : 'POST', body: JSON.stringify({
        name: segmentName, description: segmentDescription, filter: { logic: segmentLogic, conditions: segmentConditions },
      }) });
      setSegmentName(''); setSegmentDescription(''); setSegmentConditions([]); setPreviewCount(null); setEditingSegment(null); setModal('');
      await Promise.all([loadSegments(),loadWorkspace()]); setNotice(editingSegment ? 'Audience segment updated' : 'Audience segment saved');
    });
  }

  async function deleteSegment(segment: Segment) {
    if (!window.confirm(`Delete segment "${segment.name}"?`)) return;
    await runAction(async () => { await api(`/workspaces/${active}/segments/${segment.id}`, { method: 'DELETE' }); await Promise.all([loadSegments(),loadWorkspace()]); setNotice('Segment deleted'); });
  }

  async function saveSuppression(event: FormEvent) {
    event.preventDefault();
    await runAction(async () => {
      await api(`/workspaces/${active}/suppressions`, { method: 'POST', body: JSON.stringify({ email: suppressionEmail, reason: suppressionReason, source: 'manual' }) });
      setSuppressionEmail(''); setModal(''); await Promise.all([loadSuppressions(), loadContacts(), loadWorkspace()]); setNotice('Suppression added');
    });
  }

  const title = pageTitles[page] || 'Overview';
  const section = sectionFor(page);
  const sectionTabs = section && section.tabs.length > 1 ? section : null;

  if (!loaded) return <div className="auth-loading"><BrandLogo variant="icon" size="xl" label=""/><p>Loading {BRAND.name}…</p></div>;
  if (!user) return <AuthPortal onAuthenticated={async account => { setUser(account); await refreshWorkspaces(); }}/>;

  if (!workspace && page === 'company') return <main className="company-standalone">
    <div className="company-standalone-bar"><SiteLogoLink><BrandLogo variant="horizontal" size="md"/></SiteLogoLink><div className="company-actions"><button className="button button-secondary" onClick={() => changePage('overview')}>{companyCopy.backToWorkspace}</button><button className="button button-ghost" onClick={logout}>{companyCopy.signOut}</button></div></div>
    <LegalAcceptanceBanner legal={user.legal} onAccepted={legal => setUser(current => current && { ...current, legal })}/>
    <CompanyModule checkout={checkout} plan={companyPlan} onPlanUsed={clearCompanyPlan} onExit={() => changePage('overview')}/>
  </main>;

  if (!workspace) return <main className="auth-screen">
    <div className="auth-brand"><SiteLogoLink><BrandLogo variant="full" size="lg"/></SiteLogoLink></div>
    <section className="auth-card">
      <a href="/account/security">Account security</a>
      <p className="eyebrow">ONE TEAM, ONE AUDIENCE</p><h1>Create a workspace</h1>
      <p className="muted">Create a workspace or accept an invitation to get started.</p>
      <form className="form-stack" onSubmit={createWorkspace}><label>Workspace name<input required value={workspaceName} onChange={event => setWorkspaceName(event.target.value)} maxLength={80} /></label><button className="button button-primary" disabled={formBusy}>Create workspace</button></form>
      <div className="auth-divider"><span>or send campaigns as a company</span></div>
      <button className="button button-secondary" onClick={() => changePage('company')}>{companyCopy.tab}</button>
      <div className="auth-divider"><span>or accept an invitation</span></div>
      <form className="form-stack" onSubmit={acceptInvitation}><label>Invitation token<input required value={acceptToken} onChange={event => setAcceptToken(event.target.value)} /></label><button className="button button-secondary" disabled={formBusy}>Accept invitation</button></form>
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  </main>;

  return <div className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''}`}>
    {mobileNav && <button className="mobile-backdrop" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
    <aside ref={sidebarRef} role={mobileNav ? 'dialog' : undefined} aria-modal={mobileNav || undefined} aria-label="Workspace navigation" className={`sidebar ${mobileNav ? 'mobile-open' : ''}`}>
      <div className="brand-row"><SiteLogoLink><BrandLogo variant={collapsed ? 'icon' : 'horizontal'} size={collapsed ? 'sm' : 'md'}/></SiteLogoLink><button className="icon-button mobile-close" aria-label="Close navigation" onClick={() => setMobileNav(false)}><Icon name="close" /></button></div>
      <div className="sidebar-workspace">
        {!collapsed && <span className="side-label">WORKSPACE</span>}
        <select aria-label="Select workspace" value={active} onChange={event => {if(!unsavedCampaign||window.confirm("This editor has unsaved changes. Switch workspace and discard those changes?"))setActive(event.target.value);}}>
          {workspaces.map(item => <option key={item.workspace.id} value={item.workspace.id}>{item.workspace.name}</option>)}
        </select>
      </div>
      {/* One scroll area for both navigation groups; brand, workspace picker and footer stay pinned. */}
      <div className="sidebar-scroll">
        <nav className="side-nav" aria-label="Main navigation">
          {!collapsed && <span className="side-label nav-label">MENU</span>}
          {sections.map(item => { const current = section?.id === item.id; return <button key={item.id} title={collapsed ? item.label : undefined} aria-current={current ? 'page' : undefined} className={`nav-link ${current ? 'active' : ''}`} onClick={() => { if (current) setMobileNav(false); else changePage(item.tabs[0].id); }}><Icon name={item.icon} />{!collapsed && <span>{item.label}</span>}{item.id === 'audience' && !collapsed && summary?.contacts ? <span className="nav-count">{summary.contacts.toLocaleString()}</span> : null}</button>; })}
        </nav>
        <nav className="side-nav side-company" aria-label="Company">
          {!collapsed && <span className="side-label nav-label">{companyCopy.tabGroup}</span>}
          <button title={collapsed ? companyCopy.tab : undefined} aria-current={page === 'company' ? 'page' : undefined} className={`nav-link ${page === 'company' ? 'active' : ''}`} onClick={() => changePage('company')}><Icon name="mail" />{!collapsed && <span>{companyCopy.tab}</span>}</button>
        </nav>
      </div>
      <div className="sidebar-bottom">
        <button className={`nav-link ${page === 'contributors' ? 'active' : ''}`} onClick={() => changePage('contributors')} title={collapsed ? 'Contributors' : undefined}><Icon name="users" />{!collapsed && <span>Contributors</span>}</button>
        <button className={`nav-link ${page === 'billing' ? 'active' : ''}`} onClick={() => changePage('billing')} title={collapsed ? 'Plans & billing' : undefined}><Icon name="tag" />{!collapsed && <span>Plans & billing</span>}</button>
        <button className={`nav-link ${page === 'settings' ? 'active' : ''}`} onClick={() => changePage('settings')} title={collapsed ? 'Workspace settings' : undefined}><Icon name="settings" />{!collapsed && <span>Workspace settings</span>}</button>
        <div className="user-card"><div className="avatar">{(user.displayName || user.email).slice(0, 1).toUpperCase()}</div>{!collapsed && <div className="user-card-copy"><strong>{user.displayName || user.email.split('@')[0]}</strong><span>{workspaceRole.replace('_', ' ')}</span></div>}{!collapsed && <button className="user-logout" onClick={logout} title="Sign out">↗</button>}</div>
      </div>
      <button className="collapse-button" onClick={toggleSidebar} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}><Icon name="chevron" />{!collapsed && <span>Collapse sidebar</span>}</button>
    </aside>

    <div className="main-column" inert={mobileNav}>
      <header className="topbar">
        <div className="topbar-left"><button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => {setCollapsed(false);setMobileNav(true);}}><Icon name="menu" /></button><div className="breadcrumbs"><span>{workspace.workspace.name}</span><Icon name="chevron" />{sectionTabs && sectionTabs.label !== title && <span className="crumb-section"><span>{sectionTabs.label}</span><Icon name="chevron" /></span>}<strong>{title}</strong></div></div>
        <div className="topbar-actions"><button className="search-trigger" onClick={() => { changePage('contacts'); window.setTimeout(() => document.getElementById('contact-search')?.focus(), 0); }}><Icon name="search" /><span>Search contacts</span><kbd>⌘ K</kbd></button><button className="icon-button" title="Deliverability alerts" aria-label="View health alerts" onClick={()=>changePage('alerts')}><Icon name="dots" /></button><button className="icon-button theme-toggle" title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} onClick={toggleTheme}><Icon name={theme === 'dark' ? 'sun' : 'moon'} /></button><div className="account-menu-wrap"><button className="top-avatar account-trigger" aria-label="Open account menu" aria-expanded={accountMenu} onClick={() => setAccountMenu(value => !value)}>{(user.displayName || user.email).slice(0, 1).toUpperCase()}</button>{accountMenu && <div className="account-menu"><strong>{user.displayName || user.email}</strong><small>{user.email}</small><button onClick={() => { setAccountMenu(false); logout(); }}>Sign out</button></div>}</div></div>
      </header>
      {(error || notice) && <div className={`flash-message ${error ? 'flash-error' : 'flash-success'}`} role={error ? 'alert' : 'status'}>{error || notice}<button aria-label="Dismiss message" onClick={() => { setError(''); setNotice(''); }}><Icon name="close" /></button></div>}
      <main className="page-content">
        <LegalAcceptanceBanner legal={user.legal} onAccepted={legal => setUser(current => current && { ...current, legal })}/>
        {sectionTabs && <SectionTabs label={`${sectionTabs.label} sections`} tabs={sectionTabs.tabs} active={page} onSelect={changePage}/>}
        {page === 'company' && <CompanyModule checkout={checkout} plan={companyPlan} onPlanUsed={clearCompanyPlan} onExit={() => changePage('overview')}/>}
        {page !== 'company' && <div className="page-heading"><div><p className="eyebrow">{workspace.workspace.name.toUpperCase()}</p><h1>{title}</h1><p className="page-subtitle">{pageSubtitles[page] || 'Organize your workspace audience with clear, actionable tools.'}</p></div>
          {page === 'contacts' && canEdit && <button className="button button-primary" onClick={() => { setEditing(null); setModal('contact'); }}><Icon name="plus" />Add contact</button>}
        </div>}

        {page === 'advanced-audiences' && <AudienceStudio key={active} workspaceId={active} role={workspace.role}/>}
        {page === 'experiments' && <ExperimentStudio key={active} workspaceId={active} role={workspace.role}/>}
        {page === 'optimization' && <OptimizationCenter key={active} workspaceId={active} onNavigate={changePage}/>}
        {page === 'overview' && <section className="dashboard-content"><AnalyticsDashboard key={'intelligence:'+active} workspaceId={active} role={workspace.role} compact onNavigate={changePage} onCampaign={id=>{setOnboardingCampaign({workspace:active,id});changePage('campaigns');}}/><div className="onboarding-entry"><Icon name="shield"/><div><strong>Your email. Your audience. A guided start.</strong><p>Connect Google securely, confirm your sender, and prepare your first campaign.</p></div><button className="button button-primary" onClick={()=>changePage('onboarding')}>Connect your email <Icon name="chevron"/></button></div>
          <div className="welcome-strip"><div><span className="welcome-spark">✦</span><div><strong>Good to see you, {user.displayName?.split(' ')[0] || 'there'}</strong><p>Your audience workspace is ready when you are.</p></div></div><button className="button button-primary" onClick={() => changePage('contacts')}><Icon name="users" />View contacts</button></div>
          <div className="stat-grid">
            {[
              { label: 'Total contacts', value: summary?.contacts, icon: 'users', hint: 'Across this workspace' },
              { label: 'Subscribed', value: summary?.subscribed, icon: 'shield', hint: 'Consent on record' },
              { label: 'Unsubscribed', value: summary?.unsubscribed, icon: 'layers', hint: 'Suppressed from sends' },
              { label: 'Audience segments', value: summary?.segments, icon: 'grid', hint: 'Dynamic audiences' },
              { label: 'Recent imports', value: summary?.recentImports, icon: 'upload', hint: 'Last 30 days' },
              { label: 'Contributors', value: summary?.members, icon: 'users', hint: 'Active workspace members' },
            ].map(item => <article className="stat-card" key={item.label}><div className="stat-top"><span>{item.label}</span><span className="stat-icon"><Icon name={item.icon} /></span></div><strong>{item.value?.toLocaleString() ?? '—'}</strong><small>{item.hint}</small></article>)}
          </div>
          <div className="overview-grid">
            <section className="panel recent-panel"><div className="panel-heading"><div><h2>Recent contact activity</h2><p>Latest additions to this workspace</p></div><button className="text-button" onClick={() => changePage('contacts')}>All contacts <Icon name="chevron" /></button></div>
              {summary === null ? <div className="table-loading" role="status"><span className="skeleton-line"/><span className="skeleton-line"/>Loading recent activity…</div> : summary.recentContacts.length ? <div className="recent-list">{summary.recentContacts.map(contact => <div className="recent-contact" key={contact.id}><div className="contact-avatar">{(contact.firstName?.[0] || contact.email[0]).toUpperCase()}</div><div><strong>{contact.firstName || contact.lastName ? `${contact.firstName || ''} ${contact.lastName || ''}`.trim() : contact.email}</strong><small>{contact.email}</small></div><Badge status={contact.status}>{contact.status.toLowerCase()}</Badge><time>{new Date(contact.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</time></div>)}</div> : <div className="audience-empty"><span className="audience-art"><Icon name="users" /></span><div><strong>Your audience starts here</strong><p>Add a contact or import your existing list to get organized.</p></div><div className="inline-actions"><button className="button button-secondary" onClick={() => changePage('imports')}><Icon name="upload" />Import contacts</button><button className="button button-primary" onClick={() => { changePage('contacts'); setEditing(null); setModal('contact'); }}><Icon name="plus" />Add a contact</button></div></div>}
            </section>
            <section className="panel quick-panel"><div className="panel-heading"><div><h2>Quick actions</h2><p>Pick up where you left off</p></div></div>
              {[{ label: 'Add a new contact', detail: 'Create a contact profile', icon: 'plus', click: () => { changePage('contacts'); setEditing(null); setModal('contact'); } }, { label: 'Import a contact list', detail: 'Upload a CSV or Excel file', icon: 'upload', click: () => changePage('imports') }, { label: 'Build an audience segment', detail: 'Save a dynamic contact filter', icon: 'layers', click: () => { changePage('segments'); setEditingSegment(null); setSegmentName(''); setSegmentDescription(''); setSegmentConditions([]); setPreviewCount(null); setModal('segment'); } }].map(item => <button className="quick-action" disabled={item.icon === 'upload' ? !canImport : !canEdit} key={item.label} onClick={item.click}><span className="quick-icon"><Icon name={item.icon} /></span><span><strong>{item.label}</strong><small>{item.detail}</small></span><Icon name="chevron" /></button>)}
              {summary?.recentImportJobs.length ? <div className="recent-imports"><span className="side-label">RECENT IMPORTS</span>{summary.recentImportJobs.map(job => <div key={job.id}><Icon name="upload" /><span><strong>{job.filename}</strong><small>{job.total.toLocaleString()} rows · {new Date(job.createdAt).toLocaleDateString()}</small></span></div>)}</div> : null}
            </section>
          </div>
          <p className="data-note"><Icon name="shield" /> Contacts are added as pending unless you record consent. Suppression records are always preserved.</p>
        </section>}

        {page === 'verification' && <VerificationDashboard key={active} workspaceId={active} role={workspace.role} initialJobId={verificationJobId}/>}
        {page === 'onboarding' && <GoogleOnboarding key={active} workspaceId={active} role={workspace.role} callbackResult={googleReturn?.workspace===active||!googleReturn?.workspace?googleReturn?.result:undefined} onNavigate={(target,id)=>{if(id)setOnboardingCampaign({workspace:active,id});changePage(target);}}/>}
        {page === 'automations' && <AutomationDashboard key={active} workspaceId={active} role={workspace.role} onDirtyChange={setUnsavedCampaign} onCampaign={id=>{setOnboardingCampaign({workspace:active,id});changePage('campaigns');}}/>}
        {page === 'campaigns' && <CampaignsDashboard initialCampaignId={onboardingCampaign?.workspace===active?onboardingCampaign.id:undefined} key={active} workspaceId={active} role={workspace.role} userId={user.id} onDirtyChange={setUnsavedCampaign}/>}
        {page === 'billing' && <BillingPage key={active} workspaceId={active} checkout={checkout}/>}
        {page === 'sending' && <SendingDashboard key={active} workspaceId={active} role={workspace.role} onNavigate={changePage}/>}
        {page === 'contacts' && <section aria-busy={contactsLoading} className="panel table-panel">
          <div className="table-toolbar"><form className="contact-search-form" role="search" aria-label="Search contacts" onSubmit={event => { event.preventDefault(); applySearch(searchDraft); }}><label htmlFor="contact-search" className="sr-only">Search contacts by email, name, or company</label><div className="contact-search"><Icon name="search" /><input id="contact-search" type="search" enterKeyHint="search" autoComplete="off" placeholder="Search email, name, or company…" value={searchDraft} onChange={event => { setSearchDraft(event.target.value); if (!event.target.value && search) applySearch(''); }} /></div><button type="submit" className="button button-primary contact-search-button"><Icon name="search" /><span className="contact-search-button-label">Search</span></button></form><select className="select-control" aria-label="Filter by status" value={statusFilter} onChange={event => { setStatusFilter(event.target.value); setContactPage(1); }}><option value="">All statuses</option>{['SUBSCRIBED', 'UNSUBSCRIBED', 'PENDING', 'BOUNCED', 'COMPLAINED'].map(value => <option key={value} value={value}>{value[0] + value.slice(1).toLowerCase()}</option>)}</select><select className="select-control" aria-label="Filter by tag" value={tagFilter} onChange={event => { setTagFilter(event.target.value); setContactPage(1); }}><option value="">All tags</option>{tags.map(tag => <option key={tag.id} value={tag.id}>{tag.name}</option>)}</select><select className="select-control" aria-label="Filter by verification" value={verificationFilter} onChange={e=>{setVerificationFilter(e.target.value);setContactPage(1);}}><option value="">All verification states</option>{['PENDING','VALID','INVALID','RISKY','UNKNOWN','ERROR'].map(status=><option key={status}>{status}</option>)}</select><select className="select-control sort-select" aria-label="Sort contacts" value={`${contactSort}:${sortDirection}`} onChange={event => { const [field, direction] = event.target.value.split(':'); setContactSort(field); setSortDirection(direction); }}><option value="createdAt:desc">Newest first</option><option value="createdAt:asc">Oldest first</option><option value="email:asc">Email A–Z</option><option value="company:asc">Company A–Z</option></select><a className="button button-secondary export-button" href={`/api/workspaces/${active}/contacts/export`}><Icon name="download" />Export CSV</a></div>
          {selectedIds.length > 0 && <div className="bulk-toolbar"><strong>{selectedIds.length} selected</strong>{canImport&&<button className="button button-primary" disabled={formBusy} onClick={()=>verifyAudience({contactIds:selectedIds})}>Verify selected</button>}<select aria-label="Choose tag" value={bulkTag} onChange={event => setBulkTag(event.target.value)}><option value="">Choose tag…</option>{tags.map(tag => <option key={tag.id} value={tag.id}>{tag.name}</option>)}</select><button className="button button-secondary" disabled={!bulkTag} onClick={() => applyBulkTags('add')}>Add tag</button><button className="button button-quiet" disabled={!bulkTag} onClick={() => applyBulkTags('remove')}>Remove tag</button><button className="text-button" onClick={() => setSelectedIds([])}>Clear</button></div>}
          <div className="table-wrap"><table className="data-table"><thead><tr><th className="check-col"><input type="checkbox" aria-label="Select all contacts on this page" checked={contacts.length > 0 && contacts.every(item => selectedIds.includes(item.id))} onChange={event => setSelectedIds(event.target.checked ? Array.from(new Set([...selectedIds, ...contacts.map(item => item.id)])) : selectedIds.filter(id => !contacts.some(item => item.id === id)))} /></th><th>Contact</th><th>Company</th><th>Status</th><th>Verification</th><th>Tags</th><th>Date added</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{contacts.map(contact => <tr key={contact.id}><td className="check-col"><input type="checkbox" aria-label={`Select ${contact.email}`} checked={selectedIds.includes(contact.id)} onChange={event => setSelectedIds(ids => event.target.checked ? [...ids, contact.id] : ids.filter(id => id !== contact.id))} /></td><td><div className="contact-cell"><div className="contact-avatar">{(contact.firstName?.[0] || contact.email[0]).toUpperCase()}</div><div><strong>{contact.firstName || contact.lastName ? `${contact.firstName || ''} ${contact.lastName || ''}`.trim() : contact.email}</strong><small>{contact.email}</small></div></div></td><td>{contact.company || <span className="muted">—</span>}</td><td><Badge status={contact.status}>{contact.status[0] + contact.status.slice(1).toLowerCase()}</Badge></td><td><Badge status={contact.verificationStatus||'PENDING'}>{contact.verificationStatus||'PENDING'}</Badge><small className="result-reason">{contact.verifiedAt?new Date(contact.verifiedAt).toLocaleDateString():'Not checked'}</small></td><td><div className="tag-list">{contact.tags.length ? contact.tags.slice(0, 3).map(item => <span className="tag-chip" key={item.tag.id}><i style={{ backgroundColor: item.tag.color }} />{item.tag.name}</span>) : <span className="muted">—</span>}</div></td><td className="date-cell">{new Date(contact.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</td><td><div className="row-actions">{canImport&&<button className="icon-button small" title="Verify contact" onClick={()=>verifyAudience({contactIds:[contact.id]})}><Icon name="shield"/></button>}{canEdit && <><button className="icon-button small" title="Edit contact" onClick={() => runAction(async () => { const detail=await api<Contact>(`/workspaces/${active}/contacts/${contact.id}`); if(currentWorkspace.current===active){setEditing(detail);setModal('contact');} })}><Icon name="settings" /></button>{canImport && <button className="icon-button small danger-action" title="Delete contact" onClick={() => deleteContact(contact)}><Icon name="close" /></button>}</>}</div></td></tr>)}</tbody>
          </table></div>
          {contactsLoading && <div className="table-loading" role="status"><span className="skeleton-line"/><span className="skeleton-line"/><span className="skeleton-line"/><span>Loading contacts…</span></div>}
          {!contactsLoading && !contacts.length && <EmptyState title={search || statusFilter ? 'No matching contacts' : 'No contacts yet'} detail={search || statusFilter ? 'Try adjusting your search or filters.' : 'Add a contact or import a list to start building your audience.'} action={canEdit && <><button className="button button-secondary" onClick={() => changePage('imports')}><Icon name="upload" />Import contacts</button><button className="button button-primary" onClick={() => setModal('contact')}><Icon name="plus" />Add contact</button></>} />}
          <div className="pagination"><span>{contactTotal ? `Showing ${(contactPage - 1) * PAGE_SIZE + 1}–${Math.min(contactPage * PAGE_SIZE, contactTotal)} of ${contactTotal.toLocaleString()}` : 'No contacts'}</span><div><button className="button button-quiet" disabled={contactPage <= 1} onClick={() => setContactPage(value => value - 1)}>Previous</button><span>Page {contactPage} of {Math.max(1, Math.ceil(contactTotal / PAGE_SIZE))}</span><button className="button button-quiet" disabled={contactPage >= Math.ceil(contactTotal / PAGE_SIZE)} onClick={() => setContactPage(value => value + 1)}>Next</button></div></div>
        </section>}

        {page === 'tags' && <section className="panel"><div className="panel-heading"><div><h2>Contact tags</h2><p>Use tags to organize and target your audience.</p></div>{canEdit && <button className="button button-primary" onClick={() => { setEditingTag(null); setTagName(''); setTagColor('#3B82F6'); setModal('tag'); }}><Icon name="plus" />Create tag</button>}</div>
          {tags.length ? <div className="tag-grid">{tags.map(tag => <article className="tag-card" key={tag.id}><span className="tag-color" style={{ background: tag.color }} /><div className="tag-card-copy"><strong>{tag.name}</strong><small>{tag._count?.contacts ?? 0} contacts</small></div>{canEdit && <><button className="icon-button small" aria-label={`Rename ${tag.name}`} title="Edit tag" onClick={() => { setEditingTag(tag); setTagName(tag.name); setTagColor(tag.color); setModal('tag'); }}><Icon name="settings" /></button>{canImport && <button className="icon-button small danger-action" aria-label={`Delete ${tag.name}`} onClick={() => deleteTag(tag)}><Icon name="close" /></button>}</>}</article>)}</div> : <EmptyState title="No tags created" detail="Create tags to make your contacts easier to organize." action={canEdit && <button className="button button-primary" onClick={() => { setEditingTag(null); setTagName(''); setTagColor('#3B82F6'); setModal('tag'); }}><Icon name="plus" />Create your first tag</button>} />}
        </section>}

        {page === 'segments' && <section className="panel"><div className="panel-heading"><div><h2>Dynamic audience segments</h2><p>Segments update automatically as contacts match your rules.</p></div>{canEdit && <button className="button button-primary" onClick={() => { setEditingSegment(null); setSegmentName(''); setSegmentDescription(''); setSegmentConditions([]); setPreviewCount(null); setModal('segment'); }}><Icon name="plus" />Create segment</button>}</div>
          {segments.length ? <div className="segment-list">{segments.map(segment => <article className="segment-card" key={segment.id}><div className="segment-symbol"><Icon name="layers" /></div><div className="segment-copy"><strong>{segment.name}</strong><p>{segment.description || segment.filterJson?.conditions?.map(rule => `${rule.field} ${rule.operator} ${rule.value}`).join(` ${segment.filterJson.logic.toLowerCase()} `) || 'Saved audience filter'}</p><small>{segment.filterJson?.conditions?.length || 0} rules · Updated {new Date(segment.updatedAt).toLocaleDateString()}</small></div><>{canImport&&<button className="button button-secondary" onClick={()=>verifyAudience({segmentId:segment.id})}>Verify segment</button>}</><div className="segment-count"><strong>{segment.estimatedContacts.toLocaleString()}</strong><small>contacts</small></div>{canEdit && <><button className="icon-button small" aria-label={`Edit ${segment.name}`} title="Edit segment" onClick={() => { setEditingSegment(segment); setSegmentName(segment.name); setSegmentDescription(segment.description || ''); setSegmentLogic(segment.filterJson?.logic || 'AND'); setSegmentConditions(segment.filterJson?.conditions || []); setModal('segment'); }}><Icon name="settings" /></button>{canImport && <button className="icon-button small danger-action" aria-label={`Delete ${segment.name}`} onClick={() => deleteSegment(segment)}><Icon name="close" /></button>}</>}</article>)}</div> : <EmptyState title="No segments yet" detail="Build an audience from status, tags, company, source, or signup date." action={canEdit && <button className="button button-primary" onClick={() => { setEditingSegment(null); setSegmentName(''); setSegmentDescription(''); setSegmentConditions([]); setPreviewCount(null); setModal('segment'); }}><Icon name="plus" />Build a segment</button>} />}
        </section>}

        {page === 'imports' && <section className="import-layout">
          <ImportWizard key={active} workspaceId={active} canImport={canImport} onComplete={refreshImports} />
          <section className="panel"><div className="panel-heading"><div><h2>Recent imports</h2><p>Your latest import jobs and reports.</p></div></div>
            {imports.length ? <div className="import-history">{imports.map(job => <article key={job.id}><span className="history-icon"><Icon name="upload" /></span><div><strong>{job.filename}</strong><small>{new Date(job.createdAt).toLocaleString()} · {job.total.toLocaleString()} rows</small></div><Badge status={job.state}>{job.state}</Badge><details className="history-report"><summary>Report</summary><p>{job.processed || 0} / {job.total} processed</p><p>{job.accepted} accepted · {job.updated} updated · {job.duplicates} duplicates · {job.invalid} invalid · {job.skipped} skipped</p>{job.errors?.map((item,index)=><p key={index}>Row {item.rowNumber}: {item.message}</p>)}</details></article>)}</div> : <p className="muted helper-copy">Import history will appear here after your first upload.</p>}
          </section>
        </section>}

        {page === 'suppressions' && <section className="panel"><div className="panel-heading"><div><h2>Suppression list</h2><p>Suppressed addresses cannot be resubscribed through contact edits or imports.</p></div>{canImport && <button className="button button-primary" onClick={() => setModal('suppression')}><Icon name="plus" />Suppress an address</button>}</div>
          {suppressions.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>Email</th><th>Reason</th><th>Source</th><th>Added</th></tr></thead><tbody>{suppressions.map(item => <tr key={item.id}><td>{item.email || item.normalizedEmail}</td><td><Badge status={item.reason}>{item.reason.replace('_', ' ')}</Badge></td><td>{item.source}</td><td>{new Date(item.createdAt).toLocaleDateString()}</td></tr>)}</tbody></table></div> : <EmptyState title="No suppressed addresses" detail="Addresses that unsubscribe, bounce, or are manually suppressed will be listed here." />}<div className="pagination"><span>{suppressionTotal} suppressed addresses</span><div><button className="button button-quiet" disabled={suppressionPage<=1} onClick={()=>setSuppressionPage(n=>n-1)}>Previous</button><span>Page {suppressionPage}</span><button className="button button-quiet" disabled={suppressionPage*50>=suppressionTotal} onClick={()=>setSuppressionPage(n=>n+1)}>Next</button></div></div></section>}

        {page === 'contributors' && <section className="panel"><div className="panel-heading"><div><h2>Workspace contributors</h2><p>Manage access to {workspace.workspace.name}.</p></div></div>
          {(() => { const list = <div className="table-wrap"><table className="data-table"><thead><tr><th>Email</th><th>Role</th><th>Status</th></tr></thead><tbody>{members.map(member => <tr key={member.id}><td>{member.user.email}</td><td><Badge status={member.role}>{member.role.replace('_', ' ')}</Badge></td><td>{member.status}</td></tr>)}</tbody></table></div>; return ['OWNER', 'ADMIN'].includes(workspace.role) ? <MemberAdmin workspaceId={workspace.workspace.id} version={membersVersion} fallback={list} /> : list; })()}
          {['OWNER', 'ADMIN'].includes(workspace.role) && <form className="invite-form" onSubmit={inviteContributor}><h3>Invite a contributor</h3><div className="invite-fields"><input type="email" required placeholder="name@company.com" value={inviteEmail} onChange={event => setInviteEmail(event.target.value)} /><select value={inviteRole} onChange={event => setInviteRole(event.target.value)}>{(workspace.role === 'OWNER' ? ['ADMIN', 'CAMPAIGN_MANAGER', 'EDITOR', 'ANALYST'] : ['CAMPAIGN_MANAGER', 'EDITOR', 'ANALYST']).map(role => <option key={role}>{role}</option>)}</select><button className="button button-primary" disabled={formBusy}>Create invitation</button></div>{inviteToken && <textarea readOnly value={inviteToken} aria-label="Development invitation token" />}</form>}
        </section>}

        {page === 'settings' && <AccountSecurity/>}
        {page === 'settings' && <section className="panel settings-panel"><div className="panel-heading"><div><h2>Workspace settings</h2><p>Workspace and account details.</p></div></div><div className="settings-row"><div><strong>Workspace name</strong><small>Current workspace</small></div><span>{workspace.workspace.name}</span></div><div className="settings-row"><div><strong>Your role</strong><small>Access level in this workspace</small></div><Badge status={workspace.role}>{workspace.role.replace('_', ' ')}</Badge></div><div className="settings-row"><div><strong>Theme</strong><small>Appearance preference is saved on this browser</small></div><button className="button button-secondary" onClick={toggleTheme}><Icon name={theme === 'dark' ? 'sun' : 'moon'} />Use {theme === 'dark' ? 'light' : 'dark'} theme</button></div></section>}

        {['analytics','deliverability','reputation','alerts'].includes(page)&&<AnalyticsDashboard key={active+':'+page} workspaceId={active} role={workspace.role} view={page as 'analytics'|'deliverability'|'reputation'|'alerts'} onNavigate={changePage} onCampaign={id=>{setOnboardingCampaign({workspace:active,id});changePage('campaigns');}}/>}
      </main>
      <footer className="app-footer"><span>{BRAND.name} <i>·</i> Audience workspace</span><span>External sending requires explicit configuration.</span><LegalLinks className="legal-links app-legal"/></footer>
    </div>

    {modal && <Dialog onClose={() => { if (!formBusy) { setModal(''); setEditing(null); } }}>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-heading"><div><p className="eyebrow">{modal === 'contact' ? 'CONTACT PROFILE' : modal === 'segment' ? 'AUDIENCE BUILDER' : 'WORKSPACE'}</p><h2 id="modal-heading">{modal === 'contact' ? editing ? 'Edit contact' : 'Add a contact' : modal === 'tag' ? editingTag ? 'Edit tag' : 'Create a tag' : modal === 'segment' ? editingSegment ? 'Edit audience segment' : 'Create an audience segment' : 'Suppress an address'}</h2></div><button className="icon-button" aria-label="Close dialog" onClick={() => { setModal(''); setEditing(null); }}><Icon name="close" /></button></div>
      {modal === 'contact' && <form className="modal-form" onSubmit={saveContact}>
        <label>Email address<input name="email" type="email" required defaultValue={editing?.email || ''} /></label>
        <div className="form-two"><label>First name<input name="firstName" defaultValue={editing?.firstName || ''} maxLength={100} /></label><label>Last name<input name="lastName" defaultValue={editing?.lastName || ''} maxLength={100} /></label></div>
        <div className="form-two"><label>Company<input name="company" defaultValue={editing?.company || ''} maxLength={160} /></label><label>Phone<input name="phone" type="tel" defaultValue={editing?.phone || ''} maxLength={40} /></label></div>
        <label>Subscription status<select name="status" defaultValue={editing?.status || 'PENDING'}>{['PENDING', 'SUBSCRIBED', 'UNSUBSCRIBED', 'BOUNCED', 'COMPLAINED'].map(status => <option key={status} value={status}>{status[0] + status.slice(1).toLowerCase()}</option>)}</select></label>
        <label>Custom fields <textarea name="customFields" rows={3} defaultValue={editing?.customFields ? JSON.stringify(editing.customFields, null, 2) : ''} placeholder={'{"plan":"enterprise"}'} /></label>
        <fieldset className="tag-fieldset"><legend>Tags</legend><div className="checkbox-tags">{tags.map(tag => <label key={tag.id}><input name="tagIds" type="checkbox" value={tag.id} defaultChecked={editing?.tags.some(item => item.tag.id === tag.id)} /><i style={{ backgroundColor: tag.color }} />{tag.name}</label>)}</div></fieldset>
        <div className="form-two"><label>Country<input name="country" maxLength={100} defaultValue={editing?.country || ''}/></label><label>Source<input name="source" maxLength={100} defaultValue={editing?.source || 'manual'}/></label></div>
        {editing?.consentEvents?.length ? <details className="consent-details"><summary>Consent history ({editing.consentEvents.length})</summary>{editing.consentEvents.map(event=><p className="helper-copy" key={event.id}><strong>{event.status}</strong> · {event.source}<br/><time>{new Date(event.occurredAt).toLocaleString()}</time>{event.proof&&<><br/>{event.proof}</>}</p>)}</details> : null}
        {editing?.verificationEvidence&&<details className="consent-details"><summary>Verification evidence</summary><VerificationEvidence record={{...editing.verificationEvidence,verifiedAt:editing.verifiedAt}}/></details>}<details className="consent-details"><summary>Consent evidence <span>Required to set status to subscribed</span></summary><div className="form-two"><label>Consent source<input name="consentSource" placeholder="e.g. signup form" required={false} /></label><label>Consent date<input name="consentAt" type="datetime-local" /></label></div><label>Proof or reference<input name="consentProof" placeholder="Optional reference URL or note" /></label></details>
        <p className="form-hint"><Icon name="shield" /> Contacts without consent evidence remain pending. Existing suppressions cannot be overridden.</p>
        <div className="modal-actions"><button type="button" className="button button-quiet" onClick={() => { setModal(''); setEditing(null); }}>Cancel</button><button className="button button-primary" disabled={formBusy}>{formBusy ? 'Saving…' : editing ? 'Save changes' : 'Add contact'}</button></div>
      </form>}
      {modal === 'tag' && <form className="modal-form" onSubmit={saveTag}><label>Tag name<input autoFocus required value={tagName} onChange={event => setTagName(event.target.value)} maxLength={60} /></label><label>Tag color<div className="color-input"><input type="color" value={tagColor} onChange={event => setTagColor(event.target.value)} /><span>{tagColor.toUpperCase()}</span></div></label><div className="modal-actions"><button type="button" className="button button-quiet" onClick={() => setModal('')}>Cancel</button><button className="button button-primary" disabled={formBusy}>{editingTag ? 'Save tag' : 'Create tag'}</button></div></form>}
      {modal === 'segment' && <form className="modal-form" onSubmit={saveSegment}><label>Segment name<input autoFocus required value={segmentName} onChange={event => setSegmentName(event.target.value)} maxLength={100} /></label><label>Description<input value={segmentDescription} onChange={event => setSegmentDescription(event.target.value)} maxLength={500} placeholder="What is this audience for?" /></label><div className="condition-row"><label>Match<select value={segmentLogic} onChange={event => setSegmentLogic(event.target.value as 'AND' | 'OR')}><option value="AND">All rules (AND)</option><option value="OR">Any rule (OR)</option></select></label><label>Field<select value={segmentField} onChange={event => { setSegmentField(event.target.value); setSegmentValue(event.target.value === 'status' ? 'SUBSCRIBED' : ''); }}><option value="status">Status</option><option value="company">Company</option><option value="country">Country</option><option value="source">Source</option><option value="tag">Tag name</option><option value="createdAt">Added after</option><option value="custom">Custom field</option></select></label></div><div className="condition-input">{segmentField === 'custom' && <input aria-label="Custom field key" placeholder="Custom field key" value={customFieldKey} onChange={event=>setCustomFieldKey(event.target.value)} maxLength={80} />}{segmentField === 'status' ? <select value={segmentValue} onChange={event => setSegmentValue(event.target.value)}>{['SUBSCRIBED', 'UNSUBSCRIBED', 'PENDING', 'BOUNCED', 'COMPLAINED'].map(status => <option key={status}>{status}</option>)}</select> : <input type={segmentField === 'createdAt' ? 'date' : 'text'} placeholder="Rule value" value={segmentValue} onChange={event => setSegmentValue(event.target.value)} /> }<button type="button" className="button button-secondary" onClick={addSegmentCondition}>Add rule</button></div>{segmentConditions.length > 0 && <div className="rule-list">{segmentConditions.map((rule, index) => <div key={`${rule.field}-${index}`}><span>{index ? segmentLogic.toLowerCase() : 'where'}</span><strong>{rule.field}</strong><span>{rule.operator}</span><strong>{rule.value}</strong><button type="button" aria-label="Remove rule" onClick={() => setSegmentConditions(items => items.filter((_, position) => position !== index))}><Icon name="close" /></button></div>)}</div>}<div className="segment-preview"><span>Estimated contacts</span><strong>{previewCount === null ? '—' : previewCount.toLocaleString()}</strong></div><div className="segment-sample">{previewContacts.map(contact=><div key={contact.id}><span>{contact.email}</span><Badge status={contact.status}>{contact.status.toLowerCase()}</Badge></div>)}</div><div className="modal-actions"><button type="button" className="button button-quiet" onClick={() => setModal('')}>Cancel</button><button className="button button-primary" disabled={formBusy || segmentConditions.length === 0}>{editingSegment ? 'Save segment' : 'Create segment'}</button></div></form>}
      {modal === 'suppression' && <form className="modal-form" onSubmit={saveSuppression}><label>Email address<input autoFocus type="email" required value={suppressionEmail} onChange={event => setSuppressionEmail(event.target.value)} /></label><label>Reason<select value={suppressionReason} onChange={event => setSuppressionReason(event.target.value)}><option value="manual">Manual suppression</option><option value="unsubscribed">Unsubscribe</option><option value="hard_bounce">Hard bounce</option><option value="complaint">Spam complaint</option></select></label><p className="form-hint"><Icon name="shield" /> Suppression is permanent and cannot be cleared from imports or contact edits.</p><div className="modal-actions"><button type="button" className="button button-quiet" onClick={() => setModal('')}>Cancel</button><button className="button button-primary" disabled={formBusy}>Add suppression</button></div></form>}
    </Dialog>}
  </div>;
}
